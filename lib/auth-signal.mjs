import fs from 'node:fs/promises'

/**
 * 授权墙信号通道（方案 2′，2026-07-31）。
 *
 * 为什么需要它 —— 一个反直觉的实测结论：
 * grok 以 `--output-format plain` 跑时，**stdout 里只有 agent 的最终回复文本，
 * 工具输出一个字都没有**（真机探针：让它 `echo <标记>`，stdout 全文只有 "done"，
 * 标记出现 0 次；stderr 0 行）。所以平台的检测器
 * （`lib/interactive-wait.mjs`，吃的是 `publishOutput(stdout, stderr)`）
 * **从来就看不见工具输出**——今天能发授权卡，靠的是 L0 skill 教 agent 把
 * 授权 URL **复述**进正文。那不是冗余，那是唯一的信号通道，而且是概率性的。
 *
 * 本模块开的是第二条通道，**完全不经过 agent**：lark-cli 审计 wrapper 每次调用
 * 都会往 `/srv/h-platform/audit/lark-cli/<uid>.log` 写一行，那是平台自己写的记录。
 * 任务开始时记下文件偏移，跑的过程中轮询新增部分，看到 `authreq=` 就知道
 * 「这个 Bot 撞授权墙了、它想要哪些域」，直接走发卡路径。
 *
 * 边界（别高估它）：
 * - **只在审计 wrapper 挂着时有效**。wrapper 是 `H_LARK_AUDIT` 控制 ro-bind 的，
 *   关掉审计 = 本通道一起失效，退回「靠 agent 复述」的老路（不会更糟，但要知道）。
 * - 一次 run 只发一次信号（与 `interactive-wait` 的 `userActionSent` 同语义）。
 * - 轮询失败一律吞掉：这是观测通道，绝不允许它把任务搞挂。
 */

/** wrapper 写的结构化字段：`authreq=domain:calendar,slides` / `authreq=scope:a:b:c` / `authreq=recommend` */
const AUTHREQ_RE = /\bauthreq=(\S+)/

/** 合法域集合与 `interactive-wait.mjs` 同源（CLI `auth login --help` 列的）。 */
const LARK_DOMAINS = new Set([
  'application', 'approval', 'apps', 'attendance', 'base', 'calendar', 'contact',
  'docs', 'drive', 'event', 'im', 'mail', 'markdown', 'mindnotes', 'minutes',
  'note', 'okr', 'sheets', 'slides', 'task', 'vc', 'wiki', 'all',
])
const SCOPE_RE = /^[a-z][a-z0-9_.-]*:[a-zA-Z0-9_.:-]+$/

/**
 * 从审计日志的一段新增文本里解析出授权计划。
 * @param {string} text
 * @returns {{domains:string[], scopes:string[], recommend:boolean}|null}
 */
export function parseAuthSignal(text) {
  const domains = new Set()
  const scopes = new Set()
  let seen = false
  for (const line of String(text || '').split('\n')) {
    const m = line.match(AUTHREQ_RE)
    if (!m) continue
    seen = true
    const payload = m[1]
    if (payload === 'recommend') continue
    const [kind, rest] = payload.split(':', 2)
    if (!rest) continue
    // scope 形如 domain:resource:action，split(':',2) 会把后半段整个留在 rest
    const raw = payload.startsWith('scope:') ? payload.slice('scope:'.length) : rest
    for (const item of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (kind === 'domain') {
        if (LARK_DOMAINS.has(item)) domains.add(item)
      } else if (kind === 'scope') {
        if (SCOPE_RE.test(item)) scopes.add(item)
      }
    }
  }
  if (!seen) return null
  return {
    domains: [...domains].sort(),
    scopes: [...scopes].sort(),
    recommend: domains.size === 0 && scopes.size === 0,
  }
}

/**
 * 建一个跟着单次 run 生命周期的审计日志监视器。
 *
 * @param {object} opts
 * @param {string} opts.logPath 该租户的审计日志绝对路径
 * @param {(plan:{domains:string[],scopes:string[],recommend:boolean})=>any} opts.onSignal
 * @param {number} [opts.intervalMs=2000]
 * @param {(...a:any[])=>void} [opts.log]
 */
export function createAuthSignalWatcher({ logPath, onSignal, intervalMs = 2000, log = () => {} } = {}) {
  if (!logPath || typeof onSignal !== 'function') {
    return { start: async () => {}, stop: () => {}, enabled: false }
  }
  let offset = 0
  let timer = null
  let fired = false
  let stopped = false

  async function size() {
    try {
      return (await fs.stat(logPath)).size
    } catch {
      return 0
    }
  }

  async function tick() {
    if (stopped || fired) return
    try {
      const now = await size()
      // 日志被轮转/截断过 → 偏移重置，别读到错位的字节
      if (now < offset) offset = 0
      if (now <= offset) return
      const fh = await fs.open(logPath, 'r')
      try {
        const buf = Buffer.alloc(now - offset)
        await fh.read(buf, 0, buf.length, offset)
        offset = now
        const plan = parseAuthSignal(buf.toString('utf8'))
        if (plan && !fired) {
          fired = true
          log('auth signal from audit log', JSON.stringify(plan))
          Promise.resolve(onSignal(plan)).catch(() => {})
        }
      } finally {
        await fh.close()
      }
    } catch {
      /* 观测通道：任何异常都不得影响任务 */
    }
  }

  return {
    enabled: true,
    async start() {
      offset = await size() // 只看本次 run 开始之后新增的
      stopped = false
      fired = false
      timer = setInterval(() => void tick(), Math.max(500, Number(intervalMs) || 2000))
      if (typeof timer.unref === 'function') timer.unref()
    },
    stop() {
      stopped = true
      if (timer) clearInterval(timer)
      timer = null
    },
  }
}
