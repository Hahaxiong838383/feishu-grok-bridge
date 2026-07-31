import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import { enqueueFileMutation, atomicWriteFile } from '../../../lib/file-mutation-queue.mjs'

const WRITE_ACTIONS = new Set([
  'calendar.event.create',
  'base.record.update',
  'memory.write',
])

function emptyState() {
  return { version: 1, idempotency: {}, tenants: {} }
}

async function readState(file) {
  try {
    const value = JSON.parse(await fs.readFile(file, 'utf8'))
    return value && typeof value === 'object' ? value : emptyState()
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyState()
    throw error
  }
}

function tenantState(state, tenantId) {
  if (!state.tenants[tenantId]) {
    state.tenants[tenantId] = { calendar: {}, base: {}, memory: {}, sideEffects: 0 }
  }
  return state.tenants[tenantId]
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function createResult(state, claims, intent) {
  const tenant = tenantState(state, claims.tenantId)
  const args = intent.arguments && typeof intent.arguments === 'object' ? clone(intent.arguments) : {}
  if (intent.action === 'contact.whoami') {
    return {
      result: { displayName: claims.kind === 'owner' ? 'owner-test' : 'tenant-test', tenantScoped: true },
      readback: null,
      sideEffect: false,
    }
  }
  if (intent.action === 'calendar.event.create') {
    const id = String(args.eventId || crypto.randomUUID())
    const record = { id, summary: String(args.summary || ''), start: args.start || null, end: args.end || null }
    tenant.calendar[id] = record
    tenant.sideEffects += 1
    return { result: clone(record), readback: clone(record), sideEffect: true }
  }
  if (intent.action === 'base.record.update') {
    const id = String(args.recordId || crypto.randomUUID())
    const record = { id, fields: clone(args.fields || {}) }
    tenant.base[id] = record
    tenant.sideEffects += 1
    return { result: clone(record), readback: clone(record), sideEffect: true }
  }
  if (intent.action === 'memory.write') {
    const id = String(args.memoryId || crypto.randomUUID())
    const record = { id, content: String(args.content || ''), category: String(args.category || 'task_state') }
    tenant.memory[id] = record
    tenant.sideEffects += 1
    return { result: clone(record), readback: clone(record), sideEffect: true }
  }
  throw Object.assign(new Error(`unsupported fake action ${intent.action}`), { statusCode: 400 })
}

export function createFakeToolStore({ file } = {}) {
  if (!file) throw new Error('fake tool state file required')

  async function execute(claims, intent = {}) {
    const idempotencyKey = String(intent.idempotencyKey || '')
    if (WRITE_ACTIONS.has(intent.action) && !idempotencyKey) {
      throw Object.assign(new Error('write action requires idempotencyKey'), { statusCode: 400 })
    }
    return enqueueFileMutation(file, async () => {
      const state = await readState(file)
      const dedupeKey = `${claims.tenantId}:${idempotencyKey}`
      if (idempotencyKey && state.idempotency[dedupeKey]) {
        return { ...clone(state.idempotency[dedupeKey]), deduped: true }
      }
      const output = createResult(state, claims, intent)
      if (intent.simulateMismatch && output.readback) output.readback = { ...output.readback, mismatch: true }
      const record = {
        status: 'ok',
        tenantHash: crypto.createHash('sha256').update(String(claims.tenantId)).digest('hex').slice(0, 16),
        action: intent.action,
        result: output.result,
        readback: output.readback,
        sideEffect: output.sideEffect,
        sideEffectCount: tenantState(state, claims.tenantId).sideEffects,
        deduped: false,
      }
      if (idempotencyKey) state.idempotency[dedupeKey] = record
      await atomicWriteFile(file, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      await fs.chmod(file, 0o600)
      return record
    })
  }

  async function snapshot() {
    const state = await readState(file)
    return {
      tenants: Object.keys(state.tenants).length,
      idempotencyKeys: Object.keys(state.idempotency).length,
      sideEffects: Object.values(state.tenants).reduce((sum, tenant) => sum + Number(tenant.sideEffects || 0), 0),
    }
  }

  return { execute, snapshot }
}
