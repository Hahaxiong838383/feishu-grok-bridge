import { createFairCapacityScheduler } from './fair-capacity-scheduler.mjs'

/**
 * Coordinate immediate foreground-to-background handoff when a new task arrives.
 * Active work stays counted after handoff so callers can enforce a real global cap.
 */
export function createForegroundYieldController(opts = {}) {
  const signals = new Map()
  const scheduler = createFairCapacityScheduler(opts)

  async function open(key, { yieldable = true, maxActive = opts.maxActive || 1, ...fairness } = {}) {
    const normalizedKey = String(key || 'default')
    const token = Symbol(normalizedKey)
    const grant = await scheduler.acquire(token, {
      key: normalizedKey,
      sessionKey: fairness.sessionKey || normalizedKey,
      maxActive,
      ...fairness,
    })

    let resolveSignal = null
    const signal = new Promise((resolve) => {
      resolveSignal = resolve
    })
    if (yieldable) {
      if (signals.has(normalizedKey)) {
        scheduler.release(token)
        throw new Error(`foreground yield lease already exists: ${normalizedKey}`)
      }
      signals.set(normalizedKey, {
        token,
        settled: false,
        resolve: resolveSignal,
      })
    }

    let signalClosed = false
    let finished = false
    function closeSignal() {
      if (signalClosed) return false
      signalClosed = true
      const current = signals.get(normalizedKey)
      if (current?.token === token) signals.delete(normalizedKey)
      return true
    }
    function finish() {
      if (finished) return false
      finished = true
      scheduler.release(token)
      closeSignal()
      return true
    }

    return { signal, closeSignal, finish, waitedMs: grant.waitedMs, waitReason: grant.reason }
  }

  function request(key, reason = 'new_task') {
    const current = signals.get(String(key || 'default'))
    if (!current || current.settled) return false
    current.settled = true
    current.resolve({ reason: String(reason || 'new_task') })
    return true
  }

  function activeCount() {
    return scheduler.snapshot().active
  }

  function waitingCount() {
    return scheduler.snapshot().waiting
  }

  function hasYieldable(key) {
    return signals.has(String(key || 'default'))
  }

  return { open, request, activeCount, waitingCount, hasYieldable, snapshot: scheduler.snapshot }
}
