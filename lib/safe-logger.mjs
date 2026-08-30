/**
 * 日志脱敏（2026-07-31 事故驱动）。
 *
 * 事故：Mini 换 IP 后 dev198 的出境代理失联，飞书 SDK 每次取 tenant_access_token
 * 都抛 AxiosError。SDK 默认 logger 是 `console.error('[error]:', ...msg)`，
 * Node 的 util.inspect 把整个 error 对象展开 —— 其中 `config.data` 正是
 * `{"app_id":"cli_…","app_secret":"…"}`。**某个用户 Bot 的真实凭据就这样被
 * 反复写进 journald 几十次。** 同一波故障里 unhandledRejection 的默认处理器
 * 也 dump 了同一个对象。
 *
 * 教训：**别把不是你写的对象整个丢进日志。** 第三方错误对象携带什么，
 * 你不知道，也不该赌。只提取你需要的字段。
 *
 * 本模块提供：
 *   - safeFormat(value)          任意值 → 只含安全字段的短字符串
 *   - createSafeLarkLogger(log)  给飞书 SDK 用的 logger（接口见 SDK types/index.d.ts）
 *   - installSafeProcessHandlers 让 unhandledRejection/uncaughtException 也只打安全字段
 */

/** 键名命中即整个值不进日志。宁可多拦，日志少一个字段不致命，漏一个凭据是事故。 */
const SECRET_KEY_RE = /(secret|token|password|passwd|credential|authorization|cookie|api[_-]?key|private[_-]?key|signature|access[_-]?key)/i

/** 值本身看起来像凭据时也打码（即使键名无辜）。 */
const SECRET_VALUE_PATTERNS = [
  /\b(sk|xai|xoxb|ghp|gho|glpat)-[A-Za-z0-9_-]{16,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\b[ut]-[A-Za-z0-9]{32,}/g,
  /"app_secret"\s*:\s*"[^"]*"/gi,
  /\b[A-Za-z0-9]{28,}\b/g, // 长无分隔随机串：飞书 app_secret 就是这形态
]

/** 对纯文本做兜底打码。 */
export function redactText(input, max = 400) {
  let s = String(input == null ? '' : input)
  for (const re of SECRET_VALUE_PATTERNS) s = s.replace(re, '<已脱敏>')
  return s.length > max ? `${s.slice(0, max)}…(截断)` : s
}

/** 从 axios / fetch 风格的错误里只挑安全字段。绝不碰 config.data / headers / request / response.data。 */
function errorShape(err) {
  const out = {}
  for (const k of ['name', 'code', 'errno', 'syscall', 'status']) {
    if (err?.[k] !== undefined) out[k] = err[k]
  }
  if (err?.message) out.message = redactText(err.message, 200)
  // axios: config 里只取方法与 URL（URL 的 query 也可能带 token，一并打码）
  const cfg = err?.config
  if (cfg) {
    if (cfg.method) out.method = String(cfg.method).slice(0, 10)
    if (cfg.url) out.url = redactText(String(cfg.url).split('?')[0], 160)
  }
  const st = err?.response?.status
  if (st !== undefined) out.httpStatus = st
  // 飞书业务错误码在 response.data.code —— 只取码和 msg，不取整个 data
  const rd = err?.response?.data
  if (rd && typeof rd === 'object') {
    if (rd.code !== undefined) out.larkCode = rd.code
    if (rd.msg) out.larkMsg = redactText(String(rd.msg), 120)
  }
  if (err?.cause && err.cause !== err) out.cause = errorShape(err.cause)
  return out
}

