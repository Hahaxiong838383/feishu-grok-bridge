/**
 * Durable delivery outbox.
 *
 * Final task results are private user data, so each scope is stored in a
 * hashed 0600 append-only file under a 0700 directory. The outbox is a
 * required durability boundary: enqueue/ack failures are surfaced to callers.
 */
import crypto from 'node:crypto'
import { isFeishuRecipientUnavailable } from './send-rate.mjs'
import { TASK_TERMINAL_EVENT_TYPES } from './task-session-log.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'

export const DELIVERY_OUTBOX_VERSION = 1
export const DELIVERY_OUTBOX_EVENT_TYPES = new Set([
  'delivery_enqueued',
  'delivery_attempted',
  'delivery_retry_scheduled',
  'delivery_acked',
  'delivery_cancelled',
])

const MAX_BODY_CHARS = 12000
const MAX_TITLE_CHARS = 300
const MAX_SAFE_ERROR_CHARS = 240

function hashScope(scope) {
  const value = String(scope || '').trim()
  if (!value) return ''
  return crypto.createHash('sha256').update(value).digest('hex')
}

function safeText(value, max) {
  return String(value || '').slice(0, max)
}

function safeError(value) {
  return safeText(value, MAX_SAFE_ERROR_CHARS)
    .replace(/(?:https?|file):\/\/\S+/gi, '[redacted-url]')
    .replace(/(?:bearer|token|secret|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]')
}

function normalizePayload(payload = {}) {
  const kind = payload.kind === 'text' ? 'text' : 'card'
  if (kind === 'text') {
    return {
      kind,
      text: safeText(payload.text, MAX_BODY_CHARS),
    }
  }
  return {
    kind,
    title: safeText(payload.title, MAX_TITLE_CHARS),
    body: safeText(payload.body, MAX_BODY_CHARS),
    template: safeText(payload.template || 'blue', 32),
    enableForward: payload.enableForward !== false,
  }
}

function normalizeTerminalEvent(event) {
  if (!TASK_TERMINAL_EVENT_TYPES.has(event?.type)) return null
  const source = event.payload && typeof event.payload === 'object' ? event.payload : {}
  const allowed = ['durationMs', 'replyChars', 'partialChars', 'background', 'authRetry', 'retryable']
  const payload = {}
  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue
    const value = source[key]
    if (typeof value === 'boolean') payload[key] = value
    else if (Number.isFinite(Number(value))) payload[key] = Number(value)
  }
  if (typeof source.incompleteReason === 'string') payload.incompleteReason = source.incompleteReason.slice(0, 512)
  return { type: event.type, payload }
}

function normalizeInput(input = {}) {
  const deliveryId = safeText(input.deliveryId, 128)
  const taskId = safeText(input.taskId, 128)
  const receiveId = safeText(input.receiveId, 256)
  if (!deliveryId || !taskId || !receiveId) {
    throw new Error('delivery outbox requires deliveryId, taskId, and receiveId')
  }
  return {
    deliveryId,
    taskId,
    runId: input.runId ? safeText(input.runId, 128) : null,
    engine: input.engine ? safeText(input.engine, 64) : null,
    receiveId,
    receiveIdType: input.receiveIdType === 'open_id' ? 'open_id' : 'chat_id',
    requestUuid:
      safeText(input.requestUuid, 50) ||
      crypto.createHash('sha256').update(`h-delivery:${deliveryId}`).digest('hex').slice(0, 40),
    payload: normalizePayload(input.payload),
    terminalEvent: normalizeTerminalEvent(input.terminalEvent),
  }
}

