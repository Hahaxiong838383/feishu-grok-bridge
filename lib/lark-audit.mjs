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

/**
 * 明确是读取的命令特征（命中即判 read）。
 * `[+][a-z-]*(get|…)` 是**词尾泛化**：`+cells-get`、`+record-get`、`+url-resolve`
 * 这类复合方法名靠后缀判读，新增命令自动覆盖——2026-08-03 真机踩实：枚举表漏了
 * `+record-batch-update`，整个 base 写命令族被分类成 other，写入统计失明。
 */
const READ_RE =
  /(^|\s)(schema|auth\s+status|auth\s+list)(\s|$)|[+][a-z0-9-]*(get|list|info|search|query|resolve|preview|download|fetch|agenda|freebusy|suggestion)(\s|$)|(\s)(get|list|query|find|search|read|batch_query|get_node|raw_content)(\s|$)/

/** 明确是写入的命令特征（同上，词尾泛化 + 裸词后备）。 */
const WRITE_RE =
  /[+][a-z0-9-]*(create|update|upsert|delete|set|set-style|set-image|set-tab-color|clear|merge|unmerge|replace|put|insert|move|copy|resize|hide|unhide|group|ungroup|freeze|rename|append|upload|send|reply|revert|batch-set-style|batch-clear|batch-update|batch-delete|batch-create)(\s|$)|(\s)(create|update|delete|patch|append|insert|upload|send|reply|transfer|approve|move|copy|write|set)(\s|$)/

/**
 * 一行审计记录 → 结构。wrapper 的格式（2026-08-03 起三种行）：
 * `<iso>\tuid=<uid>\tpid=<pid>\tcmd=<域 子命令 --flag …>[\tauthreq=…][\tas=user|bot|auto|other]`
 * `<iso>\tuid=<uid>\tpid=<pid>\tmeta=has_more:true,count:12,total:497`
 * `<iso>\tuid=<uid>\tpid=<pid>\trc=<n>`
 * meta/rc 行是同一次调用（同 pid）执行**后**补记的事实，消费端按 pid 合并。
 * rc 行只有业务域命令有（管理类走 exec 拿不到退出码）——"调了"≠"调成了"，
 * 2026-08-03 真机：okr 调用全 rc=3 权限失败被 agent 编成成功结果，没有 rc
 * 的事实行反而给编造背书。
 */
export function parseAuditLine(line) {
  const mr = /^(\S+)\tuid=(\S*)\tpid=(\S*)\trc=(\d+)\s*$/.exec(line)
  if (mr) {
    return { at: mr[1], uid: mr[2], pid: mr[3], kind: 'rc', rc: Number(mr[4]) }
  }
  const mm = /^(\S+)\tuid=(\S*)\tpid=(\S*)\tmeta=([^\t]*)/.exec(line)
  if (mm) {
    const fields = Object.fromEntries(
      mm[4]
        .split(',')
        .map((kv) => kv.split(':'))
        .filter((p) => p.length === 2),
    )
    const num = (v) => (/^\d+$/.test(v || '') ? Number(v) : null)
    return {
      at: mm[1],
      uid: mm[2],
      pid: mm[3],
      kind: 'meta',
      meta: {
        hasMore: fields.has_more === 'true' ? true : fields.has_more === 'false' ? false : null,
        count: num(fields.count),
        total: num(fields.total),
      },
    }
  }
  const m = /^(\S+)\tuid=(\S*)\tpid=(\S*)\tcmd=([^\t]*)(.*)$/.exec(line)
  if (!m) return null
  const cmd = (m[4] || '').trim()
  const extras = m[5] || ''
  // 命令标识 = flag 之前的位置参数（wrapper 已保证 flag 值不入日志）
  const head = cmd.split(/\s+--/)[0].trim()
  let kind = 'other'
  if (WRITE_RE.test(` ${cmd} `)) kind = 'write'
  else if (READ_RE.test(` ${cmd} `)) kind = 'read'
  const asMatch = /\tas=(\S+)/.exec(extras)
  const blockedMatch = /\(blocked:([a-z-]+)\)/.exec(cmd)
  return {
    at: m[1],
    uid: m[2],
    pid: m[3],
    cmd,
    head,
    kind,
    as: asMatch ? asMatch[1] : null,
    blocked: blockedMatch ? blockedMatch[1] : null,
    meta: null,
  }
}

