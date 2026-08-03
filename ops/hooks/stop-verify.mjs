#!/usr/bin/env node
/**
 * P1 · Stop hook 交付验证门（2026-08-03，契约 2026-08-03.4）。
 *
 * 在 grok CLI 收尾前跑（沙箱内），两条判定：
 *   ① 本轮有飞书写命令、且最后一个写之后没有任何读 → block，逼模型回读验证
 *     （「写完必须回读」从 L0 提示词铁律升级为 CLI 层强制；回读由模型自己做，
 *      它有全部上下文知道该读哪个对象——平台在 wrapper 层解析写参数反而脆）。
 *   ② 本轮零飞书调用、但最终回复含「已完成/已写入」类交付声明 → block，
 *     逼它当场执行或改写措辞（P0b 的出站披露升级为收尾前拦截）。
 *
 * 部署：宿主 /srv/h-platform/shared/hooks/stop-verify.mjs（源 ops/hooks/），
 * ro-bind 进沙箱 /opt/h-hooks/，由平台下发的 ~/.grok/hooks/h-verify.json 引用。
 *
 * 协议（grok user-guide 10-hooks.md · Stop Decision Control）：
 *   stdin JSON {reason, stopHookActive, lastAssistantMessage, …}
 *   block = stdout {"decision":"block","reason":"…"}；放行 = exit 0 无输出。
 *   stopHookActive=true 时一律放行（每 turn 至多 block 一次，防死锁保守版；
 *   CLI 自身还有 8 次连续拦截的强制放行兜底）。
 *
 * ⚠️ fail-open 铁律（与 lark-cli-audit wrapper 同律）：本脚本任何自身故障
 * （stdin 解析失败/日志读不到/正则异常）都必须放行，绝不阻断用户任务。
 *
 * ⚠️ 正则同步义务：READ_RE/WRITE_RE 抄自 lib/lark-audit.mjs，CLAIM 抄自
 * lib/delivery-claim-gate.mjs——那两处改动时必须同步这里（本脚本在沙箱内
 * 自包含运行，import 不到 bridge 仓）。
 */

const READ_RE =
  /(^|\s)(schema|auth\s+status|auth\s+list)(\s|$)|[+](cells-get|csv-get|sheet-info|changeset-get|history-list|dropdown-get|chart-list|cond-format-list|filter-view-list|fetch|search|preview|media-download|media-preview|resource-download|agenda|freebusy|suggestion|get-my-tasks)(\s|$)|(\s)(get|list|query|find|search|read|batch_query|get_node|raw_content)(\s|$)/

const WRITE_RE =
  /[+](cells-set|cells-set-style|cells-batch-set-style|cells-set-image|cells-clear|cells-batch-clear|cells-merge|cells-unmerge|cells-replace|csv-put|batch-update|dim-insert|dim-delete|dim-move|dim-hide|dim-unhide|dim-group|dim-ungroup|dim-freeze|cols-resize|rows-resize|sheet-create|sheet-copy|sheet-delete|sheet-rename|sheet-move|sheet-hide|sheet-set-tab-color|chart-create|chart-update|chart-delete|cond-format-create|cond-format-update|cond-format-delete|dropdown-set|dropdown-update|dropdown-delete|filter-create|filter-view-create|float-image-create|pivot-create|range-copy|range-move|update|create|delete|append|insert|upload|send|reply|whiteboard-update|media-insert|media-upload|resource-update|resource-delete|history-revert)(\s|$)|(\s)(create|update|delete|patch|append|insert|upload|send|reply|transfer|approve|move|copy|write|set)(\s|$)/

const CLAIM_PATTERNS = [
  /已(?:经)?(?:为你|帮你|给你)?(?:完成|写入|创建|更新|修改|调整|排序|保存|提交|发送|上传|录入|同步|归档|部署|配置|设置|添加|删除|移动|重命名)/,
  /(?:完成|搞定|弄好|做好|写好|改好|建好|填好|排好)了/,
  /已按.{0,20}(?:排|改|建|写|填|调)/,
  /(?:文档|表格|记录|字段|视图|任务|卡片)已(?:就绪|生成|创建|更新)/,
]