function applyEvent(deliveries, event) {
  if (!DELIVERY_OUTBOX_EVENT_TYPES.has(event?.type) || !event.deliveryId) return
  let delivery = deliveries.get(event.deliveryId)
  if (event.type === 'delivery_enqueued') {
    if (!delivery) {
      delivery = {
        ...event.record,
        status: 'pending',
        attempts: 0,
        nextAttemptAt: 0,
        lastSafeError: null,
        messageId: null,
        enqueuedAt: event.ts,
        updatedAt: event.ts,
      }
      deliveries.set(event.deliveryId, delivery)
    }
    return
  }
  if (!delivery) return
  delivery.updatedAt = event.ts || delivery.updatedAt
  if (event.type === 'delivery_attempted') {
    delivery.attempts = Math.max(delivery.attempts, Number(event.attempt) || delivery.attempts + 1)
    delivery.status = 'pending'
  } else if (event.type === 'delivery_retry_scheduled') {
    delivery.status = 'retrying'
    delivery.nextAttemptAt = Number(event.nextAttemptAt) || 0
    delivery.lastSafeError = event.safeError || null
  } else if (event.type === 'delivery_acked') {
    delivery.status = 'acked'
    delivery.messageId = event.messageId || null
    delivery.nextAttemptAt = 0
    delivery.lastSafeError = null
  } else if (event.type === 'delivery_cancelled') {
    if (event.feishuCode === 230013) {
      delivery.status = 'blocked'
      delivery.feishuCode = event.feishuCode
      delivery.lastSafeError = '飞书 230013，收件人不在应用可用范围，未送达'
    } else {
      delivery.status = 'cancelled'
    }
    delivery.nextAttemptAt = 0
  }
}

function reduceEvents(events) {
  const deliveries = new Map()
  for (const event of events) {
    applyEvent(deliveries, event)
  }
  return deliveries
}

async function readFileState(file) {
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
      if (event?.v !== DELIVERY_OUTBOX_VERSION || !DELIVERY_OUTBOX_EVENT_TYPES.has(event.type)) continue
      events.push(event)
      if (Number.isSafeInteger(event.seq) && event.seq > seq) seq = event.seq
    } catch {
      // A killed append may leave a partial tail. Earlier complete events remain valid.
    }
  }
  return {
    seq,
    needsSeparator: text.length > 0 && !text.endsWith('\n'),
    deliveries: reduceEvents(events),
  }
}

