/**
 * 派发保持（2026-09-06 重启机制 Phase 0 第 4b 项）。
 *
 * 目的：让 worker 重启对用户无感。ops/worker-restart.sh 重启 worker 前落一个保持文件，
 * bridge 看到它就**只收消息、不派新任务**（开始卡照发），等 worker 连回、保持撤掉，排队的
 * 任务再派发——最多晚几秒开始，而不是被 8 s SIGKILL 杀在半路。
 *
 * 安全阀：文件带 until（脚本被杀也不会永久卡住派发）；bridge 侧再设 maxWaitMs 上限，
 * 超过就照常派发并记日志（宁可撞上 worker 不在而失败重试，也不能无限期扣着用户任务）。
 * 文件路径：workspace/.state/runner-dispatch-hold.json，与 ops/worker-restart.sh、healthz.workerRestart 同一份。
 */
import fs from 'node:fs'

export function readDispatchHold(file, { now = Date.now } = {}) {
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
  const until = Date.parse(raw?.until || '')
  return {
    reason: String(raw?.reason || ''),
    until: Number.isFinite(until) ? new Date(until).toISOString() : null,
    active: Number.isFinite(until) && until > now(),
  }
}

export function createDispatchHold({
  file,
  pollMs = 250,
  maxWaitMs = 180_000,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = () => {},
} = {}) {
  const stats = { waiting: 0, holdsSeen: 0, lastHeldAt: null, maxWaitedMs: 0, forcedThrough: 0 }
  const iso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null)
  return {
    isActive() {
      return Boolean(readDispatchHold(file, { now })?.active)
    },
    /** 有保持就等到撤掉/过期/超过 maxWaitMs；没有立即返回。永不抛。 */
    async waitForRelease(tag = '') {
      let hold = readDispatchHold(file, { now })
      if (!hold?.active) return { held: false, waitedMs: 0 }
      const started = now()
      stats.waiting += 1
      stats.holdsSeen += 1
      stats.lastHeldAt = started
      log('dispatch hold: waiting', `reason=${hold.reason}`, `until=${hold.until}`, tag)
      let forced = false
      const maxWait = Math.max(1_000, Number(typeof maxWaitMs === 'function' ? maxWaitMs() : maxWaitMs) || 180_000)
      try {
        while (hold?.active) {
          if (now() - started >= maxWait) {
            forced = true
            stats.forcedThrough += 1
            log('dispatch hold: max wait exceeded, dispatching anyway', `maxWaitMs=${maxWait}`, tag)
            break
          }
          await sleep(pollMs)
          hold = readDispatchHold(file, { now })
        }
      } finally {
        stats.waiting -= 1
      }
      const waitedMs = now() - started
      if (waitedMs > stats.maxWaitedMs) stats.maxWaitedMs = waitedMs
      if (!forced) log('dispatch hold: released', `waitedMs=${waitedMs}`, tag)
      return { held: true, waitedMs, forced }
    },
    snapshot() {
      const hold = readDispatchHold(file, { now })
      return {
        active: Boolean(hold?.active),
        reason: hold?.reason || null,
        until: hold?.until || null,
        waiting: stats.waiting,
        holdsSeen: stats.holdsSeen,
        lastHeldAt: iso(stats.lastHeldAt),
        maxWaitedMs: stats.maxWaitedMs,
        forcedThrough: stats.forcedThrough,
      }
    },
  }
}
