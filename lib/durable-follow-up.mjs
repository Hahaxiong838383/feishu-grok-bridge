import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

export const DURABLE_FOLLOW_UP_VERSION = 1
export const FOLLOW_UP_EVENT_TYPES = new Set([
  'follow_up_enqueued',
  'follow_up_applied',
  'follow_up_acked',
  'follow_up_cancelled',
])

const STEER_RE = /^(?:改成|改为|不要|别再|调整|换成|改方向|先停一下然后|纠正|更正|优先改)/i
const FOLLOW_UP_RE = /^(?:继续|接着|补充|另外|还有|再帮我|顺便|基于刚才|上一个任务|这个任务)/i

function hashScope(scope) {
  const value = String(scope || '').trim()
  if (!value) return ''
  return crypto.createHash('sha256').update(value).digest('hex')
}

function safeText(value, max) {
  return String(value || '').slice(0, max)
}

export function classifyFollowUp(text, { activeTaskId = '', backgroundTaskId = '' } = {}) {
  const body = String(text || '').trim()
  const parentTaskId = safeText(activeTaskId || backgroundTaskId, 128) || null
  if (!parentTaskId) return { kind: 'new_task', parentTaskId: null }
  if (STEER_RE.test(body)) return { kind: 'steer', parentTaskId }
  if (FOLLOW_UP_RE.test(body)) return { kind: 'follow_up', parentTaskId }
  return { kind: 'new_task', parentTaskId: null }
}

function normalizeInput(input = {}) {
  const requestId = safeText(input.requestId || crypto.randomUUID(), 128)
  const taskId = safeText(input.taskId, 128)
  const prompt = safeText(input.prompt, 24000)
  if (!requestId || !taskId || !prompt) throw new Error('follow-up requires requestId, taskId, and prompt')
  return {
    requestId,
    taskId,
    parentTaskId: input.parentTaskId ? safeText(input.parentTaskId, 128) : null,
    kind: ['steer', 'follow_up'].includes(input.kind) ? input.kind : 'new_task',
    prompt,
    ...(/^om_[a-zA-Z0-9_-]{1,124}$/.test(input.documentReference || '') ? { documentReference: input.documentReference } : {}),
    receiveId: input.receiveId ? safeText(input.receiveId, 256) : null,
    sessionKey: input.sessionKey ? safeText(input.sessionKey, 512) : null,
    taskMode: input.taskMode === 'short' ? 'short' : input.taskMode === 'full' ? 'full' : null,
    engine: input.engine ? safeText(input.engine, 64) : null,
  }
}

function reduceEvents(events) {
  const records = new Map()
  for (const event of events) {
    if (!FOLLOW_UP_EVENT_TYPES.has(event?.type) || !event.requestId) continue
    if (event.type === 'follow_up_enqueued') {
      if (!records.has(event.requestId)) {
        records.set(event.requestId, {
          ...event.record,
          status: 'pending',
          enqueuedAt: event.ts,
          updatedAt: event.ts,
          appliedAt: null,
          ackedAt: null,
        })
      }
      continue
    }
    const record = records.get(event.requestId)
    if (!record) continue
    record.updatedAt = event.ts || record.updatedAt
    if (event.type === 'follow_up_applied') {
      record.status = 'applied'
      record.appliedAt = event.ts
      record.runnerTaskId = event.runnerTaskId || record.taskId
    } else if (event.type === 'follow_up_acked') {
      record.status = 'acked'
      record.ackedAt = event.ts
      record.outcome = event.outcome || 'completed'
    } else if (event.type === 'follow_up_cancelled') {
      record.status = 'cancelled'
    }
  }
  return records
}

