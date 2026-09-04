/**
 * H · BYOS 用户任务的摩擦记录 —— **只记形状，不记一个字的正文**。
 *
 * ## 为什么不能复用 evolve-log 的 appendFriction
 *
 * 那一份是 owner（平台管理员本人）的自进化沉淀，它**故意记原话**：
 * `summary` 是提问、`detail` 是回复，因为要喂给进化顾问分析"哪类任务老失败"。
 * 管理员记自己的话没有问题。
 *
 * 同一个写法搬到多租户用户身上就是**隐私事故**：用户的提问和助手的回复
 * 会落进平台侧的共享日志，还会出现在管理员看得到的界面上。
 * 这正是「他人数据」那条红线 —— 不是"注意脱敏"能解决的，
 * 是这类数据根本不该进这个管道。
 *
 * 所以本模块的取值策略是**只记形状**：
 *   成没成 / 跑了多久 / 失败属于哪一类 / 提问和回复各多少字符。
 * 够回答「这个用户是不是一直在超时」「昨天那波失败是不是同一类」，
 * 而**拿不到任何一句原话**——包括错误文本，因为引擎报错里可能回显提示词片段。
 *
 * 字符数是刻意保留的：它能暴露"回复被截断""提问超长"这类问题，
 * 而单看一个数字复原不出内容。
 *
 * ## 落盘位置
 *
 * 每个用户一个文件，写在执行面 bridge 侧（**不在用户沙箱里**）：
 * 沙箱里的东西助手自己读得到，运维记录混进去会干扰它干活。
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { evolveRoot } from './evolve-log.mjs'

/** 单个用户的记录文件超过这个大小就裁掉旧的。 */
const MAX_BYTES = Number(process.env.H_USER_FRICTION_MAX_BYTES || 256 * 1024)
/** 裁剪时保留最近多少条。 */
const KEEP_LINES = Number(process.env.H_USER_FRICTION_KEEP || 800)

/** 允许出现的 kind —— 白名单，写入前校验，防止上游传个奇怪的值进来。 */
export const FRICTION_KINDS = ['task_ok', 'task_error', 'timeout', 'max_turns', 'stopped', 'network']

/**
 * uid 直接拼进路径 → 必须消毒；但**光消毒会碰撞**，而且碰撞在这里的后果是
 * 两个用户的统计静默混进同一个文件（隐私事故的另一种形态）。
 *
 * 2026-07-26 真机验收才看见：uid `rayman.chen` 落成 `rayman_chen.jsonl` ——
 * 点号被我为了防 `..` 一起去掉了，于是 `a.b` 与 `a_b` 指向同一个文件。
 *
 * 修法是消毒**加**短哈希：消毒保证文件名安全、哈希保证不同 uid 必定不同文件。
 * 截断也因此变得安全（长 uid 截到 48 字符也不会撞）。
 */
export function userFrictionFile(bridgeRoot, uid) {
  const raw = String(uid)
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48)
  const sig = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 8)
  return path.join(evolveRoot(bridgeRoot), 'users', `${safe}-${sig}.jsonl`)
}

/**
 * 把失败信息归类成**枚举**，而不是留原文。
 * owner 侧原来内联的那串三元判断就是这个梯子，提出来两边共用，防止哪天改歪一边。
 *
 * @param {string} msg 引擎/网关报的错误文本（**只用来判类，不会被存下来**）
 * @returns {'timeout'|'max_turns'|'stopped'|'task_error'}
 */
export function classifyFailure(msg) {
  const s = String(msg || '')
  if (/max\s*turns/i.test(s)) return 'max_turns'
  if (/timeout/i.test(s)) return 'timeout'
  if (/stopped by user/i.test(s)) return 'stopped'
  // network（2026-09-04 新增）：传输层被掐断，与「模型/会话说不」是两回事。
  // 实测样本 `reqwest error stream: error sending request for url
  // (https://api.x.ai/v1/responses)`——8-30~9-03 三个租户 14 次零回复全是它。
  // ⚠️ 位置刻意排在最后一道判定之前：新类**只从兜底 task_error 里分流**，
  // 不抢 max_turns/timeout/stopped 任何一类，老断言因此全部保持原值。
  // ⚠️ 别把 ECONNRESET 之类的裸 errno 收进来——那是 task_error 的既有行为，
  // 收进来会悄悄改掉存量统计口径（test/user-friction.test.mjs:74 钉着它）。
  if (
    /reqwest error stream/i.test(s) ||
    /error sending request for url/i.test(s) ||
    /connection (reset|closed) before message completed/i.test(s)
  ) {
    return 'network'
  }
  return 'task_error'
}

