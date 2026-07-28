function safeWeight(value, fallback = 1) {
  const weight = Number(value)
  return Number.isFinite(weight) && weight > 0 ? Math.min(weight, 100) : fallback
}

export function parseWeightMap(value) {
  const result = new Map()
  const text = String(value || '').trim()
  if (!text) return result
  for (const item of text.split(',')) {
    const [rawKey, rawWeight] = item.split(':')
    const key = String(rawKey || '').trim()
    if (!key) continue
    result.set(key, safeWeight(rawWeight))
  }
  return result
}

/**
 * Single-host weighted fair capacity scheduler.
 *
 * Capacity is global, while waiters are selected by normalized service already
 * received at three dimensions: App, engine, then session. Identifiers stay in
 * memory; snapshot() only exposes anonymous aggregate counters.
 */
export function createFairCapacityScheduler({
  maxActive = 1,
  appWeights = new Map(),
  engineWeights = new Map(),
  now = () => Date.now(),
  log = () => {},
} = {}) {
  let capacity = Math.max(1, Number(maxActive) || 1)
  let sequence = 0
  let grants = 0
  let waitTotalMs = 0
  let waitMaxMs = 0
  const active = new Map()
  const waiters = []
  const serviceByApp = new Map()
  const serviceByEngine = new Map()
  const serviceBySession = new Map()

  function metadata(input = {}) {
    const appKey = String(input.appKey || 'default-app')
    const engine = String(input.engine || 'unknown')
    const sessionKey = String(input.sessionKey || input.key || 'default-session')
    return {
      appKey,
      engine,
      sessionKey,
      reason: String(input.reason || 'capacity').slice(0, 64),
      appWeight: safeWeight(input.appWeight, appWeights.get(appKey) || 1),
      engineWeight: safeWeight(input.engineWeight, engineWeights.get(engine) || 1),
      sessionWeight: safeWeight(input.sessionWeight, 1),
    }
  }

  function score(waiter) {
    const meta = waiter.meta
    return [
      Number(serviceByApp.get(meta.appKey) || 0),
      Number(serviceByEngine.get(meta.engine) || 0),
      Number(serviceBySession.get(`${meta.appKey}:${meta.sessionKey}`) || 0),
      waiter.sequence,
    ]
  }

  function compare(left, right) {
    const a = score(left)
    const b = score(right)
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] !== b[index]) return a[index] - b[index]
    }
    return 0
  }

  function recordGrant(token, meta, enqueuedAt) {
    const grantedAt = now()
    const waitedMs = Math.max(0, grantedAt - enqueuedAt)
    grants += 1
    waitTotalMs += waitedMs
    waitMaxMs = Math.max(waitMaxMs, waitedMs)
    serviceByApp.set(meta.appKey, Number(serviceByApp.get(meta.appKey) || 0) + 1 / meta.appWeight)
    serviceByEngine.set(meta.engine, Number(serviceByEngine.get(meta.engine) || 0) + 1 / meta.engineWeight)
    const sessionId = `${meta.appKey}:${meta.sessionKey}`
    serviceBySession.set(sessionId, Number(serviceBySession.get(sessionId) || 0) + 1 / meta.sessionWeight)
    active.set(token, { meta, grantedAt, waitedMs })
    return { waitedMs, reason: meta.reason }
  }

  function drain() {
    while (active.size < capacity && waiters.length > 0) {
      waiters.sort(compare)
      const waiter = waiters.shift()
      const grant = recordGrant(waiter.token, waiter.meta, waiter.enqueuedAt)
      waiter.resolve(grant)
    }
  }

  async function acquire(token, input = {}) {
    const requestedCapacity = Math.max(1, Number(input.maxActive) || capacity)
    capacity = requestedCapacity
    const meta = metadata(input)
    const enqueuedAt = now()
    if (active.size < capacity && waiters.length === 0) {
      return recordGrant(token, meta, enqueuedAt)
    }
    return new Promise((resolve) => {
      waiters.push({ token, meta, enqueuedAt, sequence: sequence += 1, resolve })
      log('fair scheduler queued', `engine=${meta.engine}`, `reason=${meta.reason}`, `waiting=${waiters.length}`)
      drain()
    })
  }

  function release(token) {
    const removed = active.delete(token)
    if (removed) drain()
    return removed
  }

  function snapshot() {
    const waitingByEngine = {}
    const waitingByReason = {}
    let oldestWaitMs = 0
    for (const waiter of waiters) {
      waitingByEngine[waiter.meta.engine] = Number(waitingByEngine[waiter.meta.engine] || 0) + 1
      waitingByReason[waiter.meta.reason] = Number(waitingByReason[waiter.meta.reason] || 0) + 1
      oldestWaitMs = Math.max(oldestWaitMs, Math.max(0, now() - waiter.enqueuedAt))
    }
    const activeByEngine = {}
    for (const record of active.values()) {
      activeByEngine[record.meta.engine] = Number(activeByEngine[record.meta.engine] || 0) + 1
    }
    return {
      policy: 'weighted-fair-v1',
      max: capacity,
      active: active.size,
      waiting: waiters.length,
      oldestWaitMs,
      averageWaitMs: grants ? Math.round(waitTotalMs / grants) : 0,
      maxWaitMs: waitMaxMs,
      grants,
      activeByEngine,
      waitingByEngine,
      waitingByReason,
    }
  }

  return { acquire, release, snapshot }
}
