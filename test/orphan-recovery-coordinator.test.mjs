import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

import { createControlClient } from '../lib/control-client.mjs'
import { createOrphanRecoveryCoordinator } from '../lib/orphan-recovery-coordinator.mjs'

const bridgeUrl = new URL('../bridge.mjs', import.meta.url)

test('控制面客户端给恢复报告、拉取和回执都绑定 executionSite', async () => {
  const previousFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method, body: options.body ? JSON.parse(options.body) : null })
    return { ok: true, json: async () => ({ ok: true, ops: [] }) }
  }
  try {
    const client = createControlClient({ baseUrl: 'https://control.example', token: 'test-token', site: 'mini' })
    await client.pushOrphanReport({ summary: { total: 0 } })
    await client.fetchOrphanOps()
    await client.reportOrphanOpResults([{ opId: 'op-1', ok: true }])
  } finally {
    globalThis.fetch = previousFetch
  }
  assert.equal(calls[0].body.site, 'mini')
  assert.match(calls[1].url, /\/internal\/orphan-ops\?site=mini$/)
  assert.equal(calls[2].body.site, 'mini')
})

test('coordinator 上报脱敏任务摘要和显示名，并把确认重跑交给原 App handler', async () => {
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
    userName: '测试用户',
    botName: '测试用户 Bot',
    plan: { actions: [{ type: 'orphaned_compute', taskId: 'task-1', status: 'running' }] },
    followUpState: { appliedRecords: [{ requestId: 'task-1', taskId: 'task-1', prompt: 'https://example.com/callback?code=oauth-code&state=oauth-state 查询本周绩效 token=top-secret Authorization: Bearer TK-exec-0099', receiveId: 'private chat' }] },
    handler: {
      probe: async () => ({ ok: true }),
      rerun: async (item) => ({ ok: Boolean(item.replayRecord.prompt), code: 'RERUN_DELIVERED' }),
      resolve: async () => ({ ok: true }),
    },
  })
  await coordinator.publish({ workerConnected: true })
  assert.equal(report.summary.replayable, 1)
  assert.equal(report.orphans[0].userName, '测试用户')
  assert.equal(report.orphans[0].botName, '测试用户 Bot')
  // Bearer 那段是回归锚：旧正则只吃掉 "Bearer" 这个词，真 token 会留在摘要里
  assert.equal(report.orphans[0].taskSummary, '[URL已脱敏] 查询本周绩效 token=[已脱敏] Authorization=[已脱敏]')
  assert.ok(report.orphans[0].taskAt)
  assert.doesNotMatch(JSON.stringify(report), /private-app-id|private-scope|private chat|task-1|top-secret|oauth-code|oauth-state|TK-exec-0099/)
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

test('纯 compute orphan 终态操作会把原始 identity 透传给 App handler', async () => {
  let report
  let resolvedItem
  const controlClient = {
    enabled: true,
    pushOrphanReport: async (value) => { report = value },
    fetchOrphanOps: async () => ({
      ops: [{ opId: 'cancel-compute', orphanId: report.orphans[0].orphanId, action: 'cancel' }],
    }),
    reportOrphanOpResults: async () => {},
  }
  const coordinator = createOrphanRecoveryCoordinator({ controlClient })
  coordinator.updateApp({
    appKey: 'app',
    scope: 'scope',
    engine: 'grok',
    plan: { actions: [{ type: 'orphaned_compute', taskId: 'task-compute-only', status: 'running' }] },
    handler: {
      probe: async () => ({ ok: true }),
      rerun: async () => ({ ok: true }),
      resolve: async (item) => {
        resolvedItem = item
        return { ok: true, code: 'ORPHAN_CANCELLED' }
      },
    },
  })
  await coordinator.publish()
  const [result] = await coordinator.processOps()
  assert.equal(result.ok, true)
  assert.equal(resolvedItem.identity, 'task-compute-only')
  assert.equal(resolvedItem.replayRecord, null)
  assert.equal(resolvedItem.rpcRecord, null)
})

