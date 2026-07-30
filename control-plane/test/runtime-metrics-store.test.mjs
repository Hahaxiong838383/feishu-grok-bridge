import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createRuntimeMetricsStore, sanitizeReport } from '../lib/runtime-metrics-store.mjs'

const report = (at, patch = {}) => ({
  schemaVersion: 1,
  collectedAt: new Date(at).toISOString(),
  host: {
    cpuCount: 4, cpuPercent: 20, load1Percent: 25,
    memoryUsedPercent: 40, diskUsedPercent: 50,
    totalMemoryBytes: 100, usedMemoryBytes: 40,
    diskTotalBytes: 100, diskUsedBytes: 50,
    ...patch.host,
  },
  platform: {
    bridgeConnected: true, runnerWorkerConnected: true,
    botsTotal: 9, botsConnected: 9, botsDegraded: 0,
    activeTasks: 0, waitingTasks: 0, queueDepth: 0,
    ...patch.platform,
  },
})

test('一分钟内替换样本并计算 24 小时峰值', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runtime-'))
  let now = Date.parse('2026-07-29T10:00:00Z')
  const store = createRuntimeMetricsStore(path.join(dir, 'runtime.json'), { now: () => now })
  await store.load()
  await store.ingest(report(now, { host: { memoryUsedPercent: 60 } }))
  now += 30_000
  await store.ingest(report(now, { host: { memoryUsedPercent: 70 } }))
  now += 60_000
  await store.ingest(report(now, { host: { memoryUsedPercent: 65 } }))
  const view = store.view()
  assert.equal(view.sampleCount, 2)
  assert.equal(view.peaks.memoryUsedPercent, 70)
  assert.equal(view.capacity.level, 'healthy')
})

test('断连、资源高位和积压会暂停扩容', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runtime-'))
  const now = Date.parse('2026-07-29T10:00:00Z')
  const store = createRuntimeMetricsStore(path.join(dir, 'runtime.json'), { now: () => now })
  await store.load()
  await store.ingest(report(now, {
    host: { memoryUsedPercent: 92 },
    platform: { runnerWorkerConnected: false, waitingTasks: 2, outboxPending: 1 },
  }))
  const view = store.view()
  assert.equal(view.capacity.level, 'critical')
  assert.equal(view.capacity.nextBatchBots, 0)
  assert.match(view.capacity.reasons.join('；'), /内存|Runner Worker|等待|送达/)
})

test('控制面二次白名单过滤未知字段和敏感标识', () => {
  const cleaned = sanitizeReport({
    collectedAt: '2026-07-29T10:00:00Z',
    host: { cpuCount: 2, command: 'node --token=secret' },
    platform: { bridgeConnected: true, appId: 'cli_secret', uid: 'private' },
  }, '2026-07-29T10:00:01Z')
  assert.doesNotMatch(JSON.stringify(cleaned), /secret|private|command|appId|uid/)
})
