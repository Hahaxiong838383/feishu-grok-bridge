import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { atomicWriteJson, withFileMutationQueue } from './file-mutation-queue.mjs'

const ACTIONS = new Set(['probe', 'rerun', 'complete', 'cancel'])
const MAX_ORPHANS = 200
const MAX_PENDING = 50
const MAX_AUDIT = 200

function cap(value, max = 128) {
  return value == null ? null : String(value).slice(0, max)
}

function safeNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : 0
}

function sanitizeOrphan(item = {}) {
  const orphanId = cap(item.orphanId, 64)
  if (!orphanId || !/^[a-f0-9-]{12,64}$/i.test(orphanId)) return null
  return {
    orphanId,
    kind: cap(item.kind, 32) || 'compute',
    engine: cap(item.engine, 32) || 'unknown',
    status: cap(item.status, 32) || 'orphaned',
    appRef: cap(item.appRef, 24),
    taskRef: cap(item.taskRef, 24),
    userName: cap(item.userName, 80) || '未知用户',
    botName: cap(item.botName, 80) || '未知 Bot',
    taskSummary: cap(item.taskSummary, 180) || '无法获取原任务描述',
    taskAt: cap(item.taskAt, 40),
    detectedAt: cap(item.detectedAt, 40),
    ageMs: safeNumber(item.ageMs),
    replayAvailable: Boolean(item.replayAvailable),
    probe: item.probe && typeof item.probe === 'object'
      ? {
          state: cap(item.probe.state, 32),
          checkedAt: cap(item.probe.checkedAt, 40),
          workerConnected: Boolean(item.probe.workerConnected),
          deliveryPending: Boolean(item.probe.deliveryPending),
        }
      : null,
  }
}

function sanitizeSqliteOps(value = {}) {
  return {
    checkedAt: cap(value.checkedAt, 40),
    integrity: cap(value.integrity, 32) || 'unknown',
    backupAt: cap(value.backupAt, 40),
    restoreDrillAt: cap(value.restoreDrillAt, 40),
    checkpointAt: cap(value.checkpointAt, 40),
    databaseBytes: safeNumber(value.databaseBytes),
    walBytes: safeNumber(value.walBytes),
    events: safeNumber(value.events),
    alert: Boolean(value.alert),
    alertReason: cap(value.alertReason, 160),
  }
}

function sanitizeReport(report = {}) {
  return {
    generatedAt: cap(report.generatedAt, 40) || new Date().toISOString(),
    workerConnected: Boolean(report.workerConnected),
    scheduler: report.scheduler && typeof report.scheduler === 'object'
      ? {
          policy: cap(report.scheduler.policy, 40),
          active: safeNumber(report.scheduler.active),
          waiting: safeNumber(report.scheduler.waiting),
          oldestWaitMs: safeNumber(report.scheduler.oldestWaitMs),
          averageWaitMs: safeNumber(report.scheduler.averageWaitMs),
        }
      : null,
    summary: {
      total: safeNumber(report.summary?.total),
      replayable: safeNumber(report.summary?.replayable),
      compute: safeNumber(report.summary?.compute),
      followUp: safeNumber(report.summary?.followUp),
      rpc: safeNumber(report.summary?.rpc),
    },
    orphans: Array.isArray(report.orphans)
      ? report.orphans.slice(0, MAX_ORPHANS).map(sanitizeOrphan).filter(Boolean)
      : [],
    sqliteOps: sanitizeSqliteOps(report.sqliteOps),
  }
}

export function createOrphanRecoveryStore(dir, { log = () => {} } = {}) {
  const file = path.join(dir, 'state.v1.json')
  const ready = fs.mkdir(dir, { recursive: true, mode: 0o700 })

  async function readState() {
    await ready
    try {
      const state = JSON.parse(await fs.readFile(file, 'utf8'))
      return {
        report: state.report || sanitizeReport({}),
        pending: Array.isArray(state.pending) ? state.pending : [],
        audit: Array.isArray(state.audit) ? state.audit : [],
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') log('orphan recovery store read fail', String(error?.message || error).slice(0, 120))
      return { report: sanitizeReport({}), pending: [], audit: [] }
    }
  }

  async function writeState(state) {
    await ready
    await atomicWriteJson(file, state, { mode: 0o600 })
  }

  async function mutate(fn) {
    return withFileMutationQueue(file, async () => {
      const state = await readState()
      const result = await fn(state)
      await writeState(state)
      return result
    })
  }

  async function saveReport(report) {
    return mutate((state) => {
      state.report = sanitizeReport(report)
      return state.report
    })
  }

  async function enqueue(orphanId, action, { confirm = '' } = {}) {
    const normalizedAction = cap(action, 24)
    if (!ACTIONS.has(normalizedAction)) return { ok: false, error: '不支持的恢复动作' }
    if (normalizedAction === 'rerun' && confirm !== 'RERUN') {
      return { ok: false, error: '重新执行需要二次确认' }
    }
    return mutate((state) => {
      const orphan = state.report.orphans.find((item) => item.orphanId === orphanId)
      if (!orphan) return { ok: false, error: '恢复项已消失，请刷新' }
      if (normalizedAction === 'rerun' && !orphan.replayAvailable) {
        return { ok: false, error: '该恢复项没有可安全重放的任务胶囊' }
      }
      if (state.pending.length >= MAX_PENDING) return { ok: false, error: '待执行恢复操作过多' }
      const duplicate = state.pending.find((item) => item.orphanId === orphanId && item.action === normalizedAction)
      if (duplicate) return { ok: true, opId: duplicate.opId, duplicate: true }
      const op = {
        opId: crypto.randomUUID(),
        orphanId,
        action: normalizedAction,
        requestedAt: new Date().toISOString(),
      }
      state.pending.push(op)
      return { ok: true, opId: op.opId }
    })
  }

  async function pendingOps() {
    return (await readState()).pending.slice(0, MAX_PENDING)
  }

  async function applyResults(results = []) {
    return mutate((state) => {
      const byId = new Map(results.map((result) => [String(result.opId || ''), result]))
      const nextPending = []
      for (const op of state.pending) {
        const result = byId.get(op.opId)
        if (!result) {
          nextPending.push(op)
          continue
        }
        const entry = {
          ...op,
          ok: Boolean(result.ok),
          code: cap(result.code, 64),
          message: cap(result.message, 240),
          completedAt: new Date().toISOString(),
        }
        state.audit.unshift(entry)
        const orphan = state.report.orphans.find((item) => item.orphanId === op.orphanId)
        if (orphan && op.action === 'probe' && result.probe) orphan.probe = sanitizeOrphan({ orphanId: orphan.orphanId, probe: result.probe })?.probe || null
        if (orphan && result.ok && ['rerun', 'complete', 'cancel'].includes(op.action)) orphan.status = `operator_${op.action}`
      }
      state.pending = nextPending
      state.audit = state.audit.slice(0, MAX_AUDIT)
      return { applied: results.length, pending: nextPending.length }
    })
  }

  async function view() {
    const state = await readState()
    return { report: state.report, pending: state.pending, audit: state.audit.slice(0, 50) }
  }

  return { saveReport, enqueue, pendingOps, applyResults, view }
}
