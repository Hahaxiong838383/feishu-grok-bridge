/**
 * `.env` 热加载（2026-09-06 重启机制 Phase 0 第 6 项）。
 *
 * 为什么：近 30 天 67 次重启里相当一部分只是改一个 uid 门 / 灰度开关，而每次重启都有
 * 四个伤害窗口（drain 仍接单 / ~30 s 无人接消息 / 开机风暴 / worker 杀在途）。
 * 凡是**在调用时刻读 process.env** 的键，改完文件就该生效，不必重启。
 *
 * 纪律：只热应用白名单键（已核实是调用时读的）；其它键变了只记一行「需重启」，
 * 绝不偷偷应用——启动时读一次的键（端口 / 路径 / 凭据 / 定时器间隔）热改等于制造
 * 「配置文件 ≠ 运行态」的新坑，比要求重启更糟。
 */
import fs from 'node:fs/promises'

export const HOT_ENV_KEYS = new Set([
  'H_DM_QUOTE_PILOT',
  // 服务端召回注入（lib/memory-recall.mjs recallConfig 每次调用读 process.env）
  'H_MEMORY_RECALL_INJECT_UIDS',
  'H_MEMORY_RECALL_INJECT_GROUP',
  'H_MEMORY_RECALL_MAX_ITEMS_SHORT',
  'H_MEMORY_RECALL_MAX_ITEMS_FULL',
  'H_MEMORY_RECALL_MAX_CHARS_SHORT',
  'H_MEMORY_RECALL_MAX_CHARS_FULL',
  'H_MEMORY_RECALL_TIMEOUT_MS',
  'H_MEMORY_RECALL_QUERY_LIMIT',
  'H_MEMORY_RECALL_SNIPPET_CHARS',
  'H_MEMORY_RECALL_MIN_QUERY_CHARS',
  // grok 自带记忆工具开关（lib/grok-runner.mjs 每次 runGrok 读）
  'H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS',
  // 记忆管线开关（bridge pushMirror / memory-conflict 每次调用读）
  'H_MEMORY_MIRROR',
  'H_MEMORY_CONFLICT',
  'H_MEMORY_DIGEST',
  'H_CONFLICT_RETRY_MS',
  // 历史注入预算（bridge 每个任务读）
  'CHAT_HISTORY_MAX_CHARS',
  'CHAT_HISTORY_ON_SHORT',
])
/** uid 门约定按调用时刻解析（lib/uid-gate.mjs 的用法），整族放行。 */
export const HOT_ENV_KEY_RE = /^H_[A-Z0-9_]*_UIDS$/

export function isHotEnvKey(key) {
  return HOT_ENV_KEYS.has(key) || HOT_ENV_KEY_RE.test(String(key || ''))
}

/** 与 bridge/runner-worker 的 loadEnvFile 同一套解析：跳过空行/#，首个 = 切分，去首尾成对引号。 */
export function parseEnvText(text) {
  const out = new Map()
  for (const line of String(text || '').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i <= 0) continue
    const k = t.slice(0, i).trim()
    let v = t.slice(i + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    out.set(k, v)
  }
  return out
}

/**
 * 把 next（新文件内容）与 prev（上次快照）对撞，只把热键差异写进 env。
 * 返回 { applied, removed, needsRestart }：needsRestart 是非热键的变化（新增/改值/删除），只报告不应用。
 */
export function applyHotEnv({ prev = new Map(), next = new Map(), env = process.env } = {}) {
  const applied = []
  const removed = []
  const needsRestart = []
  for (const [k, v] of next) {
    if (!isHotEnvKey(k)) {
      if (!prev.has(k) || prev.get(k) !== v) needsRestart.push(k)
      continue
    }
    if (env[k] !== v) {
      env[k] = v
      applied.push(k)
    }
  }
  for (const [k] of prev) {
    if (next.has(k)) continue
    if (!isHotEnvKey(k)) {
      needsRestart.push(k)
      continue
    }
    if (env[k] !== undefined) {
      delete env[k]
      removed.push(k)
    }
  }
  return { applied, removed, needsRestart }
}

/**
 * 轮询 mtime（默认 15 s）+ SIGHUP 立即重载。启动时只做快照不应用（进程起来时 loadEnvFile 已读过）。
 * 文件消失时不动（不会把生产配置清空）。
 */
export function startEnvHotReload({
  file,
  intervalMs = 15_000,
  env = process.env,
  log = () => {},
  readFile = (p) => fs.readFile(p, 'utf8'),
  stat = (p) => fs.stat(p),
  onSignal = true,
} = {}) {
  let prev = null
  let lastMtime = 0
  let timer = null
  let running = false

  async function snapshotNow() {
    try {
      const st = await stat(file)
      lastMtime = st.mtimeMs
      prev = parseEnvText(await readFile(file))
    } catch {
      prev = new Map()
    }
  }

  async function reload(reason = 'manual') {
    if (running) return null
    running = true
    try {
      const next = parseEnvText(await readFile(file))
      if (!prev) prev = next
      const result = applyHotEnv({ prev, next, env })
      prev = next
      if (result.applied.length || result.removed.length) {
        log('env hot reload', `reason=${reason}`, `applied=${result.applied.join(',') || '-'}`, `removed=${result.removed.join(',') || '-'}`)
      }
      if (result.needsRestart.length) log('env changed (needs restart)', result.needsRestart.join(','))
      return result
    } catch (e) {
      log('env hot reload fail', String(e?.message || e).slice(0, 120))
      return null
    } finally {
      running = false
    }
  }

  async function tick() {
    try {
      const st = await stat(file)
      if (st.mtimeMs !== lastMtime) {
        lastMtime = st.mtimeMs
        await reload('mtime')
      }
    } catch {
      /* 文件暂时不在：不动运行态 */
    }
  }

  const ready = snapshotNow().then(() => {
    timer = setInterval(() => void tick(), Math.max(1_000, Number(intervalMs) || 15_000))
    timer.unref?.()
  })
  const onHup = () => void reload('SIGHUP')
  if (onSignal) process.on('SIGHUP', onHup)

  return {
    ready,
    reload,
    tick,
    stop() {
      if (timer) clearInterval(timer)
      timer = null
      if (onSignal) process.off('SIGHUP', onHup)
    },
    snapshot() {
      return { file, intervalMs, hotKeysInFile: prev ? [...prev.keys()].filter(isHotEnvKey) : [] }
    },
  }
}