/** 非负整数，拿不到就 null（「不知道」和「0」是两回事）。 */
function count(v) {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null
}

/**
 * 追加一条。**内部吞掉全部异常** —— 观测不该有能力弄坏被观测的任务。
 *
 * @param {string} bridgeRoot
 * @param {string} uid
 * @param {{kind:string, ok?:boolean, sec?:number, promptChars?:number, replyChars?:number}} ev
 */
export async function appendUserFriction(bridgeRoot, uid, ev) {
  if (!uid) return null
  try {
    const kind = FRICTION_KINDS.includes(ev?.kind) ? ev.kind : 'task_error'
    const row = {
      ts: new Date().toISOString(),
      kind,
      ok: ev?.ok === true,
      sec: ev?.sec == null ? null : Math.round(Number(ev.sec) * 10) / 10,
      promptChars: count(ev?.promptChars),
      replyChars: count(ev?.replyChars),
    }
    const file = userFrictionFile(bridgeRoot, uid)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.appendFile(file, `${JSON.stringify(row)}\n`, 'utf8')
    await trimIfBig(file)
    return row
  } catch {
    return null
  }
}

/** 涨太大就只留最近 KEEP_LINES 条。失败不抛——裁不动就先留着。 */
async function trimIfBig(file) {
  try {
    const st = await fs.stat(file)
    if (st.size <= MAX_BYTES) return
    const text = await fs.readFile(file, 'utf8')
    const lines = text.split('\n').filter((l) => l.trim())
    await fs.writeFile(file, `${lines.slice(-KEEP_LINES).join('\n')}\n`, 'utf8')
  } catch {
    /* 尽力而为 */
  }
}

/**
 * 读某个用户的记录。
 * @returns {Promise<Array<object>>} 读不到返回空数组（文件不存在 = 还没跑过任务）
 */
export async function readUserFriction(bridgeRoot, uid, { days = 14, limit = 500 } = {}) {
  let text = ''
  try {
    text = await fs.readFile(userFrictionFile(bridgeRoot, uid), 'utf8')
  } catch {
    return []
  }
  const cutoff = Date.now() - days * 86400_000
  const rows = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const o = JSON.parse(line)
      const t = Date.parse(o.ts || '')
      if (Number.isFinite(t) && t < cutoff) continue
      rows.push(o)
    } catch {
      /* 坏行跳过 */
    }
  }
  return rows.slice(-limit)
}

/** 分位数（最近这批样本上算，不做插值——样本少的时候插值是假精确）。 */
function pct(sorted, p) {
  if (!sorted.length) return null
  const i = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))
  return sorted[i]
}

/**
 * 汇总成界面能直接用的形状。
 * @param {Array<object>} rows
 */
export function summarizeFriction(rows) {
  const list = Array.isArray(rows) ? rows : []
  const byKind = {}
  let ok = 0
  const secs = []
  for (const r of list) {
    byKind[r.kind] = (byKind[r.kind] || 0) + 1
    if (r.ok) ok += 1
    if (typeof r.sec === 'number') secs.push(r.sec)
  }
  secs.sort((a, b) => a - b)
  const failed = list.length - ok
  return {
    total: list.length,
    ok,
    failed,
    byKind,
    // 成功率只在有样本时给；0 条时给 null 而不是 0%（「没数据」≠「全失败」）
    okRate: list.length ? Math.round((ok / list.length) * 100) : null,
    p50Sec: pct(secs, 0.5),
    p90Sec: pct(secs, 0.9),
    lastAt: list.length ? list[list.length - 1].ts : null,
    // 最近几条的原始形状，界面上按时间列出来（依然无正文）
    recent: list.slice(-8).reverse(),
  }
}
