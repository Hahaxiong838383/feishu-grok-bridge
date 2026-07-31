import test from 'node:test'
import assert from 'node:assert/strict'

import { createSystemMetricsCollector, platformSummary } from '../lib/system-metrics.mjs'

test('指标报告只保留聚合值，不带 appId、uid 或进程参数', async () => {
  let cpu = 0
  let at = 1_000
  const collector = createSystemMetricsCollector({
    root: '/srv/app',
    now: () => at,
    osApi: {
      cpus: () => [{}, {}],
      totalmem: () => 1000,
      freemem: () => 250,
      loadavg: () => [1, 0.5, 0.25],
      uptime: () => 99,
    },
    fsApi: {
      readFile: async () => `cpu  ${cpu} 0 ${cpu} ${100 + cpu} 0 0 0 0\n`,
      statfs: async () => ({ bsize: 10, blocks: 100, bavail: 30 }),
    },
    processApi: {
      cpuUsage: () => ({ user: cpu * 1000, system: 0 }),
      memoryUsage: () => ({ rss: 200, heapUsed: 100 }),
    },
  })
  await collector.sample({ apps: { cli_secret: { uid: 'private', connected: true } } })
  cpu = 20
  at = 2_000
  const report = await collector.sample({
    connected: true,
    executionSite: 'mini',
    version: '022618c26352',
    deploy: { commit: '022618c26352066a74f3dccd6f05ce24494d6a76', dirty: false, deployedAt: '2026-07-31T08:42:08.801Z' },
    appCount: 1,
    apps: { cli_secret: { uid: 'private', executionSite: 'mini', connected: true } },
    runnerWorker: { connected: true, active: 1 },
  })
  assert.equal(report.host.memoryUsedPercent, 75)
  assert.equal(report.host.diskUsedPercent, 70)
  assert.equal(report.host.load1Percent, 50)
  assert.equal(report.platform.botsConnected, 1)
  assert.equal(report.platform.activeTasks, 1)
  assert.deepEqual(report.site, {
    executionSite: 'mini',
    version: '022618c26352',
    commit: '022618c26352066a74f3dccd6f05ce24494d6a76',
    dirty: false,
    deployedAt: '2026-07-31T08:42:08.801Z',
  })
  assert.doesNotMatch(JSON.stringify(report), /cli_secret|private/)
})

test('平台摘要合并 Bridge、Runner、队列和送达状态', () => {
  assert.deepEqual(platformSummary({
    connected: true,
    appCount: 3,
    apps: { a: { connected: true }, b: { connected: false }, c: { connected: true } },
    workConcurrency: { active: 2, waiting: 4 },
    runnerWorker: { connected: true, active: 1, children: 2, leases: 2 },
    runnerRpc: { running: 2, inflight: 1, orphaned: 0 },
    deliveryOutbox: { pending: 1, retrying: 2 },
    orphanRecovery: { total: 3 },
  }), {
    bridgeConnected: true,
    behaviorContractVersion: '',
    botsTotal: 3,
    botsConnected: 2,
    botsDegraded: 1,
    activeTasks: 2,
    waitingTasks: 4,
    queueDepth: 0,
    maxParallel: 0,
    runnerWorkerConnected: true,
    runnerChildren: 2,
    runnerLeases: 2,
    rpcRunning: 2,
    rpcInflight: 1,
    rpcOrphaned: 0,
    outboxPending: 3,
    orphanedTasks: 3,
  })
})