test('Bridge 取消纯 compute orphan 时用 identity 写回原任务终态', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  assert.match(source, /resolve: async \(\{ replayRecord, rpcRecord, identity \}, action\) =>/)
  assert.match(source, /replayRecord\?\.taskId \|\| rpcRecord\?\.taskId \|\| identity \|\| ''/)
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

test('已 ACK 的 RPC orphan 可使用私有 RPC 胶囊恢复，公开报告不泄露会话标识', async () => {
  let report
  let rerunRecord
  const controlClient = {
    enabled: true,
    pushOrphanReport: async (value) => { report = value },
    fetchOrphanOps: async () => ({ ops: [{ opId: 'rpc-rerun', orphanId: report.orphans[0].orphanId, action: 'rerun' }] }),
    reportOrphanOpResults: async () => {},
  }
  const coordinator = createOrphanRecoveryCoordinator({ controlClient })
  coordinator.updateApp({
    appKey: 'private-app',
    scope: 'private-scope',
    engine: 'grok',
    userName: '陈川',
    botName: '产品专家',
    plan: { actions: [] },
    rpcOrphans: [{
      taskId: 'task-rpc',
      requestId: 'request-rpc',
      taskSummary: '读取需求表',
      replayRecord: {
        taskId: 'task-rpc',
        requestId: 'request-rpc',
        prompt: '读取需求表',
        receiveId: 'private-chat',
        sessionKey: 'private-session',
        taskMode: 'full',
        engine: 'grok',
      },
    }],
    handler: {
      probe: async () => ({ ok: true }),
      rerun: async ({ replayRecord }) => {
        rerunRecord = replayRecord
        return { ok: true, code: 'RERUN_DELIVERED' }
      },
      resolve: async () => ({ ok: true }),
    },
  })
  await coordinator.publish()
  assert.equal(report.summary.replayable, 1)
  assert.equal(report.orphans[0].botName, '产品专家')
  assert.doesNotMatch(JSON.stringify(report), /private-chat|private-session|private-app|private-scope/)
  const [result] = await coordinator.processOps()
  assert.equal(result.ok, true)
  assert.equal(rerunRecord.receiveId, 'private-chat')
})

test('多个恢复重跑并发进入真实 Runner，不被控制面循环串行阻塞', async () => {
  let report
  let started = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const controlClient = {
    enabled: true,
    pushOrphanReport: async (value) => { report = value },
    fetchOrphanOps: async () => ({
      ops: report.orphans.map((orphan, index) => ({ opId: `op-${index}`, orphanId: orphan.orphanId, action: 'rerun' })),
    }),
    reportOrphanOpResults: async () => {},
  }
  const coordinator = createOrphanRecoveryCoordinator({ controlClient })
  coordinator.updateApp({
    appKey: 'app', scope: 'scope', engine: 'grok', plan: { actions: [] },
    rpcOrphans: ['a', 'b'].map((taskId) => ({
      taskId,
      requestId: `request-${taskId}`,
      replayRecord: { taskId, prompt: `任务-${taskId}`, receiveId: 'chat' },
    })),
    handler: {
      probe: async () => ({ ok: true }),
      rerun: async () => {
        started += 1
        if (started === 2) release()
        await gate
        return { ok: true, code: 'RERUN_DELIVERED' }
      },
      resolve: async () => ({ ok: true }),
    },
  })
  await coordinator.publish()
  const results = await coordinator.processOps()
  assert.equal(started, 2)
  assert.equal(results.length, 2)
  assert.ok(results.every((result) => result.ok))
})

test('存活判据：worker 侧还在跑的条目标 live=true，且重跑被执行面拒绝', async () => {
  // 2026-09-11 实撞：恢复页把「正在跑的任务」和「卡住的孤儿」混在一起列，
  // 川哥点了重跑 → 同一件事跑两遍。判据必须落在 worker 侧的派发登记上。
  let reran = 0
  let ops = []
  const results = []
  const coordinator = createOrphanRecoveryCoordinator({
    controlClient: {
      enabled: true,
      pushOrphanReport: async () => ({ ok: true }),
      fetchOrphanOps: async () => ({ ops }),
      reportOrphanOpResults: async (r) => {
        results.push(...r)
        return { ok: true }
      },
    },
    now: () => 1_000_000,
  })
  coordinator.updateApp({
    appKey: 'app-live',
    scope: 'scope-live',
    engine: 'grok',
    userName: '甲',
    botName: '甲的助手',
    plan: { actions: [{ type: 'orphaned_compute', taskId: 'task-live', status: 'running' }] },
    followUpState: { appliedRecords: [{ requestId: 'task-live', taskId: 'task-live', prompt: '原话', receiveId: 'oc_x' }] },
    handler: {
      probe: async () => ({ ok: true }),
      rerun: async () => {
        reran += 1
        return { ok: true }
      },
      resolve: async () => ({ ok: true }),
    },
  })
  const live = new Set(['task-live'])
  const report = coordinator.buildReport({ workerConnected: true, liveTaskIds: live })
  assert.equal(report.orphans.length, 1)
  assert.equal(report.orphans[0].live, true)
  assert.equal(report.summary.live, 1)

  ops = [{ opId: 'op-live', orphanId: report.orphans[0].orphanId, action: 'rerun' }]
  const r1 = await coordinator.processOps({ liveTaskIds: live })
  assert.equal(reran, 0, '活任务不得被重跑')
  assert.equal(r1[0].ok, false)
  assert.equal(r1[0].code, 'ORPHAN_STILL_RUNNING')

  // 负锚：任务结束后同一条允许重跑
  ops = [{ opId: 'op-dead', orphanId: report.orphans[0].orphanId, action: 'rerun' }]
  const r2 = await coordinator.processOps({ liveTaskIds: new Set() })
  assert.equal(r2[0].ok, true)
  assert.equal(reran, 1)
})

test('执行面没给存活信号时按「未知」处理，不默认成死的', () => {
  const coordinator = createOrphanRecoveryCoordinator({ controlClient: { enabled: false }, now: () => 1 })
  coordinator.updateApp({
    appKey: 'a',
    scope: 'a:u',
    engine: 'grok',
    userName: 'x',
    botName: 'y',
    plan: { actions: [{ type: 'orphaned_compute', taskId: 't1', status: 'running' }] },
    followUpState: { appliedRecords: [] },
    handler: { probe: async () => ({}), rerun: async () => ({}), resolve: async () => ({}) },
  })
  const report = coordinator.buildReport({})
  assert.equal(report.orphans[0].live, null, '未知必须是 null，不能是 false')
  assert.equal(report.summary.liveUnknown, 1)
  assert.equal(report.summary.live, 0)
})

test('healthz 的 snapshot 不带 context，也要沿用上一轮已知的存活集合（别自己说谎）', () => {
  const coordinator = createOrphanRecoveryCoordinator({ controlClient: { enabled: false }, now: () => 1 })
  coordinator.updateApp({
    appKey: 'a',
    scope: 'a:u',
    engine: 'grok',
    userName: 'x',
    botName: 'y',
    plan: { actions: [{ type: 'orphaned_compute', taskId: 't-live', status: 'running' }] },
    followUpState: { appliedRecords: [] },
    handler: { probe: async () => ({}), rerun: async () => ({}), resolve: async () => ({}) },
  })
  assert.equal(coordinator.buildReport({}).orphans[0].live, null, '一次都没拿到过真值时才是未知')
  coordinator.buildReport({ liveTaskIds: new Set(['t-live']) })
  const viaSnapshot = coordinator.snapshot()
  assert.equal(viaSnapshot.live, 1, 'snapshot 应沿用上一轮真值')
  assert.equal(viaSnapshot.liveUnknown, 0)
  coordinator.buildReport({ liveTaskIds: new Set() })
  assert.equal(coordinator.snapshot().live, 0, '任务结束后 snapshot 也要跟着变')
})