/** 任意值 → 安全短串。 */
export function safeFormat(value, depth = 0) {
  if (value == null) return String(value)
  if (value instanceof Error) return `${value.name || 'Error'} ${JSON.stringify(errorShape(value))}`
  const t = typeof value
  if (t === 'string') return redactText(value)
  if (t === 'number' || t === 'boolean' || t === 'bigint') return String(value)
  if (t === 'function' || t === 'symbol') return `[${t}]`
  if (depth >= 3) return '[深度截断]'
  if (Array.isArray(value)) {
    return `[${value.slice(0, 8).map((v) => safeFormat(v, depth + 1)).join(', ')}${value.length > 8 ? ', …' : ''}]`
  }
  // axios error 有 isAxiosError 但不是 Error 实例的情况也照 error 处理
  if (value.isAxiosError || value.stack) return `Error ${JSON.stringify(errorShape(value))}`
  const parts = []
  for (const [k, v] of Object.entries(value).slice(0, 12)) {
    if (SECRET_KEY_RE.test(k)) { parts.push(`${k}=<已脱敏>`); continue }
    parts.push(`${k}=${safeFormat(v, depth + 1)}`)
  }
  return `{${parts.join(' ')}}`
}

/**
 * 给飞书 SDK 的 logger。接口取自 node-sdk types/index.d.ts：
 *   { error, warn, info, debug, trace }: (...msg: any[]) => void
 * @param {(...a:any[])=>void} log 平台自己的日志函数
 */
export function createSafeLarkLogger(log = () => {}) {
  const at = (level) => (...msg) => {
    try {
      log(`[lark-sdk ${level}]`, msg.map((m) => safeFormat(m)).join(' '))
    } catch {
      /* 日志绝不允许把主流程搞挂 */
    }
  }
  return { error: at('error'), warn: at('warn'), info: at('info'), debug: at('debug'), trace: at('trace') }
}

/**
 * 接管 unhandledRejection / uncaughtException 的默认打印。
 *
 * ⚠️ **保留原有崩溃语义**：实测（2026-07-31 11:23:02）未捕获拒绝会让进程
 * `exit code=1` 然后由 systemd 重启。加了监听器会抑制 Node 的默认行为，
 * 所以这里必须显式 exit(1)，否则会把「崩溃重启」悄悄变成「带病运行」。
 */
/**
 * 进程级安全兜底。两类事件语义**必须分开**（2026-08-30 真机事故拍板）：
 *
 * - unhandledRejection：默认**记日志不退出**。旧行为是 exit(1)——结果单个租户
 *   点一下「新会话」按钮，一条 fire-and-forget 任务链的 rejection 逃逸，就把
 *   17 个 Bot 共用的投递面整个打崩（bridge.mjs 有 28 处裸 `void fn()`，逐个补
 *   catch 防不住未来新增）。且崩溃路径不走 ExecStop drain → 顺手制造孤儿任务。
 *   一个没人接的 promise 几乎总是业务级疏漏，不是进程状态损坏——用显眼日志
 *   （UNHANDLED_REJECTION 标记，巡检可 grep）+ 脱敏 stack（直指构造点）来暴露，
 *   不用全平台下线来暴露。要旧行为传 exitOnUnhandledRejection: true。
 * - uncaughtException：**保持 exit(1)**。同步异常逃逸到事件循环顶层后进程状态
 *   不可信，带病运行才是真风险；systemd 会拉起。
 */
export function installSafeProcessHandlers({
  log = () => {},
  exit = (c) => process.exit(c),
  exitOnUnhandledRejection = false,
} = {}) {
  process.on('unhandledRejection', (reason) => {
    try {
      // stack 直指 Error 构造点（不是「谁没接」，但足以定位泄漏链路）
      const stackHead = String(reason?.stack || '').split('\n').slice(0, 5).join(' | ')
      log('UNHANDLED_REJECTION（已脱敏，进程继续运行）', safeFormat(reason), redactText(stackHead, 400))
    } catch { /* ignore */ }
    if (exitOnUnhandledRejection) exit(1)
  })
  process.on('uncaughtException', (err) => {
    try {
      log('uncaught exception（原始对象已脱敏，不 dump）', safeFormat(err))
    } catch { /* ignore */ }
    exit(1)
  })
}
