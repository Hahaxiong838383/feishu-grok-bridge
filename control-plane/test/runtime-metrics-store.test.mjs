import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createRuntimeMetricsStore, sanitizeReport, summarizeRuntimeStatus } from '../lib/runtime-metrics-store.mjs'

const report = (at, patch = {}) => ({
  schemaVersion: 1,
  collectedAt: new Date(at).toISOString(),
  site: { executionSite: patch.site || 'dev198', version: patch.version || '08074df', commit: patch.commit || '' },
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

test('Mini 与 dev198 按站点独立保存样本、峰值和版本', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runtime-sites-'))
  let now = Date.parse('2026-07-31T10:00:00Z')
  const store = createRuntimeMetricsStore(path.join(dir, 'runtime.json'), { now: () => now })
  await store.load()
  await store.ingest(report(now, { site: 'dev198', version: '08074df', host: { memoryUsedPercent: 60 } }))
  now += 60_000
  await store.ingest(report(now, { site: 'mini', version: '022618c', host: { memoryUsedPercent: 35 }, platform: { botsTotal: 1, botsConnected: 1 } }))
  const view = store.view()
  assert.deepEqual(view.siteOrder, ['dev198', 'mini'])
  assert.equal(view.sites.dev198.latest.site.version, '08074df')
  assert.equal(view.sites.mini.latest.site.version, '022618c')
  assert.equal(view.sites.dev198.peaks.memoryUsedPercent, 60)
  assert.equal(view.sites.mini.peaks.memoryUsedPercent, 35)
  assert.deepEqual(view.summary, { sitesTotal: 2, sitesStale: 0, botsConnected: 10, botsTotal: 10 })
})

test('旧单站 runtime 文件自动迁移到 dev198，不丢样本', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runtime-legacy-'))
  const file = path.join(dir, 'runtime.json')
  const now = Date.parse('2026-07-31T10:00:00Z')
  const legacy = report(now, { site: undefined })
  delete legacy.site
  await fs.writeFile(file, `${JSON.stringify({ latest: legacy, samples: [legacy] })}\n`)
  const store = createRuntimeMetricsStore(file, { now: () => now })
  const view = await store.load()
  assert.equal(view.sites.dev198.sampleCount, 1)
  assert.equal(view.sites.dev198.latest.site.executionSite, 'dev198')
})

test('预期站点未上报时明确标记等待，不能被另一站点健康状态掩盖', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runtime-expected-'))
  const now = Date.parse('2026-07-31T10:00:00Z')
  const store = createRuntimeMetricsStore(path.join(dir, 'runtime.json'), {
    now: () => now,
    expectedSites: ['dev198', 'mini'],
  })
  await store.load()
  await store.ingest(report(now, { site: 'dev198' }))
  const view = store.view()
  assert.equal(view.sites.mini.latest, null)
  assert.equal(view.sites.mini.capacity.level, 'unknown')
  assert.equal(view.summary.sitesStale, 1)
  assert.equal(view.capacity.level, 'unknown')
})

test('加载多站点文件时以外层站点键为准，不能被嵌套 executionSite 篡改', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runtime-site-key-'))
  const file = path.join(dir, 'runtime.json')
  const now = Date.parse('2026-07-31T10:00:00Z')
  const mismatched = report(now, { site: 'dev198', version: 'mini-build' })
  await fs.writeFile(file, `${JSON.stringify({
    schemaVersion: 2,
    sites: { mini: { latest: mismatched, samples: [mismatched] } },
  })}\n`)
  const store = createRuntimeMetricsStore(file, { now: () => now, expectedSites: ['dev198', 'mini'] })
  const view = await store.load()
  assert.equal(view.sites.mini.latest.site.executionSite, 'mini')
  assert.equal(view.sites.mini.sampleCount, 1)
  assert.equal(view.sites.dev198.latest, null)
})

test('Base Intake 只拿到脱敏运行真值，不含主机路径或用户标识', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runtime-status-'))
  const now = Date.parse('2026-08-03T10:00:00Z')
  const store = createRuntimeMetricsStore(path.join(dir, 'runtime.json'), { now: () => now })
  await store.load()
  await store.ingest(report(now, {
    site: 'dev198',
    platform: { activeTasks: 2, waitingTasks: 1, queueDepth: 3, outboxPending: 1 },
  }))
  const status = summarizeRuntimeStatus(store.view(), {
    controlVersion: 'v1.39.3',
    generatedAt: '2026-08-03T10:00:01Z',
  })
  assert.equal(status.controlVersion, 'v1.39.3')
  assert.deepEqual(status.summary, {
    botsConnected: 9,
    botsTotal: 9,
    activeTasks: 2,
    waitingTasks: 1,
    queueDepth: 3,
    outboxPending: 1,
  })
  assert.equal(status.sites[0].executionSite, 'dev198')
  assert.doesNotMatch(JSON.stringify(status), /\/home\/|\/Users\/|cli_|ou_|\bu-/)
})
