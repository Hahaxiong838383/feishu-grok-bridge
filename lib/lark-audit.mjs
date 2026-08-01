/**
 * lark-cli 调用审计 · 消费侧（2026-07-30）。
 *
 * 解决的问题：Bot 声称"已更新飞书表格 / 已标红"，实际一次写命令都没发过。
 * 2026-07-30 实证：某用户 Bot 全天只跑 `wiki spaces` + `sheets +cells-get`
 * 两条读命令，却回复"已写入 A35 并标红 rgb(255,0,0)"，还把编造内容写进自己的
 * 任务日志形成假账自证。L0 方法论早有"写完回读拿证据"铁律 —— 仍被违反，
 * 所以需要一份**不依赖 Bot 自述**的事实。
 *
 * 采集靠沙箱内的 wrapper（见 sandbox.mjs 的 SANDBOX_LARK_* 常量）。本模块只做
 * 三件事：任务前记偏移 → 任务后读增量 → 把事实转成一行给用户看的话。
 *
 * ## 为什么用字节偏移而不是 nonce 标记行
 * 沙箱内 Bot 能读审计日志。写 nonce 进日志等于把"我们在检测什么"告诉它；
 * 偏移只存在 host 侧内存，Bot 无法感知，也无法针对性伪造。
 * 附带收益：`newSize < startOffset` 直接就是 truncate（篡改）信号。
 *
 * ## 边界（必须如实告知，不能当铁证用）
 * 1. 日志证明"发生过调用"，**不证明"没发生过调用"** —— Bot 能往日志追加伪造行
 *    （删改历史做不到：bind-mount 的文件内核禁止 unlink，truncate 会被偏移检测抓到）。
 * 2. 同一用户多任务并发时偏移区间重叠，清单可能混入另一任务的调用。
 *    方向是"多报"而非"漏报"，不会冤枉 Bot 说它没干活。
 * 3. 因此对外措辞用"本次实际执行的调用"，**绝不用"已验证写入"**。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { LARK_DOMAINS } from './interactive-wait.mjs'

/** 某用户的审计日志路径。与 sandbox.mjs 的 larkAuditLogHost 必须一致。 */
export function auditLogPathFor(uid, env = process.env) {
  if (!uid) return null
  return path.join(env.H_LARK_AUDIT_DIR || '/srv/h-platform/audit/lark-cli', `${uid}.log`)
}

/** 明确是读取的命令特征（命中即判 read）。 */
const READ_RE =
  /(^|\s)(schema|auth\s+status|auth\s+list)(\s|$)|[+](cells-get|csv-get|sheet-info|changeset-get|history-list|dropdown-get|chart-list|cond-format-list|filter-view-list|fetch|search|preview|media-download|media-preview|resource-download|agenda|freebusy|suggestion|get-my-tasks)(\s|$)|(\s)(get|list|query|find|search|read|batch_query|get_node|raw_content)(\s|$)/

/** 明确是写入的命令特征。 */
const WRITE_RE =
  /[+](cells-set|cells-set-style|cells-batch-set-style|cells-set-image|cells-clear|cells-batch-clear|cells-merge|cells-unmerge|cells-replace|csv-put|batch-update|dim-insert|dim-delete|dim-move|dim-hide|dim-unhide|dim-group|dim-ungroup|dim-freeze|cols-resize|rows-resize|sheet-create|sheet-copy|sheet-delete|sheet-rename|sheet-move|sheet-hide|sheet-set-tab-color|chart-create|chart-update|chart-delete|cond-format-create|cond-format-update|cond-format-delete|dropdown-set|dropdown-update|dropdown-delete|filter-create|filter-view-create|float-image-create|pivot-create|range-copy|range-move|update|create|delete|append|insert|upload|send|reply|whiteboard-update|media-insert|media-upload|resource-update|resource-delete|history-revert)(\s|$)|(\s)(create|update|delete|patch|append|insert|upload|send|reply|transfer|approve|move|copy|write|set)(\s|$)/

/**
 * 一行审计记录 → 结构。wrapper 的格式：
 * `<iso>\tuid=<uid>\tpid=<pid>\tcmd=<域 子命令 --flag …>`
 */
