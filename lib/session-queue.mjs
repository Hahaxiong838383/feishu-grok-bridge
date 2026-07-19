/**
 * Per-key serial queue; different keys run concurrently (optional global cap).
 * Task timeout only unblocks the chain — original task is not aborted.
 */
import { resolveTimerTimeoutMs } from './timer.mjs'

/**
 * @param {{
 *   maxParallel?: number,
 *   taskTimeoutMs?: number,
 *   onTaskTimeout?: (key: string, ms: number) => void,
 *   log?: (...a:any[])=>void,
 * }} [opts]
 */
export function createSessionQueue(opts = {}) {
  const maxParallel = Math.max(1, Number(opts.maxParallel || 3))
  const taskTimeoutMs = Number(opts.taskTimeoutMs || 0)
  const onTaskTimeout = opts.onTaskTimeout
  const log = opts.log || (() => {})

  /** @type {Map<string, Promise<void>>} */
  const chains = new Map()
  /** @type {Map<string, number>} pending tasks per key (queued+running) */
  const depths = new Map()
  let activeGlobal = 0
  /** @type {Array<() => void>} */
  const waiters = []

  function acquireSlot() {
    if (activeGlobal < maxParallel) {
      activeGlobal += 1
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      waiters.push(() => {
        activeGlobal += 1
        resolve()
      })
    })
  }

  function releaseSlot() {
    activeGlobal = Math.max(0, activeGlobal - 1)
    const next = waiters.shift()
    if (next) next()
  }

  async function boundedRun(key, task) {
    await acquireSlot()
    try {
      if (!Number.isFinite(taskTimeoutMs) || taskTimeoutMs <= 0) {
        return await task()
      }
      const ms = resolveTimerTimeoutMs(taskTimeoutMs, 5 * 60 * 1000)
      let timer
      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => {
          try {
            onTaskTimeout?.(key, ms)
          } catch {
            /* ignore */
          }
          log('session-queue timeout eviction', key, `${ms}ms`)
          resolve({ __timeout: true })
        }, ms)
      })
      try {
        return await Promise.race([task(), timeoutPromise])
      } finally {
        if (timer) clearTimeout(timer)
      }
    } finally {
      releaseSlot()
    }
  }

  function bumpDepth(key, delta) {
    const n = Math.max(0, (depths.get(key) || 0) + delta)
    if (n === 0) depths.delete(key)
    else depths.set(key, n)
    return n
  }

  /**
   * @param {string} key
   * @param {() => Promise<any>} task
   */
  function enqueue(key, task) {
    const k = String(key || 'default')
    const depthBefore = bumpDepth(k, 1)
    const previous = chains.get(k) || Promise.resolve()
    const run = () => boundedRun(k, task)
    const next = previous.then(run, run).finally(() => {
      bumpDepth(k, -1)
    })
    const tracker = next.then(
      () => {},
      () => {},
    )
    chains.set(k, tracker)
    tracker.finally(() => {
      if (chains.get(k) === tracker) chains.delete(k)
    })
    // attach queue position for callers
    next.queuePosition = depthBefore
    return next
  }

  function depth(key) {
    return depths.get(String(key || 'default')) || 0
  }

  function totalDepth() {
    let n = 0
    for (const v of depths.values()) n += v
    return n
  }

  function stats() {
    return {
      chainKeys: chains.size,
      activeGlobal,
      waiting: waiters.length,
      maxParallel,
      depths: Object.fromEntries(depths),
      totalDepth: totalDepth(),
    }
  }

  return { enqueue, stats, depth, totalDepth }
}
