/**
 * H-P0 · TaskSessionLog v1.
 *
 * 每个 BYOS 用户一条私有 append-only 事件流。第一阶段只做旁路记账，
 * 不替代 trace/background/sessionRuntime；任何落盘失败都不得阻断原任务。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

export const TASK_SESSION_LOG_VERSION = 1
export const TASK_TERMINAL_EVENT_TYPES = new Set([
  'task_completed',
  'task_failed',
  'task_cancelled',
  'task_partial',
  'task_awaiting_confirmation',
])

export const TASK_SESSION_EVENT_TYPES = new Set([
  'task_accepted',
  'task_auth_pending',
  'background_yielded',
  'delivery_started',
  'delivery_acked',
  ...TASK_TERMINAL_EVENT_TYPES,
])

const MAX_PAYLOAD_STRING = 1024
const EVENT_PAYLOAD_FIELDS = Object.freeze({
  task_auth_pending: ['retryable'],
  task_accepted: ['taskMode', 'taskModeReason', 'promptChars', 'hasMedia', 'mergedCount', 'source', 'intent', 'parentTaskId'],
  background_yielded: ['handle', 'elapsedMs'],
  delivery_started: ['deliveryId', 'channel', 'kind', 'background'],
  delivery_acked: ['deliveryId', 'messageId', 'inline'],
  task_completed: ['durationMs', 'replyChars', 'background', 'authRetry'],
  task_partial: ['durationMs', 'partialChars', 'incompleteReason', 'background', 'authRetry', 'retryable'],
  task_awaiting_confirmation: ['durationMs', 'partialChars', 'incompleteReason', 'background', 'authRetry', 'retryable'],
  task_failed: ['durationMs', 'partialChars', 'background', 'authRetry', 'retryable'],
  task_cancelled: ['durationMs', 'partialChars', 'background', 'authRetry', 'retryable'],
})

function safeUid(uid) {
  return String(uid || '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64)
}

function cleanValue(value, depth = 0) {
  if (depth > 5 || value == null) return value == null ? null : undefined
  if (typeof value === 'string') {
    if (/^(?:https?|file):\/\//i.test(value.trim())) return '[redacted-url]'
    return value.slice(0, MAX_PAYLOAD_STRING)
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => cleanValue(item, depth + 1)).filter((item) => item !== undefined)
  }
  if (typeof value !== 'object') return undefined
  const out = {}
  for (const [key, item] of Object.entries(value)) {
    const cleaned = cleanValue(item, depth + 1)
    if (cleaned !== undefined) out[key] = cleaned
  }
  return out
}

function cleanPayload(type, payload) {
  const fields = EVENT_PAYLOAD_FIELDS[type] || []
  const out = {}
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(payload, field)) continue
    const cleaned = cleanValue(payload[field])
    if (cleaned !== undefined) out[field] = cleaned
  }
  return out
}

async function inspectTail(file) {
  let text
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (err) {
    if (err?.code === 'ENOENT') return { seq: 0, needsSeparator: false }
    throw err
  }
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].trim()) continue
    try {
      const event = JSON.parse(lines[i])
      const seq = Number(event?.seq)
      if (Number.isSafeInteger(seq) && seq >= 0) {
        return { seq, needsSeparator: text.length > 0 && !text.endsWith('\n') }
      }
    } catch {
      // 被 kill 留下的坏尾行忽略，继续找上一条完整事件。
    }
  }
  return { seq: 0, needsSeparator: text.length > 0 && !text.endsWith('\n') }
}

async function readFileEvents(file) {
  let text = ''
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
  }
  const events = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const event = JSON.parse(line)
      if (event?.v === TASK_SESSION_LOG_VERSION && TASK_SESSION_EVENT_TYPES.has(event.type)) events.push(event)
    } catch {
      // 容忍崩溃留下的坏尾行。
    }
  }
  return events
}

export function supersedesAuthorizationFailure(task, event) {
  return task?.status === 'failed' && task.retryable && event?.payload?.authRetry === true
    && ['task_partial', 'task_awaiting_confirmation'].includes(event.type)
}

export function reduceTaskSessionEvents(events) {
  const tasks = new Map()
  for (const event of events) {
    if (!event?.taskId || !TASK_SESSION_EVENT_TYPES.has(event.type)) continue
    let task = tasks.get(event.taskId)
    if (!task) {
      task = {
        taskId: event.taskId,
        runId: event.runId || null,
        engine: event.engine || null,
        status: 'unknown',
        backgroundHandle: null,
        deliveries: new Map(),
        acceptedPayload: null,
        terminalPayload: null,
        retryable: false,
        lastSeq: 0,
        lastTs: null,
      }
      tasks.set(event.taskId, task)
    }
    task.lastSeq = Number(event.seq) || task.lastSeq
    task.lastTs = event.ts || task.lastTs
    if (event.type === 'task_accepted') {
      if (!task.terminalPayload) task.status = 'accepted'
      task.acceptedPayload = event.payload || {}
    }
    else if (event.type === 'task_auth_pending' && !task.terminalPayload) {
      task.status = 'awaiting_authorization'
    }
    else if (event.type === 'background_yielded') {
      if (!task.terminalPayload) task.status = 'background'
      task.backgroundHandle = event.payload?.handle || null
    } else if (TASK_TERMINAL_EVENT_TYPES.has(event.type) && (!task.terminalPayload || supersedesAuthorizationFailure(task, event))) {
      task.status = event.type.slice(5)
      task.retryable = task.status === 'failed' && Boolean(event.payload?.retryable)
      task.terminalPayload = event.payload || {}
    }
    else if (event.type === 'delivery_started') {
      const deliveryId = event.payload?.deliveryId
      if (deliveryId && !task.deliveries.has(deliveryId)) task.deliveries.set(deliveryId, { status: 'started', messageId: null })
    } else if (event.type === 'delivery_acked') {
      const deliveryId = event.payload?.deliveryId
      if (deliveryId) {
        const delivery = task.deliveries.get(deliveryId) || {}
        task.deliveries.set(deliveryId, {
          ...delivery,
          status: 'acked',
          messageId: event.payload?.messageId || null,
        })
      }
    }
  }
  return tasks
}

export function createTaskSessionLog({ usersRoot, eventStore = null, log = () => {} } = {}) {
  const root = usersRoot || process.env.H_USERS_ROOT || '/srv/h-platform/users'
  const states = new Map()

  function fileOf(uid) {
    const safe = safeUid(uid)
    return safe ? path.join(root, safe, 'task-session-log.v1.jsonl') : null
  }

  function stateFor(file) {
    let state = states.get(file)
    if (!state) {
      state = { tail: Promise.resolve(), seq: null, needsSeparator: false, permissionsEnsured: false }
      states.set(file, state)
    }
    return state
  }

  async function findIdempotentEvent(uid, file, event) {
    if (!TASK_TERMINAL_EVENT_TYPES.has(event.type) && event.type !== 'delivery_acked') return null
    const events = eventStore
      ? eventStore.read('task-session', safeUid(uid))
      : await readFileEvents(file)
    if (TASK_TERMINAL_EVENT_TYPES.has(event.type)) {
      const existing = events.findLast((item) => item.taskId === event.taskId && TASK_TERMINAL_EVENT_TYPES.has(item.type))
      if (supersedesAuthorizationFailure({ status: existing?.type.slice(5), retryable: existing?.payload?.retryable }, event)) return null
      return existing || null
    }
    const deliveryId = String(event.payload?.deliveryId || '')
    if (!deliveryId) return null
    return events.find((item) =>
      item.taskId === event.taskId
      && item.type === 'delivery_acked'
      && String(item.payload?.deliveryId || '') === deliveryId,
    ) || null
  }

  async function append(uid, event) {
    const file = fileOf(uid)
    if (!file || !TASK_SESSION_EVENT_TYPES.has(event?.type)) return false
    const state = stateFor(file)
    const run = state.tail.then(async () => {
      if (state.seq == null) {
        const tail = await inspectTail(file)
        state.seq = tail.seq
        state.needsSeparator = tail.needsSeparator
        if (eventStore && eventStore.count('task-session', safeUid(uid)) === 0) {
          const legacy = await readFileEvents(file)
          if (legacy.length) eventStore.importEvents('task-session', safeUid(uid), legacy)
        }
      }
      const existing = await findIdempotentEvent(uid, file, event)
      if (existing) return existing
      const baseRecord = {
        v: TASK_SESSION_LOG_VERSION,
        eventId: crypto.randomUUID(),
        taskId: String(event.taskId || '').slice(0, 128),
        runId: event.runId ? String(event.runId).slice(0, 128) : null,
        type: event.type,
        ts: new Date().toISOString(),
        causationId: event.causationId ? String(event.causationId).slice(0, 128) : null,
        engine: event.engine ? String(event.engine).slice(0, 64) : null,
        payload: cleanPayload(event.type, event.payload || {}),
      }
      const record = eventStore
        ? eventStore.append('task-session', safeUid(uid), baseRecord)
        : { ...baseRecord, seq: state.seq + 1 }
      await fs.mkdir(path.dirname(file), { recursive: true })
      if (!state.permissionsEnsured) {
        try {
          await fs.chmod(file, 0o600)
        } catch (err) {
          if (err?.code !== 'ENOENT') throw err
        }
        state.permissionsEnsured = true
      }
      const separator = state.needsSeparator ? '\n' : ''
      await fs.appendFile(file, `${separator}${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
      state.seq = record.seq
      state.needsSeparator = false
      return record
    })
    state.tail = run.then(() => undefined, () => undefined)
    try {
      return await run
    } catch (err) {
      log('task-session-log append fail', safeUid(uid), event.type, String(err?.message || err).slice(0, 120))
      return false
    }
  }

  async function accept({
    uid = '',
    engine = '',
    taskMode,
    promptChars = 0,
    hasMedia = false,
    mergedCount = 1,
    intent = 'new_task',
    parentTaskId = null,
    source = 'feishu',
    taskId: requestedTaskId = '',
    runId: requestedRunId = '',
  } = {}) {
    const taskId = String(requestedTaskId || crypto.randomUUID()).slice(0, 128)
    const runId = String(requestedRunId || crypto.randomUUID()).slice(0, 128)
    const base = { uid, taskId, runId, engine }
    await append(uid, {
      ...base,
      type: 'task_accepted',
      payload: {
        taskMode: taskMode?.mode || null,
        taskModeReason: taskMode?.reason || null,
        promptChars: Number(promptChars) || 0,
        hasMedia: Boolean(hasMedia),
        mergedCount: Number(mergedCount) || 1,
        source: ['feishu', 'schedule', 'base_intake', 'operator', 'recovery'].includes(source)
          ? source
          : 'feishu',
        intent: ['steer', 'follow_up'].includes(intent) ? intent : 'new_task',
        parentTaskId: parentTaskId ? String(parentTaskId).slice(0, 128) : null,
      },
    })
    return {
      taskId,
      runId,
      enabled: Boolean(fileOf(uid)),
      event(type, payload = {}, causationId = null) {
        return append(uid, { ...base, type, payload, causationId })
      },
    }
  }

  async function read(uid) {
    const file = fileOf(uid)
    if (!file) return []
    const legacy = await readFileEvents(file)
    if (eventStore) {
      const scope = safeUid(uid)
      if (eventStore.count('task-session', scope) === 0 && legacy.length) {
        eventStore.importEvents('task-session', scope, legacy)
      }
      return eventStore.read('task-session', scope)
    }
    return legacy
  }

  async function recovery(uid) {
    const tasks = reduceTaskSessionEvents(await read(uid))
    const unfinished = []
    const unackedDeliveries = []
    for (const task of tasks.values()) {
      if (!task.terminalPayload) unfinished.push(task)
      for (const [deliveryId, delivery] of task.deliveries) {
        if (delivery.status !== 'acked') unackedDeliveries.push({ taskId: task.taskId, deliveryId })
      }
    }
    return { unfinished, unackedDeliveries }
  }

  return { accept, append, read, recovery, fileOf }
}
