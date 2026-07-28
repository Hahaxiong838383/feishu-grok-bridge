/**
 * Coordinate immediate foreground-to-background handoff when a new task arrives.
 * Active work stays counted after handoff so callers can enforce a real global cap.
 */
export function createForegroundYieldController() {
  const signals = new Map()
  const activeWork = new Set()
  const waiters = []

  async function acquire(token, maxActive) {
    const limit = Math.max(1, Number(maxActive || 1))
    if (activeWork.size < limit) {
      activeWork.add(token)
      return
    }
    await new Promise((resolve) => {
      waiters.push({ token, limit, resolve })
    })
  }

  function release(token) {
    activeWork.delete(token)
    while (waiters.length > 0) {
      const next = waiters[0]
      if (activeWork.size >= next.limit) break
      waiters.shift()
      activeWork.add(next.token)
      next.resolve()
    }
  }

  async function open(key, { yieldable = true, maxActive = 1 } = {}) {
    const normalizedKey = String(key || 'default')
    const token = Symbol(normalizedKey)
    await acquire(token, maxActive)

    let resolveSignal = null
    const signal = new Promise((resolve) => {
      resolveSignal = resolve
    })
    if (yieldable) {
      if (signals.has(normalizedKey)) {
        release(token)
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
      release(token)
      closeSignal()
      return true
    }

    return { signal, closeSignal, finish }
  }

  function request(key, reason = 'new_task') {
    const current = signals.get(String(key || 'default'))
    if (!current || current.settled) return false
    current.settled = true
    current.resolve({ reason: String(reason || 'new_task') })
    return true
  }

  function activeCount() {
    return activeWork.size
  }

  function waitingCount() {
    return waiters.length
  }

  function hasYieldable(key) {
    return signals.has(String(key || 'default'))
  }

  return { open, request, activeCount, waitingCount, hasYieldable }
}