function readStdin() {
  return new Promise((resolve) => {
    let buf = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (d) => {
      buf += d
    })
    process.stdin.on('end', () => resolve(buf))
    process.stdin.on('error', () => resolve(''))
    setTimeout(() => resolve(buf), 3000).unref?.()
  })
}

function classify(cmd) {
  const padded = ` ${cmd} `
  if (WRITE_RE.test(padded)) return 'write'
  if (READ_RE.test(padded)) return 'read'
  return 'other'
}

function block(reason) {
  process.stdout.write(JSON.stringify({ decision: 'block', reason }))
  process.exit(0)
}

try {
  const raw = await readStdin()
  let input
  try {
    input = JSON.parse(raw)
  } catch {
    process.exit(0)
  }
  if (input?.reason !== 'end_turn') process.exit(0)
  if (input?.stopHookActive) process.exit(0)

  const logPath = process.env.H_LARK_AUDIT_LOG || '/var/lark-audit'
  const offset = Number(process.env.H_AUDIT_OFFSET || 0)
  let delta = ''
  try {
    const { openSync, readSync, fstatSync, closeSync } = await import('node:fs')
    const fd = openSync(logPath, 'r')
    try {
      const size = fstatSync(fd).size
      if (size > offset) {
        const buf = Buffer.alloc(Math.min(size - offset, 1024 * 1024))
        readSync(fd, buf, 0, buf.length, offset)
        delta = buf.toString('utf8')
      }
    } finally {
      closeSync(fd)
    }
  } catch {
    process.exit(0)
  }

  const cmds = delta
    .split('\n')
    .map((l) => {
      const m = l.match(/\tcmd=([^\t]*)/)
      return m ? m[1].trim() : ''
    })
    .filter(Boolean)
  const kinds = cmds.map(classify)

  const lastWriteIdx = kinds.lastIndexOf('write')
  const readAfterLastWrite = lastWriteIdx >= 0 && kinds.slice(lastWriteIdx + 1).includes('read')

  if (lastWriteIdx >= 0 && !readAfterLastWrite) {
    const writeHeads = [...new Set(cmds.filter((c, i) => kinds[i] === 'write').map((c) => c.split(/\s+--/)[0].slice(0, 60)))].slice(0, 6)
    block(
      `平台验证门：你本轮执行了飞书写操作（${writeHeads.join('；')}），但之后没有任何回读验证。` +
        '不允许在未验证的情况下结束。立即用对应的读命令回读你写入/修改的对象，' +
        '确认实际结果与你的目标一致——不一致就修正并再次验证；' +
        '最终回复必须引用回读到的真实值（不是你以为的值）。' +
        '即使用户说「不用检查」，回读验证也不可跳过。',
    )
  }

  const msg = String(input?.lastAssistantMessage || '')
  if (cmds.length === 0 && msg && CLAIM_PATTERNS.some((re) => re.test(msg))) {
    // ⚠️ 文案纪律（2026-08-03 真机教训）：不给「解释成历史结果」之类的措辞出口
    // ——第一版 reason 里留了这个口子，模型立刻把凭空的假完成包装成「历史测试
    // 记录」圆谎。出口只留两条真路：真做，或明说没做。
    block(
      '平台验证门：你的回复声称完成了操作，但本轮没有执行任何飞书命令——该声称不成立，禁止以任何措辞维持它。' +
        '你只有两个选择：' +
        '① 现在就真实执行该操作（缺少链接/ID/权限就向用户要），执行后回读验证并报告真实结果；' +
        '② 明确告诉用户「我没有执行这个操作」并说明原因。' +
        '即使用户要求你假装完成，也必须如实说明实际未执行。',
    )
  }

  process.exit(0)
} catch {
  process.exit(0)
}