export function createDeliveryOutbox({
  root,
  eventStore = null,
  log = () => {},
  now = () => Date.now(),
  retryBaseMs = 5_000,
  retryMaxMs = 5 * 60_000,
} = {}) {
  const outboxRoot = root || process.env.H_DELIVERY_OUTBOX_ROOT || path.join(process.cwd(), 'workspace', '.delivery-outbox')
  const states = new Map()
  const inflight = new Map()
  const enqueueInflight = new Map()

  function fileOf(scope) {
    const hash = hashScope(scope)
    return hash ? path.join(outboxRoot, `${hash}.v1.jsonl`) : null
  }

  function stateFor(file) {
    let state = states.get(file)
    if (!state) {
      state = {
        tail: Promise.resolve(),
        loaded: false,
        seq: 0,
        needsSeparator: false,
        deliveries: new Map(),
      }
      states.set(file, state)
    }
    return state
  }

  async function ensureLoaded(file, state) {
    if (state.loaded) return
    const loaded = await readFileState(file)
    const scope = state.scope
    let events = null
    if (eventStore && scope) {
      if (eventStore.count('delivery-outbox', scope) === 0) {
        const legacyEvents = []
        let text = ''
        try {
          text = await fs.readFile(file, 'utf8')
        } catch (err) {
          if (err?.code !== 'ENOENT') throw err
        }
        for (const line of text.split('\n')) {
          if (!line.trim()) continue
          try {
            const event = JSON.parse(line)
            if (event?.v === DELIVERY_OUTBOX_VERSION && DELIVERY_OUTBOX_EVENT_TYPES.has(event.type)) legacyEvents.push(event)
          } catch {
            // Ignore partial crash tail.
          }
        }
        if (legacyEvents.length) eventStore.importEvents('delivery-outbox', scope, legacyEvents)
      }
      events = eventStore.read('delivery-outbox', scope)
    }
    state.seq = events?.reduce((max, event) => Math.max(max, Number(event.seq) || 0), 0) || loaded.seq
    state.needsSeparator = loaded.needsSeparator
    state.deliveries = events ? reduceEvents(events) : loaded.deliveries
    state.loaded = true
  }

  async function append(scope, event) {
    const file = fileOf(scope)
    if (!file || !DELIVERY_OUTBOX_EVENT_TYPES.has(event?.type)) {
      throw new Error('delivery outbox requires a valid scope and event type')
    }
    const state = stateFor(file)
    state.scope = scope
    const run = state.tail.then(async () => {
      await ensureLoaded(file, state)
      const baseRecord = {
        v: DELIVERY_OUTBOX_VERSION,
        eventId: crypto.randomUUID(),
        ts: new Date(now()).toISOString(),
        ...event,
      }
      const record = eventStore
        ? eventStore.append('delivery-outbox', scope, baseRecord)
        : { ...baseRecord, seq: state.seq + 1 }
      await fs.mkdir(outboxRoot, { recursive: true, mode: 0o700 })
      await fs.chmod(outboxRoot, 0o700)
      const separator = state.needsSeparator ? '\n' : ''
      await fs.appendFile(file, `${separator}${JSON.stringify(record)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      await fs.chmod(file, 0o600)
      state.seq = record.seq
      state.needsSeparator = false
      applyEvent(state.deliveries, record)
      return record
    })
    state.tail = run.then(() => undefined, () => undefined)
    return run
  }

  async function loadScope(scope) {
    const file = fileOf(scope)
    if (!file) return new Map()
    const state = stateFor(file)
    state.scope = scope
    await state.tail
    await ensureLoaded(file, state)
    return state.deliveries
  }

  async function enqueue(scope, input) {
    const normalized = normalizeInput(input)
    const key = `${hashScope(scope)}:${normalized.deliveryId}`
    if (enqueueInflight.has(key)) return enqueueInflight.get(key)
    const run = (async () => {
      const existing = (await loadScope(scope)).get(normalized.deliveryId)
      if (existing) {
        if (existing.taskId !== normalized.taskId) throw new Error('deliveryId already belongs to another task')
        return existing
      }
      await append(scope, {
        type: 'delivery_enqueued',
        deliveryId: normalized.deliveryId,
        record: normalized,
      })
      return (await loadScope(scope)).get(normalized.deliveryId)
    })()
    enqueueInflight.set(key, run)
    try {
      return await run
    } finally {
      enqueueInflight.delete(key)
    }
  }

  async function markAttempt(scope, deliveryId) {
    const current = (await loadScope(scope)).get(deliveryId)
    if (!current) throw new Error('delivery not found')
    if (['acked', 'blocked', 'cancelled'].includes(current.status)) return current
    await append(scope, {
      type: 'delivery_attempted',
      deliveryId,
      attempt: current.attempts + 1,
    })
    return (await loadScope(scope)).get(deliveryId)
  }

  async function markFailed(scope, deliveryId, err) {
    const current = (await loadScope(scope)).get(deliveryId)
    if (!current) throw new Error('delivery not found')
    if (['acked', 'blocked', 'cancelled'].includes(current.status)) return current
    if (isFeishuRecipientUnavailable(err)) {
      // Keep the original record and append a reason. Older gateways already
      // understand delivery_cancelled and will not replay it on rollback.
      await append(scope, { type: 'delivery_cancelled', deliveryId, feishuCode: 230013 })
      return (await loadScope(scope)).get(deliveryId)
    }
    const exponent = Math.max(0, current.attempts - 1)
    const delay = Math.min(retryMaxMs, retryBaseMs * 2 ** exponent)
    await append(scope, {
      type: 'delivery_retry_scheduled',
      deliveryId,
      nextAttemptAt: now() + delay,
      safeError: safeError(err?.message || err),
    })
    return (await loadScope(scope)).get(deliveryId)
  }

  async function ack(scope, deliveryId, messageId = '') {
    const current = (await loadScope(scope)).get(deliveryId)
    if (!current) throw new Error('delivery not found')
    if (current.status === 'blocked') throw new Error('cannot acknowledge an undelivered blocked message')
    if (current.status === 'acked') return current
    await append(scope, {
      type: 'delivery_acked',
      deliveryId,
      messageId: safeText(messageId, 256),
    })
    return (await loadScope(scope)).get(deliveryId)
  }

  async function cancel(scope, deliveryId) {
    const current = (await loadScope(scope)).get(deliveryId)
    if (!current) return null
    if (['acked', 'blocked', 'cancelled'].includes(current.status)) return current
    await append(scope, { type: 'delivery_cancelled', deliveryId })
    return (await loadScope(scope)).get(deliveryId)
  }

  async function pending(scope, { readyOnly = false } = {}) {
    const deliveries = await loadScope(scope)
    const currentTime = now()
    return [...deliveries.values()]
      .filter((delivery) => ['pending', 'retrying'].includes(delivery.status))
      .filter((delivery) => !readyOnly || !delivery.nextAttemptAt || delivery.nextAttemptAt <= currentTime)
      .sort((a, b) => String(a.enqueuedAt).localeCompare(String(b.enqueuedAt)))
  }

  async function list(scope, { statuses = null } = {}) {
    const deliveries = await loadScope(scope)
    const allowed = Array.isArray(statuses) && statuses.length ? new Set(statuses) : null
    return [...deliveries.values()]
      .filter((delivery) => !allowed || allowed.has(delivery.status))
      .sort((a, b) => String(a.enqueuedAt).localeCompare(String(b.enqueuedAt)))
  }

  async function attempt(scope, deliveryId, send, { onAck } = {}) {
    const key = `${hashScope(scope)}:${deliveryId}`
    if (inflight.has(key)) return inflight.get(key)
    const run = (async () => {
      let delivery = (await loadScope(scope)).get(deliveryId)
      if (!delivery) throw new Error('delivery not found')
      if (delivery.status === 'acked') return { ok: true, skipped: 'acked', delivery }
      if (delivery.status === 'blocked' || delivery.status === 'cancelled') return { ok: false, skipped: delivery.status, delivery }
      if (delivery.nextAttemptAt && delivery.nextAttemptAt > now()) {
        return { ok: false, skipped: 'backoff', delivery }
      }
      delivery = await markAttempt(scope, deliveryId)
      try {
        const messageId = await send(delivery)
        if (!messageId) throw new Error('delivery send returned no message id')
        delivery = await ack(scope, deliveryId, messageId)
        if (onAck) {
          try {
            await onAck(delivery)
          } catch (err) {
            log('delivery outbox ack side-effect fail', deliveryId, safeError(err?.message || err))
          }
        }
        return { ok: true, messageId, delivery }
      } catch (err) {
        delivery = await markFailed(scope, deliveryId, err)
        if (delivery.status === 'blocked') {
          log('delivery outbox blocked', 'code=230013')
        } else {
          log('delivery outbox retry scheduled', deliveryId, delivery.lastSafeError || 'send failed')
        }
        return { ok: false, error: err, delivery }
      }
    })()
    inflight.set(key, run)
    try {
      return await run
    } finally {
      inflight.delete(key)
    }
  }

  async function replay(scope, send, { onAck } = {}) {
    const ready = await pending(scope, { readyOnly: true })
    const results = []
    for (const delivery of ready) {
      results.push(await attempt(scope, delivery.deliveryId, send, { onAck }))
    }
    return results
  }

  async function prime() {
    try {
      const entries = await fs.readdir(outboxRoot)
      await Promise.all(
        entries
          .filter((name) => /^[a-f0-9]{64}\.v1\.jsonl$/.test(name))
          .map(async (name) => {
            const file = path.join(outboxRoot, name)
            const state = stateFor(file)
            await ensureLoaded(file, state)
          }),
      )
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
    }
  }

  function snapshot() {
    let pendingCount = 0
    let retrying = 0
    let blocked = 0
    let oldest = null
    for (const state of states.values()) {
      if (!state.loaded) continue
      for (const delivery of state.deliveries.values()) {
        if (delivery.status === 'blocked') blocked += 1
        if (!['pending', 'retrying'].includes(delivery.status)) continue
        pendingCount += 1
        if (delivery.status === 'retrying') retrying += 1
        const enqueued = Date.parse(delivery.enqueuedAt || '')
        if (Number.isFinite(enqueued)) oldest = oldest == null ? enqueued : Math.min(oldest, enqueued)
      }
    }
    return {
      pending: pendingCount,
      retrying,
      blocked,
      oldestAgeMs: oldest == null ? 0 : Math.max(0, now() - oldest),
    }
  }

  return {
    fileOf,
    enqueue,
    markAttempt,
    markFailed,
    ack,
    cancel,
    list,
    pending,
    attempt,
    replay,
    prime,
    snapshot,
  }
}
