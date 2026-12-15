import { larkPermissionFields } from './tenant-lark-permission.mjs'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import { incompleteFields, incompleteStatus } from './incomplete-outcome.mjs'
import path from 'node:path'
import { EventEmitter } from 'node:events'

export const RUNNER_WORKER_PROTOCOL_VERSION = 1
const MAX_FRAME_BYTES = 32 * 1024 * 1024

function safeError(err, fallback = 'runner worker failed') {
  return {
    message: String(err?.message || err || fallback).slice(0, 1200)
      .replace(/(?:https?|file):\/\/\S+/gi, '[redacted-url]')
      .replace(/(?:bearer|token|secret|authorization|cookie)\s*[:=]\s*\S+/gi, '$1=[redacted]'),
    code: err?.code ? String(err.code).slice(0, 80) : null,
    retryable: Boolean(err?.retryable || err?.isTimeout),
    uncertainOutcome: Boolean(err?.uncertainOutcome),
    partialOutput: String(err?.partialOutput || '').slice(0, 12000),
    isTimeout: Boolean(err?.isTimeout),
    ...incompleteFields(err),
    ...larkPermissionFields(err),
    exitCode: Number.isFinite(Number(err?.exitCode)) ? Number(err.exitCode) : null,
  }
}

function reviveError(value, fallback = 'runner worker failed') {
  const error = new Error(String(value?.message || fallback))
  Object.assign(error, value || {})
  return error
}

function cloneWireValue(value, depth = 0) {
  if (depth > 8 || typeof value === 'function' || typeof value === 'symbol') return undefined
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value.map((item) => cloneWireValue(item, depth + 1)).filter((item) => item !== undefined)
  }
  if (typeof value !== 'object') return undefined
  const output = {}
  for (const [key, item] of Object.entries(value)) {
    if (/^(?:sessionRuntime|mapStore|onProgress|onChildSpawn|onUserActionRequired|isStopped)$/i.test(key)) continue
    const cloned = cloneWireValue(item, depth + 1)
    if (cloned !== undefined) output[key] = cloned
  }
  return output
}

function writeFrame(socket, frame) {
  if (!socket || socket.destroyed) return false
  return socket.write(`${JSON.stringify(frame)}\n`)
}

function bindJsonLines(socket, onFrame, onProtocolError) {
  let buffer = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk) => {
    buffer += chunk
    if (Buffer.byteLength(buffer) > MAX_FRAME_BYTES) {
      onProtocolError(new Error('runner worker frame exceeds limit'))
      socket.destroy()
      return
    }
    for (;;) {
      const newline = buffer.indexOf('\n')
      if (newline < 0) break
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (!line.trim()) continue
      try {
        onFrame(JSON.parse(line))
      } catch (err) {
        onProtocolError(err)
      }
    }
  })
}

function createChildProxy(client, childId) {
  const child = new EventEmitter()
  child.on('error', () => {})
  child.hRemoteChildId = childId
  child.hStopRequested = false
  child.hDetachedFromSession = false
  child.kill = (signal = 'SIGTERM') => {
    child.hStopRequested = true
    client.notify({ type: 'child_kill', childId, signal: String(signal || 'SIGTERM') })
    return true
  }
  return child
}

