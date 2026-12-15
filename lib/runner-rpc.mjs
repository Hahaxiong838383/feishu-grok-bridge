import { larkPermissionFields } from './tenant-lark-permission.mjs'
import crypto from 'node:crypto'
import { incompleteFields, incompleteStatus } from './incomplete-outcome.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'

export const RUNNER_RPC_VERSION = 1
export const RUNNER_RPC_EVENT_TYPES = new Set([
  'rpc_requested',
  'rpc_acked',
  'rpc_result',
  'rpc_error',
  'rpc_cancelled',
])

const RPC_METHODS = new Set(['run', 'runText', 'resume', 'cancel', 'status'])
const HOLD_METHODS = new Set(['run', 'runText', 'resume'])

function hashScope(scope) {
  const value = String(scope || '').trim()
  if (!value) return ''
  return crypto.createHash('sha256').update(value).digest('hex')
}

// RPC 请求键的安全限长。直接 slice 会把「尾部才有差异」的键切成同一个——
// fireDaily 的 taskId 前缀（sched-<uid>-<defHash>）恰好 ≥50，时间戳整段被切，
// 跨天同键命中 call() 的已完成重放，晨报冻结在首日结果（2026-08-12 真机：
// 8-07 首跑后连播 6 天旧内容，送达/健康态全绿无一层报警）。超限改
// 「原串前缀 + 全串 sha256 前 40 位」：同串必同键（重启容灾重放语义保留），
// 异串必异键（哈希吃进全串含尾部）。
export function boundedRequestId(value, limit = 50) {
  const raw = String(value || '').trim()
  if (!raw || raw.length <= limit) return raw
  const digest = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 40)
  return `${raw.slice(0, Math.max(1, limit - 41))}-${digest}`
}

function sanitize(value, depth = 0) {
  if (depth > 5 || typeof value === 'function' || typeof value === 'symbol') return undefined
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') return value.slice(0, 24000)
  if (Array.isArray(value)) return value.slice(0, 64).map((item) => sanitize(item, depth + 1)).filter((item) => item !== undefined)
  if (typeof value !== 'object') return undefined
  const output = {}
  for (const [key, item] of Object.entries(value)) {
    if (/token|secret|authorization|cookie|credential/i.test(key)) continue
    if (/^(?:sessionRuntime|mapStore|onProgress|onChildSpawn|onUserActionRequired|isStopped)$/i.test(key)) continue
    const cleaned = sanitize(item, depth + 1)
    if (cleaned !== undefined) output[key] = cleaned
  }
  return output
}