export function createDurableFollowUpQueue({ root, eventStore = null, log = () => {}, now = () => Date.now() } = {}) {
  const queueRoot = root || process.env.H_FOLLOW_UP_ROOT || path.join(process.cwd(), 'workspace', '.follow-ups')
  const states = new Map()

  function fileOf(scope) {
    const hash = hashScope(scope)
    return hash ? path.join(queueRoot, `${hash}.v1.jsonl`) : null
  }

  function stateFor(scope) {
    const hash = hashScope(scope)
    let state = states.get(hash)
    if (!state) {
      state = { tail: Promise.resolve(), loaded: false, seq: 0, needsSeparator: false, records: new Map() }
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
        if (event?.v !== DURABLE_FOLLOW_UP_VERSION || !FOLLOW_UP_EVENT_TYPES.has(event.type)) continue
        events.push(event)
        seq = Math.max(seq, Number(event.seq) || 0)
      } catch {
        // Ignore a partial crash tail.
      }
    }
    return { events, seq, needsSeparator: Boolean(text && !text.endsWith('\n')) }
  }

  async function ensureLoaded(scope, state) {
    if (state.loaded) return
    const legacy = await readLegacy(fileOf(scope))
    let events = legacy.events
    if (eventStore) {
      if (eventStore.count('follow-ups', scope) === 0 && events.length) {
        eventStore.importEvents('follow-ups', scope, events)
      }
      events = eventStore.read('follow-ups', scope)
    }
    state.seq = events.reduce((max, event) => Math.max(max, Number(event.seq) || 0), legacy.seq)
    state.needsSeparator = legacy.needsSeparator
    state.records = reduceEvents(events)
    state.loaded = true
  }

  async function append(scope, event) {
    const file = fileOf(scope)
    if (!file || !FOLLOW_UP_EVENT_TYPES.has(event?.type)) throw new Error('invalid follow-up event')
    const state = stateFor(scope)
    const run = state.tail.then(async () => {
      await ensureLoaded(scope, state)
      const base = {
        v: DURABLE_FOLLOW_UP_VERSION,
        eventId: event.eventId || crypto.randomUUID(),
        ts: event.ts || new Date(now()).toISOString(),
        ...event,
      }
      const record = eventStore
        ? eventStore.append('follow-ups', scope, base)
        : { ...base, seq: state.seq + 1 }
      await fs.mkdir(queueRoot, { recursive: true, mode: 0o700 })
      await fs.chmod(queueRoot, 0o700).catch(() => {})
      const separator = state.needsSeparator ? '\n' : ''
      await fs.appendFile(file, `${separator}${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
      await fs.chmod(file, 0o600).catch(() => {})
      state.seq = Math.max(state.seq, Number(record.seq) || 0)
      state.needsSeparator = false
      const current = reduceEvents(eventStore ? eventStore.read('follow-ups', scope) : (await readLegacy(file)).events)
      state.records = current
      return record
    })
    state.tail = run.then(() => undefined, () => undefined)
    return run
  }

  async function records(scope) {
    const state = stateFor(scope)
    await state.tail
    await ensureLoaded(scope, state)
    return state.records
  }

  async function enqueue(scope, input) {
    const normalized = normalizeInput(input)
    const existing = (await records(scope)).get(normalized.requestId)
    if (existing) return existing
    await append(scope, {
      type: 'follow_up_enqueued',
      requestId: normalized.requestId,
      record: normalized,
    })
    return (await records(scope)).get(normalized.requestId)
  }

  async function markApplied(scope, requestId, runnerTaskId = '') {
    const current = (await records(scope)).get(requestId)
    if (!current || ['acked', 'cancelled'].includes(current.status)) return current || null
    await append(scope, { type: 'follow_up_applied', requestId, runnerTaskId: safeText(runnerTaskId || current.taskId, 128) })
    return (await records(scope)).get(requestId)
  }

  async function ack(scope, requestId, outcome = 'completed') {
    const current = (await records(scope)).get(requestId)
    if (!current || current.status === 'acked') return current || null
    await append(scope, { type: 'follow_up_acked', requestId, outcome: safeText(outcome, 32) })
    return (await records(scope)).get(requestId)
  }

  async function cancel(scope, requestId) {
    const current = (await records(scope)).get(requestId)
    if (!current || ['acked', 'cancelled'].includes(current.status)) return current || null
    await append(scope, { type: 'follow_up_cancelled', requestId })
    return (await records(scope)).get(requestId)
  }

  async function pending(scope) {
    return [...(await records(scope)).values()]
      .filter((record) => record.status === 'pending')
      .sort((a, b) => String(a.enqueuedAt).localeCompare(String(b.enqueuedAt)))
  }

  async function inspect(scope) {
    const counts = { pending: 0, applied: 0, acked: 0, cancelled: 0 }
    const appliedRecords = []
    for (const record of (await records(scope)).values()) {
      if (Object.prototype.hasOwnProperty.call(counts, record.status)) counts[record.status] += 1
      if (record.status === 'applied') appliedRecords.push(record)
    }
    return { ...counts, appliedRecords }
  }

  function snapshot() {
    let pendingCount = 0
    let applied = 0
    for (const state of states.values()) {
      for (const record of state.records.values()) {
        if (record.status === 'pending') pendingCount += 1
        else if (record.status === 'applied') applied += 1
      }
    }
    return { pending: pendingCount, applied }
  }

  async function getRequest(scope, requestId) {
    return (await records(scope)).get(requestId) || null
  }

  return { fileOf, enqueue, markApplied, ack, cancel, pending, inspect, snapshot, getRequest }
}