export function createRunnerWorkerClient({
  socketPath,
  log = () => {},
  connectTimeoutMs = 3_000,
  heartbeatTimeoutMs = 6_000,
  requestTimeoutMs = 45 * 60_000,
  reconnectMs = 1_000,
  now = () => Date.now(),
} = {}) {
  if (!socketPath) throw new Error('runner worker client requires socketPath')
  let socket = null
  let connecting = null
  let reconnectTimer = null
  let lastHeartbeatAt = 0
  let ready = false
  let workerPid = null
  let workerStartedAt = null
  let serverSnapshot = { apps: 0, active: 0, children: 0, leases: 0, oldestLeaseMs: 0 }
  const pending = new Map()
  const children = new Map()
  const appConfigs = new Map()
  const taskStates = new Map()

  function isSocketConnected() {
    return Boolean(socket && !socket.destroyed && now() - lastHeartbeatAt <= heartbeatTimeoutMs)
  }

  function isConnected() {
    return ready && isSocketConnected()
  }

  function scheduleReconnect() {
    if (reconnectTimer || appConfigs.size === 0) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      void connect().catch(() => {})
    }, reconnectMs)
    reconnectTimer.unref?.()
  }

  function failPending(reason = 'runner worker connection lost') {
    for (const [id, record] of pending) {
      clearTimeout(record.timer)
      const error = new Error(reason)
      error.code = record.acked ? 'RUNNER_WORKER_LOST_AFTER_ACK' : 'RUNNER_WORKER_UNAVAILABLE'
      error.retryable = true
      error.uncertainOutcome = Boolean(record.acked)
      record.reject(error)
      pending.delete(id)
      const state = taskStates.get(record.taskId)
      if (state) {
        state.status = record.acked ? 'orphaned' : 'failed'
        state.endedAt = now()
      }
    }
    for (const [childId, child] of children) {
      children.delete(childId)
      child.emit('close', null, 'RUNNER_WORKER_LOST')
    }
  }

  function handleFrame(frame) {
    if (frame?.v !== RUNNER_WORKER_PROTOCOL_VERSION) return
    if (frame.type === 'hello' || frame.type === 'heartbeat') {
      lastHeartbeatAt = now()
      workerPid = frame.pid || workerPid
      workerStartedAt = frame.startedAt || workerStartedAt
      serverSnapshot = { ...serverSnapshot, ...(frame.snapshot || {}) }
      return
    }
    const record = frame?.id ? pending.get(frame.id) : null
    if (frame.type === 'ack' && record) {
      record.acked = true
      record.onAck?.()
      return
    }
    if (frame.type === 'event' && record) {
      if (frame.event === 'progress') {
        try {
          record.callbacks.onProgress?.(String(frame.text || ''))
        } catch {
          // progress is observational
        }
        return
      }
      if (frame.event === 'user_action_required') {
        Promise.resolve().then(() => record.callbacks.onUserActionRequired?.(frame.request || {}))
          .then((result) => notify({ type: 'callback_result', callbackId: frame.callbackId, ok: true, result: cloneWireValue(result) }))
          .catch((error) => notify({ type: 'callback_result', callbackId: frame.callbackId, ok: false, error: safeError(error) }))
        return
      }
      if (frame.event === 'child_spawn') {
        const child = createChildProxy(api, frame.childId)
        children.set(frame.childId, child)
        try {
          record.callbacks.onChildSpawn?.(child)
        } catch {
          child.kill('SIGTERM')
        }
        return
      }
      if (frame.event === 'child_close' || frame.event === 'child_error') {
        const child = children.get(frame.childId)
        if (!child) return
        children.delete(frame.childId)
        if (frame.event === 'child_error') child.emit('error', reviveError(frame.error, 'remote child failed'))
        else child.emit('close', frame.code ?? null, frame.signal || null)
      }
      return
    }
    if (!record || !['result', 'error'].includes(frame.type)) return
    pending.delete(frame.id)
    clearTimeout(record.timer)
    const state = taskStates.get(record.taskId)
    if (state) {
      state.status = frame.type === 'result' ? 'completed' : incompleteStatus(frame.error) || 'failed'
      state.endedAt = now()
    }
    if (frame.type === 'result') record.resolve(frame.result)
    else record.reject(reviveError(frame.error))
  }

  async function registerAll() {
    for (const [appKey, config] of appConfigs) {
      await request('register', { appKey, config }, {
        timeoutMs: connectTimeoutMs,
        trackTask: false,
        skipConnect: true,
      })
    }
  }

  async function connect() {
    if (isConnected()) return true
    if (connecting) return connecting
    if (socket && !socket.destroyed) socket.destroy()
    ready = false
    connecting = new Promise((resolve, reject) => {
      const next = net.createConnection(socketPath)
      const timer = setTimeout(() => next.destroy(new Error('runner worker connect timeout')), connectTimeoutMs)
      const finishError = (error) => {
        clearTimeout(timer)
        if (socket === next) socket = null
        reject(error)
      }
      next.once('error', finishError)
      next.once('connect', () => {
        clearTimeout(timer)
        next.off('error', finishError)
        socket = next
        lastHeartbeatAt = now()
        bindJsonLines(next, handleFrame, (error) => log('runner worker protocol error', safeError(error).message))
        next.on('error', (error) => log('runner worker socket error', safeError(error).message))
      next.on('close', () => {
          if (socket !== next) return
          socket = null
          lastHeartbeatAt = 0
          ready = false
          failPending()
          scheduleReconnect()
        })
        resolve(true)
      })
    }).then(async () => {
      await registerAll()
      ready = true
      return true
    }).finally(() => {
      connecting = null
    })
    try {
      return await connecting
    } catch (error) {
      scheduleReconnect()
      throw error
    }
  }

  function notify(frame) {
    return writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, ...frame })
  }

  async function request(method, payload = {}, {
    callbacks = {},
    onAck = null,
    timeoutMs = requestTimeoutMs,
    trackTask = true,
    skipConnect = false,
  } = {}) {
    if (!skipConnect) await connect()
    const id = crypto.randomUUID()
    const taskId = String(payload?.args?.options?.runnerTaskId || payload?.args?.taskId || payload?.taskId || id).slice(0, 128)
    if (trackTask) {
      taskStates.set(taskId, {
        taskId,
        appKey: payload.appKey || '',
        sessionKey: payload?.args?.options?.sessionKey || '',
        status: 'running',
        startedAt: now(),
        endedAt: null,
      })
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const record = pending.get(id)
        pending.delete(id)
        const error = new Error(`runner worker request timeout after ${timeoutMs}ms`)
        error.code = record?.acked ? 'RUNNER_WORKER_TIMEOUT_AFTER_ACK' : 'RUNNER_WORKER_TIMEOUT'
        error.retryable = true
        error.uncertainOutcome = Boolean(record?.acked)
        const state = trackTask && taskStates.get(taskId)
        if (state) {
          state.status = record?.acked ? 'orphaned' : 'failed'
          state.endedAt = now()
        }
        if (record?.acked) notify({ type: 'cancel_call', id })
        reject(error)
      }, timeoutMs)
      pending.set(id, { id, taskId: trackTask ? taskId : null, callbacks, onAck, acked: false, timer, resolve, reject })
      if (!notify({ type: 'request', id, method, payload: cloneWireValue(payload) })) {
        clearTimeout(timer)
        pending.delete(id)
        const error = new Error('runner worker unavailable')
        error.code = 'RUNNER_WORKER_UNAVAILABLE'
        error.retryable = true
        reject(error)
      }
    })
  }

  async function registerApp(appKey, config) {
    const alreadyConnected = isConnected()
    appConfigs.set(appKey, cloneWireValue(config))
    try {
      if (!alreadyConnected) {
        await connect()
        return true
      }
      await request('register', { appKey, config }, {
        timeoutMs: connectTimeoutMs,
        trackTask: false,
        skipConnect: true,
      })
      return true
    } catch (error) {
      ready = false
      if (socket && !socket.destroyed) socket.destroy()
      log('runner worker register deferred', safeError(error).message)
      scheduleReconnect()
      return false
    }
  }

  async function unregisterApp(appKey) {
    appConfigs.delete(appKey)
    try {
      if (isConnected()) {
        await request('unregister', { appKey }, {
          timeoutMs: connectTimeoutMs,
          trackTask: false,
          skipConnect: true,
        })
      }
    } catch {
      // best effort during hot reload/shutdown
    }
  }

  function forApp(appKey) {
    return {
      supportsAck: true,
      execute(method, args = {}, { onAck = null, timeoutMs = requestTimeoutMs } = {}) {
        const options = args?.options || {}
        const callbacks = {
          onProgress: options.onProgress,
          onChildSpawn: options.onChildSpawn,
          onUserActionRequired: options.onUserActionRequired,
        }
        return request('execute', { appKey, method, args }, { callbacks, onAck, timeoutMs, trackTask: ['run', 'runText', 'resume'].includes(method) })
      },
      active(sessionKey = '') {
        return [...taskStates.values()]
          .filter((state) => ['running', 'cancelling'].includes(state.status))
          .filter((state) => state.appKey === appKey && (!sessionKey || state.sessionKey === sessionKey))
          .sort((a, b) => b.startedAt - a.startedAt)[0] || null
      },
      snapshot() {
        const counts = { running: 0, completed: 0, failed: 0, orphaned: 0, partial: 0, awaiting_confirmation: 0 }
        for (const state of taskStates.values()) {
          if (state.appKey === appKey && Object.hasOwn(counts, state.status)) counts[state.status] += 1
        }
        return { appKey, counts }
      },
    }
  }

  function snapshot() {
    return {
      protocolVersion: RUNNER_WORKER_PROTOCOL_VERSION,
      connected: isConnected(),
      workerPid,
      workerStartedAt,
      lastHeartbeatAt: lastHeartbeatAt || null,
      registeredApps: appConfigs.size,
      pending: pending.size,
      remoteChildren: children.size,
      ...serverSnapshot,
    }
  }

  async function close() {
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = null
    appConfigs.clear()
    ready = false
    if (socket && !socket.destroyed) socket.end()
    socket = null
    failPending('runner worker client closed')
  }

  // 2026-09-11：孤儿恢复页要回答「这条任务还活着吗」。taskStates 是 worker 侧派发的
  // 权威登记（execute 时写入 running，终态时改写），所以它是唯一能分清
  // 「卡住的孤儿」和「正在跑的任务」的信号——只看 orphan 列表会把活任务也列进去，
  // 点重跑就是同一件事跑两遍（川哥 2026-09-11 实撞）。
  function liveTaskIds() {
    const live = new Set()
    for (const state of taskStates.values()) {
      if (['running', 'cancelling'].includes(state.status)) live.add(String(state.taskId))
    }
    return live
  }

  const api = { connect, close, registerApp, unregisterApp, forApp, snapshot, notify, liveTaskIds }
  return api
}