function safeError(err) {
  return {
    message: String(err?.message || err || 'runner rpc failed').slice(0, 800)
      .replace(/(?:https?|file):\/\/\S+/gi, '[redacted-url]')
      .replace(/(?:bearer|token|secret|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]'),
    code: err?.code ? String(err.code).slice(0, 80) : null,
    retryable: Boolean(err?.retryable || err?.isTimeout),
    ...incompleteFields(err),
    ...larkPermissionFields(err),
  }
}

function taskSummary(args = {}) {
  return String(args?.prompt || '')
    .replace(/\s+/g, ' ')
    .replace(/https?:\/\/\S+/gi, '[URL已脱敏]')
    // key=value / key: value —— 值可能带 Bearer/Basic 认证前缀，必须连前缀带值一起吃掉。
    // ⚠️ 旧式 `authorization\s*[:=]\s*\S+` 把 "Bearer" 这个词当成值吃掉，真 token 原样
    //    留在摘要里（2026-08-04 对抗探针实测），而这正是 HTTP 凭据最标准的写法。
    .replace(
      /\b(?:bearer|token|secret|authorization|cookie|api[_-]?key|app[_-]?secret|access[_-]?token|refresh[_-]?token|client[_-]?secret|user[_-]?code|flow[_-]?id|signature)\s*[:=]\s*(?:(?:bearer|basic)\s+)?\S+/gi,
      (match) => `${match.split(/[:=]/, 1)[0].trim()}=[已脱敏]`,
    )
    // 裸 Bearer/Basic 凭据（前面没有 Authorization 键名）
    .replace(/\b(?:bearer|basic)\s+\S+/gi, '[凭据已脱敏]')
    // OAuth 授权参数：只认 `=` 形式，避免把「错误 code: 500」这类正常描述误伤
    .replace(/\b(?:code|state|nonce)\s*=\s*\S+/gi, (match) => `${match.split('=', 1)[0].trim()}=[已脱敏]`)
    .trim()
    .slice(0, 180)
}

function replayRecord(request = {}) {
  const args = request.args || {}
  const options = args.options || {}
  if (options.replayable === false) return null
  const prompt = String(args.prompt || '').slice(0, 24000)
  const receiveId = String(options.chatId || '').slice(0, 256)
  if (!prompt || !receiveId) return null
  return {
    requestId: String(request.requestId || '').slice(0, 128),
    taskId: String(request.taskId || '').slice(0, 128),
    prompt,
    receiveId,
    sessionKey: options.sessionKey ? String(options.sessionKey).slice(0, 512) : null,
    taskMode: options.taskMode?.mode === 'short' ? 'short' : options.taskMode?.mode === 'full' ? 'full' : null,
    engine: options.engine ? String(options.engine).slice(0, 64) : null,
    enqueuedAt: request.requestedAt || null,
  }
}

function reduceEvents(events) {
  const requests = new Map()
  for (const event of events) {
    if (!RUNNER_RPC_EVENT_TYPES.has(event?.type) || !event.requestId) continue
    if (event.type === 'rpc_requested') {
      if (!requests.has(event.requestId)) {
        requests.set(event.requestId, {
          ...event.record,
          status: 'requested',
          requestedAt: event.ts,
          updatedAt: event.ts,
          result: null,
          error: null,
        })
      }
      continue
    }
    const request = requests.get(event.requestId)
    if (!request || !['requested', 'running'].includes(request.status)) continue
    request.updatedAt = event.ts || request.updatedAt
    if (event.type === 'rpc_acked') {
      request.status = 'running'
      request.ackedAt = event.ts
    } else if (event.type === 'rpc_result') {
      request.status = 'completed'
      request.result = event.result
    } else if (event.type === 'rpc_error') {
      request.status = incompleteStatus(event.error) || 'failed'
      request.error = event.error
    } else if (event.type === 'rpc_cancelled') {
      request.status = 'cancelled'
    }
  }
  return requests
}

export function createRunnerRpcWorker({ adapter, defaultOptions = {} } = {}) {
  if (!adapter) throw new Error('runner rpc worker requires adapter')
  return {
    async execute(method, args = {}) {
      if (method === 'runText') {
        return adapter.runText(String(args.prompt || ''), { ...defaultOptions, ...(args.options || {}) })
      }
      if (method === 'run') {
        return adapter.run({ ...args, options: { ...defaultOptions, ...(args.options || {}) } })
      }
      if (method === 'resume') {
        return adapter.resume({ ...args, options: { ...defaultOptions, ...(args.options || {}) } })
      }
      if (method === 'cancel') return adapter.cancel(args)
      if (method === 'status') return adapter.lifecycle(args.taskId) || adapter.progress(args.taskId)
      throw new Error(`unsupported runner rpc method: ${method}`)
    },
  }
}

export function createRunnerRpc({ root, eventStore = null, worker, maxPending = 32, timeoutMs = 40 * 60_000, log = () => {}, now = () => Date.now(), dispatchHold = null, egressHealth = null } = {}) {
  if (!worker || typeof worker.execute !== 'function') throw new Error('runner rpc requires worker.execute')
  const rpcRoot = root || process.env.H_RUNNER_RPC_ROOT || path.join(process.cwd(), 'workspace', '.runner-rpc')
  const states = new Map()
  const inflight = new Map()

  function fileOf(scope) {
    const hash = hashScope(scope)
    return hash ? path.join(rpcRoot, `${hash}.v1.jsonl`) : null
  }

  function stateFor(scope) {
    const hash = hashScope(scope)
    let state = states.get(hash)
    if (!state) {
      // scope 原串留在 state 上：过期回收要对「已加载但此刻没有调用方」的 scope 追加终态事件。
      state = { scope: String(scope || '').trim(), tail: Promise.resolve(), loaded: false, seq: 0, needsSeparator: false, requests: new Map() }
      states.set(hash, state)
    }
    return state
  }

  async function readLegacy(file) {
    let text = ''
    try {
      text = await fs.readFile(file, 'utf8')
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
    }
    const events = []
    let seq = 0
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const event = JSON.parse(line)
        if (event?.v !== RUNNER_RPC_VERSION || !RUNNER_RPC_EVENT_TYPES.has(event.type)) continue
        events.push(event)
        seq = Math.max(seq, Number(event.seq) || 0)
      } catch {
        // Ignore partial crash tails.
      }
    }
    return { events, seq, needsSeparator: Boolean(text && !text.endsWith('\n')) }
  }

  async function ensureLoaded(scope, state) {
    if (state.loaded) return
    const legacy = await readLegacy(fileOf(scope))
    let events = legacy.events
    if (eventStore) {
      if (eventStore.count('runner-rpc', scope) === 0 && events.length) {
        eventStore.importEvents('runner-rpc', scope, events)
      }
      events = eventStore.read('runner-rpc', scope)
    }
    state.seq = events.reduce((max, event) => Math.max(max, Number(event.seq) || 0), legacy.seq)
    state.needsSeparator = legacy.needsSeparator
    state.requests = reduceEvents(events)
    state.loaded = true
  }

  async function append(scope, event) {
    const file = fileOf(scope)
    if (!file || !RUNNER_RPC_EVENT_TYPES.has(event?.type)) throw new Error('invalid runner rpc event')
    const state = stateFor(scope)
    const run = state.tail.then(async () => {
      await ensureLoaded(scope, state)
      const base = {
        v: RUNNER_RPC_VERSION,
        eventId: event.eventId || crypto.randomUUID(),
        ts: event.ts || new Date(now()).toISOString(),
        ...event,
      }
      const record = eventStore
        ? eventStore.append('runner-rpc', scope, base)
        : { ...base, seq: state.seq + 1 }
      await fs.mkdir(rpcRoot, { recursive: true, mode: 0o700 })
      await fs.chmod(rpcRoot, 0o700).catch(() => {})
      const separator = state.needsSeparator ? '\n' : ''
      await fs.appendFile(file, `${separator}${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
      await fs.chmod(file, 0o600).catch(() => {})
      state.seq = Math.max(state.seq, Number(record.seq) || 0)
      state.needsSeparator = false
      const events = eventStore ? eventStore.read('runner-rpc', scope) : (await readLegacy(file)).events
      state.requests = reduceEvents(events)
      return record
    })
    state.tail = run.then(() => undefined, () => undefined)
    return run
  }

  async function requests(scope) {
    const state = stateFor(scope)
    await state.tail
    await ensureLoaded(scope, state)
    return state.requests
  }

  function pendingCount() {
    let count = 0
    for (const state of states.values()) {
      for (const request of state.requests.values()) {
        if (['requested', 'running'].includes(request.status)) count += 1
      }
    }
    return count
  }

  async function execute(scope, request, volatileArgs = null, requestTimeoutMs = null) {
    const key = `${hashScope(scope)}:${request.requestId}`
    if (inflight.has(key)) return inflight.get(key)
    const effectiveTimeoutMs = Math.max(1, Number(requestTimeoutMs || request.timeoutMs || timeoutMs) || timeoutMs)
    const run = (async () => {
      let timer
      let acked = false
      const acknowledge = async () => {
        if (acked) return
        acked = true
        await append(scope, { type: 'rpc_acked', requestId: request.requestId })
      }
      try {
        // 2026-09-06 Phase 0 第 4b 项：worker 重启期间的派发保持。只拦「起任务」的方法，
        // cancel/status 照常过。等待发生在 ack 之前 → 该请求在 worker 侧还不存在，
        // ops/worker-busy.py 不会把它算成 worker 在途，重启闸门不会被自己排队的任务卡死。
        // 2026-09-11 出口事故：线路不通时任务照常派发，每轮空等 8 min、重试 4 轮，
        // 用户要等 32 min 才收到报错，而这 32 min 一个 token 都没产生。
        // 这里在派发前拦住——探针连续失败才算数（fail-open 设计见 lib/egress-health.mjs）。
        if (egressHealth && HOLD_METHODS.has(request.method) && egressHealth.isDown()) {
          const error = new Error('出口链路探测连续失败（H_EGRESS_DOWN），本次任务未派发')
          error.code = 'EGRESS_DOWN'
          error.retryable = true
          throw error
        }
        if (dispatchHold && HOLD_METHODS.has(request.method)) {
          await dispatchHold.waitForRelease(`${request.method}:${request.requestId}`)
        }
        const task = Promise.resolve(
          worker.execute(request.method, volatileArgs || request.args || {}, {
            onAck: () => void acknowledge().catch((error) => log('runner rpc ack persist fail', safeError(error).message)),
            timeoutMs: effectiveTimeoutMs,
          }),
        )
        const localAck = worker.supportsAck !== true ? acknowledge() : null
        const result = await Promise.race([
          Promise.all([task, localAck]).then(([value]) => value),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              const error = new Error(`runner rpc timeout after ${effectiveTimeoutMs}ms`)
              error.code = worker.supportsAck === true && acked
                ? 'RUNNER_RPC_TIMEOUT_AFTER_ACK'
                : 'RUNNER_RPC_TIMEOUT'
              error.retryable = true
              error.uncertainOutcome = Boolean(worker.supportsAck === true && acked)
              reject(error)
            }, effectiveTimeoutMs)
          }),
        ])
        await acknowledge()
        await append(scope, { type: 'rpc_result', requestId: request.requestId, result: sanitize(result) })
        return result
      } catch (err) {
        if (acked && err?.uncertainOutcome && !incompleteStatus(err)) throw err
        await append(scope, { type: 'rpc_error', requestId: request.requestId, error: safeError(err) })
        throw err
      } finally {
        clearTimeout(timer)
      }
    })()
    inflight.set(key, run)
    try {
      return await run
    } finally {
      inflight.delete(key)
    }
  }

  async function call(scope, { requestId = crypto.randomUUID(), taskId = '', method = 'runText', args = {}, timeoutMs: requestTimeoutMs = null } = {}, { volatileArgs = null } = {}) {
    if (!RPC_METHODS.has(method)) throw new Error(`unsupported runner rpc method: ${method}`)
    const id = String(requestId).slice(0, 128)
    const existing = (await requests(scope)).get(id)
    if (!existing) {
      if (pendingCount() >= Math.max(1, Number(maxPending) || 1)) {
        const error = new Error('runner rpc backpressure: queue full')
        error.code = 'RUNNER_RPC_BACKPRESSURE'
        error.retryable = true
        throw error
      }
      await append(scope, {
        type: 'rpc_requested',
        requestId: id,
        record: {
          requestId: id,
          taskId: String(taskId || '').slice(0, 128),
          method,
          args: sanitize(args),
          timeoutMs: Math.max(1, Number(requestTimeoutMs || timeoutMs) || timeoutMs),
        },
      })
    }
    const current = existing || (await requests(scope)).get(id)
    if (current.status === 'completed') return current.result
    if (current.status === 'failed' || incompleteStatus(current.error)) {
      throw Object.assign(new Error(current.error?.message || 'runner rpc failed'), current.error)
    }
    if (current.status === 'cancelled') throw new Error('runner rpc request cancelled')
    if (current.status === 'running' && !inflight.has(`${hashScope(scope)}:${id}`)) {
      const error = new Error('runner rpc orphaned after worker acknowledgement')
      error.code = 'RUNNER_RPC_ORPHANED'
      error.retryable = true
      throw error
    }
    return execute(scope, current, volatileArgs, requestTimeoutMs)
  }

  async function incompleteByTask(scope) {
    const outcomes = new Map()
    for (const request of (await requests(scope)).values()) {
      if (incompleteStatus(request.error)) outcomes.set(request.taskId, request.error)
    }
    return outcomes
  }

  async function recover(scope) {
    const recovered = []
    for (const request of (await requests(scope)).values()) {
      if (request.status !== 'requested') continue
      try {
        recovered.push({ requestId: request.requestId, ok: true, result: await execute(scope, request) })
      } catch (error) {
        recovered.push({ requestId: request.requestId, ok: false, error })
      }
    }
    return recovered
  }

  async function cancel(scope, requestId) {
    const current = (await requests(scope)).get(requestId)
    if (!current || !['requested', 'running'].includes(current.status)) return current || null
    try {
      await worker.execute('cancel', { taskId: current.taskId })
    } finally {
      await append(scope, { type: 'rpc_cancelled', requestId })
    }
    return (await requests(scope)).get(requestId)
  }

  function snapshot() {
    let requested = 0
    let running = 0
    let orphaned = 0
    for (const state of states.values()) {
      for (const request of state.requests.values()) {
        if (request.status === 'requested') requested += 1
        else if (request.status === 'running') {
          running += 1
          const hasLive = [...inflight.keys()].some((key) => key.endsWith(`:${request.requestId}`))
          if (!hasLive) orphaned += 1
        }
      }
    }
    return { requested, running, orphaned, inflight: inflight.size, maxPending }
  }

  async function inspect(scope) {
    await requests(scope)
    return snapshot()
  }

  async function orphans(scope) {
    const state = await requests(scope)
    const output = []
    for (const request of state.values()) {
      if (request.status !== 'running') continue
      const key = `${hashScope(scope)}:${request.requestId}`
      if (inflight.has(key)) continue
      output.push({
        requestId: request.requestId,
        taskId: request.taskId || '',
        method: request.method,
        taskSummary: taskSummary(request.args),
        requestedAt: request.requestedAt || null,
        ackedAt: request.ackedAt || null,
        replayRecord: replayRecord(request),
      })
    }
    return output
  }

  async function resolve(scope, requestId, outcome = 'completed') {
    const current = (await requests(scope)).get(requestId)
    if (!current || current.status !== 'running') return current || null
    if (outcome === 'cancelled') await append(scope, { type: 'rpc_cancelled', requestId })
    else if (incompleteStatus(outcome)) await append(scope, { type: 'rpc_error', requestId, error: safeError(outcome) })
    else await append(scope, { type: 'rpc_result', requestId, result: { operatorResolved: true, outcome } })
    return (await requests(scope)).get(requestId)
  }

  function orphanAge(request, nowMs) {
    const since = Date.parse(request.ackedAt || request.requestedAt || '') || nowMs
    return Math.max(0, nowMs - since)
  }

  /**
   * 已加载 scope 里的孤儿明细（running 且本进程没有活句柄）。给 healthz / 巡检看年龄，
   * 不再只给一个裸计数——2026-09-11 两条 6 天/2 天的旧孤儿让每日巡检连续标 critical。
   * 同步、只读；requestId/taskId 截 32 位，不带 prompt。
   */
  function listOrphans({ now: nowMs = now(), limit = 20 } = {}) {
    const items = []
    for (const state of states.values()) {
      for (const request of state.requests.values()) {
        if (request.status !== 'running') continue
        if (inflight.has(`${hashScope(state.scope)}:${request.requestId}`)) continue
        items.push({
          requestId: String(request.requestId || '').slice(0, 32),
          taskId: String(request.taskId || '').slice(0, 32),
          method: request.method || null,
          requestedAt: request.requestedAt || null,
          ackedAt: request.ackedAt || null,
          ageMs: orphanAge(request, nowMs),
        })
      }
    }
    items.sort((a, b) => b.ageMs - a.ageMs)
    return { total: items.length, items: items.slice(0, Math.max(0, limit)) }
  }

  /**
   * 过期回收：ACK 后超时的请求按「结果不确定」故意不写 rpc_error（等 worker 的终态），
   * 但 worker 终态永远没来时它会永久卡在 running。worker 侧任务上限 ~3 h，超过 olderThanMs
   * （默认 24 h）仍无终态的，补一条 rpc_error(RUNNER_RPC_EXPIRED) 收口。只碰已加载 scope。
   */
  async function expireOrphans({ olderThanMs = 24 * 60 * 60_000, now: nowMs = now(), limit = 50 } = {}) {
    const threshold = Math.max(0, Number(olderThanMs) || 0)
    const expired = []
    for (const state of [...states.values()]) {
      if (!state.scope) continue
      for (const request of [...state.requests.values()]) {
        if (expired.length >= limit) return expired
        if (request.status !== 'running') continue
        if (inflight.has(`${hashScope(state.scope)}:${request.requestId}`)) continue
        const ageMs = orphanAge(request, nowMs)
        if (ageMs <= threshold) continue
        const hours = Math.round(ageMs / 3_600_000)
        await append(state.scope, {
          type: 'rpc_error',
          requestId: request.requestId,
          error: {
            message: `runner rpc orphan expired after ${hours}h without worker terminal`,
            code: 'RUNNER_RPC_EXPIRED',
            retryable: false,
          },
        })
        log('runner rpc orphan expired', `requestId=${String(request.requestId).slice(0, 32)}`, `taskId=${String(request.taskId || '').slice(0, 32)}`, `method=${request.method}`, `ageH=${hours}`)
        expired.push({
          requestId: String(request.requestId || '').slice(0, 32),
          taskId: String(request.taskId || '').slice(0, 32),
          method: request.method || null,
          ageMs,
        })
      }
    }
    return expired
  }

  return { fileOf, call, recover, cancel, inspect, orphans, resolve, snapshot, listOrphans, expireOrphans, incompleteByTask }
}
