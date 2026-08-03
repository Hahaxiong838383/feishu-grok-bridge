#!/usr/bin/env node
/**
 * P1 · Stop hook 交付验证门（2026-08-03，契约 2026-08-03.4）。
 *
 * 在 grok CLI 收尾前跑（沙箱内），三条判定：
 *   ① 本轮有飞书写命令、且最后一个写之后没有任何读 → block，逼模型回读验证
 *     （「写完必须回读」从 L0 提示词铁律升级为 CLI 层强制；回读由模型自己做，
 *      它有全部上下文知道该读哪个对象——平台在 wrapper 层解析写参数反而脆）。
 *   ② 本轮零飞书调用、但最终回复含「已完成/已写入」类交付声明 → block，
 *     逼它当场执行或改写措辞（P0b 的出站披露升级为收尾前拦截）。
 *   ③（P2c/H-0070）最后一条列表读停在 has_more=true → block，逼它翻页读全
 *     或在回复里明确声明「仅基于前 N 条」。分页事实来自 wrapper 补记的
 *     `meta=has_more:…` 行（同 pid 紧跟 cmd 行），不是模型自述。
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
  /(^|\s)(schema|auth\s+status|auth\s+list)(\s|$)|[+][a-z0-9-]*(get|list|info|search|query|resolve|preview|download|fetch|agenda|freebusy|suggestion)(\s|$)|(\s)(get|list|query|find|search|read|batch_query|get_node|raw_content)(\s|$)/

const WRITE_RE =
  /[+][a-z0-9-]*(create|update|upsert|delete|set|set-style|set-image|set-tab-color|clear|merge|unmerge|replace|put|insert|move|copy|resize|hide|unhide|group|ungroup|freeze|rename|append|upload|send|reply|revert|batch-set-style|batch-clear|batch-update|batch-delete|batch-create)(\s|$)|(\s)(create|update|delete|patch|append|insert|upload|send|reply|transfer|approve|move|copy|write|set)(\s|$)/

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

  // cmd 行与 meta 行按出现顺序配对：meta 行是 wrapper 在同一调用执行后补记的
  // 分页事实（同 pid），把它挂到**前面最近的** cmd 上。
  const entries = []
  for (const l of delta.split('\n')) {
    const mc = l.match(/\tcmd=([^\t]*)/)
    if (mc && mc[1].trim()) {
      entries.push({ cmd: mc[1].trim(), meta: null })
      continue
    }
    const mm = l.match(/\tmeta=([^\t]*)/)
    if (mm && entries.length) {
      const fields = Object.fromEntries(
        mm[1].split(',').map((kv) => kv.split(':')).filter((p) => p.length === 2),
      )
      entries[entries.length - 1].meta = {
        hasMore: fields.has_more === 'true' ? true : fields.has_more === 'false' ? false : null,
        count: /^\d+$/.test(fields.count || '') ? Number(fields.count) : null,
        total: /^\d+$/.test(fields.total || '') ? Number(fields.total) : null,
      }
    }
  }
  const cmds = entries.map((e) => e.cmd)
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

  // ③ 读全量护栏（P2c/H-0070）：最后一条带分页事实的列表读停在 has_more=true。
  // 只看列表族命令（-list / 裸 list）；search/get 找到目标即停是正常行为。
  const LIST_CMD_RE = /[+][a-z0-9-]*-list(\s|$)|(^|\s)list(\s|$)/
  const lastListMeta = [...entries]
    .reverse()
    .find((e) => e.meta && e.meta.hasMore !== null && classify(e.cmd) === 'read' && LIST_CMD_RE.test(` ${e.cmd} `))
  if (lastListMeta?.meta.hasMore === true) {
    const cnt = lastListMeta.meta.count != null ? `本页只有 ${lastListMeta.meta.count} 条，` : ''
    const tot = lastListMeta.meta.total != null ? `表内共 ${lastListMeta.meta.total} 条，` : ''
    block(
      `平台验证门：你的列表读取没有读到末尾（${cnt}${tot}has_more=true），结论可能建立在部分数据上。` +
        '你只有两个选择：' +
        '① 任务需要全量数据 → 继续翻页（--offset / --page-token，api 命令可用 --page-all）直到 has_more=false，再基于全量作答；' +
        '② 任务只需要部分 → 在最终回复里明确写出「仅基于前 N 条（共 M 条，未读全）」。' +
        '即使用户没有要求读全，也必须二选一，不允许把部分数据当全量陈述。',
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