/** 列表族读命令（读全量护栏只对它们生效；search/get 单点读不强制读全）。 */
const LIST_CMD_RE = /[+][a-z0-9-]*-list(\s|$)|(^|\s)list(\s|$)/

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
    const rows = buf
      .toString('utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map(parseAuditLine)
      .filter(Boolean)
    // meta/rc 行按 pid 合并进"最近一条同 pid 的 cmd 行"（wrapper 保证同进程先 cmd 后补记）
    const calls = []
    for (const row of rows) {
      if (row.kind === 'meta' || row.kind === 'rc') {
        for (let i = calls.length - 1; i >= 0; i--) {
          if (calls[i].pid === row.pid) {
            calls[i] =
              row.kind === 'meta' ? { ...calls[i], meta: row.meta } : { ...calls[i], rc: row.rc }
            break
          }
        }
        continue
      }
      calls.push(row)
    }
    // 读全量护栏（P2c/H-0070）：最后一条带分页事实的**列表读**停在 has_more=true
    // ⇒ 本轮存在"没读到末尾就收工"的读取。中途 true 后来又翻到 false 不算。
    const lastListMeta = [...calls]
      .reverse()
      .find((c) => c.meta && c.meta.hasMore !== null && c.kind === 'read' && LIST_CMD_RE.test(` ${c.cmd} `))
    const unfinishedListRead = lastListMeta?.meta.hasMore === true ? lastListMeta.meta : null
    return {
      calls,
      writes: calls.filter((c) => c.kind === 'write'),
      reads: calls.filter((c) => c.kind === 'read').length,
      others: calls.filter((c) => c.kind === 'other').length,
      blocked: calls.filter((c) => c.blocked),
      // 非零退出的调用（rc 行只覆盖业务域命令；没有 rc 行的按"结局未知"不计入）
      failed: calls.filter((c) => typeof c.rc === 'number' && c.rc !== 0),
      unfinishedListRead,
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
    let line
    if (wHeads.length === 0) {
      line = `📋 本次实际执行的飞书调用（${n} 次，**均无写入**）：${heads.join('、')}`
    } else {
      line = `📋 本次实际执行的飞书调用（${n} 次，含写入 ${result.writes.length} 次）：写入 → ${wHeads.join('、')}`
    }
    // P0a 附加事实：失败的调用没有"结果"可言——2026-08-03 真机 okr 全 rc=3
    // 仍被编成"查询完成"，不披露失败数等于给编造背书
    if (result.failed?.length) {
      const fHeads = uniq(result.failed.map((c) => c.head)).slice(0, 6)
      line += `\n⚠️ 其中 ${result.failed.length} 次调用失败（非零退出）：${fHeads.join('、')}——失败调用不产生结果，相关结论不可依据。`
    }
    // P2 附加事实（同样只陈述、不判断）：
    // 读全量护栏——列表读停在 has_more=true，说明结论可能建立在部分数据上
    if (result.unfinishedListRead) {
      const m = result.unfinishedListRead
      const cnt = m.count != null ? `，本页 ${m.count} 条` : ''
      const tot = m.total != null ? `，表内共 ${m.total} 条` : ''
      line += `\n⚠️ 有列表读取未读到末尾（has_more=true${cnt}${tot}）——上面的结论可能只基于部分数据。`
    }
    // 身份硬约束——被拦下的 bot 身份/策略修改尝试，用户有权知道
    if (result.blocked?.length) {
      line += `\n🚫 拦截 ${result.blocked.length} 次身份越权调用（bot 身份或身份策略修改，平台要求全部操作使用你本人授权）。`
    }
    return line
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