export function parseAuditLine(line) {
  const m = /^(\S+)\tuid=(\S*)\tpid=(\S*)\tcmd=(.*)$/.exec(line)
  if (!m) return null
  const cmd = m[4] || ''
  // 命令标识 = flag 之前的位置参数（wrapper 已保证 flag 值不入日志）
  const head = cmd.split(/\s+--/)[0].trim()
  let kind = 'other'
  if (WRITE_RE.test(` ${cmd} `)) kind = 'write'
  else if (READ_RE.test(` ${cmd} `)) kind = 'read'
  return { at: m[1], uid: m[2], pid: m[3], cmd, head, kind }
}

export function createLarkAudit({ log = () => {} } = {}) {
  /** 任务开始：记下当前日志尺寸。日志不存在/读不到 → 返回 null（视为未启用）。 */
  async function begin(logPath) {
    if (!logPath) return null
    try {
      const st = await fs.stat(logPath)
      return { logPath, offset: st.size, startedAt: Date.now() }
    } catch {
      return null
    }
  }

  /**
   * 任务结束：读 offset 之后的增量。
   * @returns {{calls:Array, writes:Array, reads:number, others:number, tampered:boolean}|null}
   */
  async function collect(handle) {
    if (!handle?.logPath) return null
    let buf
    let size
    try {
      const st = await fs.stat(handle.logPath)
      size = st.size
      const fh = await fs.open(handle.logPath, 'r')
      try {
        if (size <= handle.offset) {
          buf = Buffer.alloc(0)
        } else {
          const len = size - handle.offset
          buf = Buffer.alloc(len)
          await fh.read(buf, 0, len, handle.offset)
        }
      } finally {
        await fh.close()
      }
    } catch (e) {
      log('lark-audit collect fail', String(e.message || e).slice(0, 120))
      return null
    }
    const tampered = size < handle.offset
    const calls = buf
      .toString('utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map(parseAuditLine)
      .filter(Boolean)
    return {
      calls,
      writes: calls.filter((c) => c.kind === 'write'),
      reads: calls.filter((c) => c.kind === 'read').length,
      others: calls.filter((c) => c.kind === 'other').length,
      tampered,
    }
  }

  /**
   * 事实清单：一行中文，附在 Bot 回复末尾。
   *
   * 刻意**只陈述事实、不下"你在撒谎"的判断** —— 语义判断不可靠（"表格改好了"
   * 不含"已写入"），机器替人下结论会误伤；把真实命令名摆出来，用户一眼就能对照
   * Bot 的说法自行判断。这也是它零误伤的原因。
   */
  function formatFactLine(result) {
    if (!result) return null
    if (result.tampered) {
      return '⚠️ 本次外部调用记录出现异常（审计日志被截断），无法确认实际执行了哪些操作。'
    }
    if (result.calls.length === 0) {
      return '📋 本次未调用任何飞书命令（未产生外部读写）。'
    }
    const uniq = (arr) => [...new Set(arr)]
    const heads = uniq(result.calls.map((c) => c.head)).slice(0, 8)
    const wHeads = uniq(result.writes.map((c) => c.head)).slice(0, 8)
    const n = result.calls.length
    if (wHeads.length === 0) {
      return `📋 本次实际执行的飞书调用（${n} 次，**均无写入**）：${heads.join('、')}`
    }
    return `📋 本次实际执行的飞书调用（${n} 次，含写入 ${result.writes.length} 次）：写入 → ${wHeads.join('、')}`
  }

  return { begin, collect, formatFactLine }
}

/**
 * 从审计记录里提取本次任务真正碰过的权限域。
 *
 * 2026-08-01：授权墙触发时要告诉用户「这次缺的是哪个域的权限」，原先靠正则去
 * 抠 grok 的 stdout——而授权墙那段输出里通常只有 device code，真正说明意图的
 * 调用早被 tail 截断了，结果卡上永远是 recommend、引导只能甩出全部 374 项缺口。
 *
 * 审计日志是**平台自己的观测**（wrapper 落的真实调用记录），不是 LLM 的措辞，
 * 拿它来定域比解析输出可靠得多。`head` 形如 `calendar +agenda`，取第一个 token。
 * 白名单沿用 lark-cli 的合法域，认不出的丢掉——脏值送进 CLI 会让授权流起不来。
 */
export function auditedDomains(audited) {
  const out = new Set()
  for (const call of audited?.calls || []) {
    const first = String(call?.head || '').trim().split(/\s+/)[0]
    if (first && LARK_DOMAINS.has(first) && first !== 'all') out.add(first)
  }
  return [...out].sort()
}
