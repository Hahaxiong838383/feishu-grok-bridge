import test from 'node:test'
import assert from 'node:assert/strict'

import { createOrphanRecoveryCoordinator } from '../lib/orphan-recovery-coordinator.mjs'

test('coordinator 只上报匿名 orphan，并把确认重跑交给原 App handler', async () => {
  const calls = []
  let report = null
  const controlClient = {
    enabled: true,
    pushOrphanReport: async (value) => { report = value; return { ok: true } },
    fetchOrphanOps: async () => ({ ops: [{ opId: 'op-1', orphanId: report.orphans[0].orphanId, action: 'rerun' }] }),
    reportOrphanOpResults: async (results) => { calls.push(results) },
  }
  const coordinator = createOrphanRecoveryCoordinator({ controlClient })
  coordinator.updateApp({
    appKey: 'private-app-id',
    scope: 'private-scope',
    engine: 'grok',
    plan: { actions: [{ type: 'orphaned_compute', taskId: 'task-1', status: 'running' }] },
    followUpState: { appliedRecords: [{ requestId: 'task-1', taskId: 'task-1', prompt: 'private prompt', receiveId: 'private chat' }] },
    handler: {
      probe: async () => ({ ok: true }),
      rerun: async (item) => ({ ok: Boolean(item.replayRecord.prompt), code: 'RERUN_DELIVERED' }),
      resolve: async () => ({ ok: true }),
    },
  })
  await coordinator.publish({ workerConnected: true })
  assert.equal(report.summary.replayable, 1)
  assert.doesNotMatch(JSON.stringify(report), /private-app-id|private-scope|private prompt|private chat|task-1/)
  const results = await coordinator.processOps({ workerConnected: true })
  assert.equal(results[0].ok, true)
  assert.equal(calls[0][0].code, 'RERUN_DELIVERED')
})

test('探测 orphan 不会触发 rerun', async () => {
  let reruns = 0
  let report
  const controlClient = {
    enabled: true,
    pushOrphanReport: async (value) => { report = value },
    fetchOrphanOps: async () => ({ ops: [{ opId: 'probe', orphanId: report.orphans[0].orphanId, action: 'probe' }] }),
    reportOrphanOpResults: async () => {},
  }
  const coordinator = createOrphanRecoveryCoordinator({ controlClient })
  coordinator.updateApp({
    appKey: 'a', scope: 's', engine: 'kimi',
    plan: { actions: [{ type: 'orphaned_follow_up', requestId: 'r', taskId: 't' }] },
    followUpState: { appliedRecords: [{ requestId: 'r', taskId: 't', prompt: 'p', receiveId: 'c' }] },
    handler: {
      probe: async () => ({ ok: true, probe: { state: 'orphaned', workerConnected: true } }),
      rerun: async () => { reruns += 1; return { ok: true } },
      resolve: async () => ({ ok: true }),
    },
  })
  await coordinator.publish()
  const [result] = await coordinator.processOps()
  assert.equal(result.probe.state, 'orphaned')
  assert.equal(reruns, 0)
  const first = coordinator.buildReport().orphans[0]
  coordinator.updateApp({
    appKey: 'a', scope: 's', engine: 'kimi',
    plan: { actions: [{ type: 'orphaned_follow_up', requestId: 'r', taskId: 't' }] },
    followUpState: { appliedRecords: [{ requestId: 'r', taskId: 't', prompt: 'p', receiveId: 'c' }] },
    handler: {
      probe: async () => ({ ok: true }),
      rerun: async () => ({ ok: true }),
      resolve: async () => ({ ok: true }),
    },
  })
  const refreshed = coordinator.buildReport().orphans[0]
  assert.equal(refreshed.detectedAt, first.detectedAt)
  assert.equal(refreshed.probe.state, 'orphaned')
})

test('成功终态操作会先移除本地恢复项再重发报告', async () => {
  const reports = []
  const controlClient = {
    enabled: true,
    pushOrphanReport: async (value) => { reports.push(value) },
    fetchOrphanOps: async () => ({ ops: [{ opId: 'done', orphanId: reports[0].orphans[0].orphanId, action: 'complete' }] }),
    reportOrphanOpResults: async () => {},
  }
  const coordinator = createOrphanRecoveryCoordinator({ controlClient })
  coordinator.updateApp({
    appKey: 'app', scope: 'scope', engine: 'grok',
    plan: { actions: [{ type: 'orphaned_compute', taskId: 'task', status: 'running' }] },
    followUpState: { appliedRecords: [{ taskId: 'task', requestId: 'task', prompt: 'p', receiveId: 'c' }] },
    handler: {
      probe: async () => ({ ok: true }),
      rerun: async () => ({ ok: true }),
      resolve: async () => ({ ok: true, code: 'ORPHAN_COMPLETED' }),
    },
  })
  await coordinator.publish()
  await coordinator.processOps()
  assert.equal(reports.at(-1).summary.total, 0)
})

test('同一 task 的 compute、follow-up 与 RPC orphan 合并成一个恢复项，避免重复重跑', () => {
  const coordinator = createOrphanRecoveryCoordinator()
  coordinator.updateApp({
    appKey: 'app', scope: 'scope', engine: 'kimi',
    plan: { actions: [
      { type: 'orphaned_compute', taskId: 'task', status: 'running' },
      { type: 'orphaned_follow_up', taskId: 'task', requestId: 'request' },
    ] },
    followUpState: { appliedRecords: [{ taskId: 'task', requestId: 'request', prompt: 'p', receiveId: 'c' }] },
    rpcOrphans: [{ taskId: 'task', requestId: 'rpc' }],
    handler: {},
  })
  const report = coordinator.buildReport()
  assert.equal(report.summary.total, 1)
  assert.equal(report.summary.rpc, 1)
  assert.equal(report.summary.replayable, 1)
})