export async function createRunnerWorkerServer({
  socketPath,
  createAppExecutor,
  log = () => {},
  heartbeatMs = 1_000,
  callbackTimeoutMs = 30_000,
  now = () => Date.now(),
} = {}) {
  if (!socketPath) throw new Error('runner worker server requires socketPath')
  if (typeof createAppExecutor !== 'function') throw new Error('runner worker server requires createAppExecutor')
  await fs.mkdir(path.dirname(socketPath), { recursive: true, mode: 0o700 })
  await fs.chmod(path.dirname(socketPath), 0o700)
  await fs.rm(socketPath, { force: true })
  const startedAt = new Date(now()).toISOString()
  const apps = new Map()
  const activeCalls = new Map()
  const children = new Map()
  const callbackWaiters = new Map()
  const sockets = new Set()

  function snapshot() {
    let oldestLeaseMs = 0
    for (const call of activeCalls.values()) oldestLeaseMs = Math.max(oldestLeaseMs, now() - call.acceptedAt)
    return {
      apps: apps.size,
      active: activeCalls.size,
      children: children.size,
      leases: activeCalls.size,
      oldestLeaseMs,
    }
  }

  async function register(appKey, config) {
    const previous = apps.get(appKey)
    if (previous?.dispose) await previous.dispose().catch(() => {})
    const executor = await createAppExecutor(config)
    if (!executor || typeof executor.execute !== 'function') throw new Error('runner worker app executor invalid')
    apps.set(appKey, executor)
    return { ok: true }
  }

  function sendEvent(socket, id, event) {
    writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, type: 'event', id, ...event })
  }

  function requestCallback(socket, id, request) {
    const callbackId = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        callbackWaiters.delete(callbackId)
        const error = new Error('runner worker callback timeout')
        error.code = 'RUNNER_WORKER_CALLBACK_TIMEOUT'
        reject(error)
      }, callbackTimeoutMs)
      callbackWaiters.set(callbackId, { resolve, reject, timer })
      sendEvent(socket, id, { event: 'user_action_required', callbackId, request: cloneWireValue(request) })
    })
  }

  function registerChild(socket, id, call, child) {
    const childId = crypto.randomUUID()
    children.set(childId, { child, callId: id, taskId: call.taskId })
    call.children.add(childId)
    sendEvent(socket, id, { event: 'child_spawn', childId })
    const onError = (error) => {
      sendEvent(socket, id, { event: 'child_error', childId, error: safeError(error, 'runner child failed') })
    }
    const onClose = (code, signal) => {
      children.delete(childId)
      call.children.delete(childId)
      sendEvent(socket, id, { event: 'child_close', childId, code, signal })
    }
    child.once('error', onError)
    child.once('close', onClose)
  }

  function cancelChild(childId, signal = 'SIGTERM') {
    const record = children.get(childId)
    if (!record) return false
    record.child.hStopRequested = true
    try {
      return record.child.kill(signal)
    } catch {
      return false
    }
  }

  async function cancelTask(taskId) {
    let killed = 0
    for (const [childId, record] of children) {
      if (record.taskId !== taskId) continue
      if (cancelChild(childId)) killed += 1
    }
    return { ok: killed > 0, killed, taskId: taskId || null }
  }

  async function handleRequest(socket, frame) {
    const id = frame.id
    const method = frame.method
    const payload = frame.payload || {}
    if (method === 'register') {
      try {
        await register(String(payload.appKey || ''), payload.config || {})
        writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, type: 'result', id, result: { ok: true } })
      } catch (error) {
        writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, type: 'error', id, error: safeError(error) })
      }
      return
    }
    if (method === 'unregister') {
      const appKey = String(payload.appKey || '')
      const executor = apps.get(appKey)
      apps.delete(appKey)
      await executor?.dispose?.().catch(() => {})
      writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, type: 'result', id, result: { ok: true } })
      return
    }
    if (method !== 'execute') {
      writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, type: 'error', id, error: safeError(new Error('unsupported runner worker method')) })
      return
    }
    const appKey = String(payload.appKey || '')
    const executor = apps.get(appKey)
    if (!executor) {
      writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, type: 'error', id, error: safeError(new Error('runner worker app not registered')) })
      return
    }
    const rpcMethod = String(payload.method || '')
    const args = payload.args || {}
    const taskId = String(args?.options?.runnerTaskId || args?.taskId || id).slice(0, 128)
    if (rpcMethod === 'cancel') {
      const result = await cancelTask(String(args.taskId || taskId))
      writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, type: 'ack', id })
      writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, type: 'result', id, result })
      return
    }
    const call = { id, appKey, taskId, acceptedAt: now(), children: new Set(), socket }
    activeCalls.set(id, call)
    writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, type: 'ack', id })
    const options = { ...(args.options || {}) }
    options.onProgress = (text) => sendEvent(socket, id, { event: 'progress', text: String(text || '') })
    options.onChildSpawn = (child) => registerChild(socket, id, call, child)
    options.onUserActionRequired = (request) => requestCallback(socket, id, request)
    options.isStopped = () => [...call.children].some((childId) => children.get(childId)?.child?.hStopRequested)
    try {
      const result = await executor.execute(rpcMethod, { ...args, options })
      writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, type: 'result', id, result: cloneWireValue(result) })
    } catch (error) {
      writeFrame(socket, { v: RUNNER_WORKER_PROTOCOL_VERSION, type: 'error', id, error: safeError(error) })
    } finally {
      activeCalls.delete(id)
    }
  }

  const server = net.createServer((socket) => {
    sockets.add(socket)
    writeFrame(socket, {
      v: RUNNER_WORKER_PROTOCOL_VERSION,
      type: 'hello',
      pid: process.pid,
      startedAt,
      snapshot: snapshot(),
    })
    bindJsonLines(socket, (frame) => {
      if (frame?.v !== RUNNER_WORKER_PROTOCOL_VERSION) return
      if (frame.type === 'request') void handleRequest(socket, frame)
      else if (frame.type === 'child_kill') cancelChild(String(frame.childId || ''), String(frame.signal || 'SIGTERM'))
      else if (frame.type === 'cancel_call') {
        const call = activeCalls.get(String(frame.id || ''))
        if (call) for (const childId of call.children) cancelChild(childId, 'SIGTERM')
      }
      else if (frame.type === 'callback_result') {
        const waiter = callbackWaiters.get(frame.callbackId)
        if (!waiter) return
        callbackWaiters.delete(frame.callbackId)
        clearTimeout(waiter.timer)
        if (frame.ok) waiter.resolve(frame.result)
        else waiter.reject(reviveError(frame.error, 'runner worker callback failed'))
      }
    }, (error) => log('runner worker protocol error', safeError(error).message))
    socket.on('close', () => {
      sockets.delete(socket)
      for (const [callId, call] of activeCalls) {
        if (call.socket !== socket) continue
        for (const childId of call.children) cancelChild(childId, 'SIGTERM')
        activeCalls.delete(callId)
      }
    })
    socket.on('error', (error) => log('runner worker client socket error', safeError(error).message))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      server.off('error', reject)
      resolve()
    })
  })
  await fs.chmod(socketPath, 0o600)
  const heartbeat = setInterval(() => {
    const frame = {
      v: RUNNER_WORKER_PROTOCOL_VERSION,
      type: 'heartbeat',
      pid: process.pid,
      startedAt,
      snapshot: snapshot(),
    }
    for (const socket of sockets) writeFrame(socket, frame)
  }, heartbeatMs)
  heartbeat.unref?.()

  async function close({ killChildren = true } = {}) {
    clearInterval(heartbeat)
    for (const waiter of callbackWaiters.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error('runner worker shutting down'))
    }
    callbackWaiters.clear()
    if (killChildren) {
      for (const childId of [...children.keys()]) cancelChild(childId, 'SIGTERM')
    }
    for (const socket of sockets) socket.destroy()
    await new Promise((resolve) => server.close(() => resolve()))
    await fs.rm(socketPath, { force: true })
  }

  return { socketPath, close, snapshot }
}
