import fs from 'node:fs/promises'
import path from 'node:path'

const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0))
const SAFE_SITE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/
const SITE_PRIORITY = new Map([['dev198', 0], ['mini', 1]])
const iso = (value) => {
  const date = new Date(value || '')
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}
const siteName = (value, fallback = 'dev198') => {
  const candidate = String(value || '').trim()
  if (SAFE_SITE.test(candidate)) return candidate
  return SAFE_SITE.test(fallback) ? fallback : 'unknown'
}

function sanitizeReport(input = {}, receivedAt = new Date().toISOString(), { fallbackSite = 'dev198' } = {}) {
  const host = input.host || {}
  const platform = input.platform || {}
  const site = input.site || {}
  const commit = /^[a-f0-9]{7,64}$/i.test(String(site.commit || '')) ? String(site.commit).toLowerCase() : ''
  return {
    schemaVersion: 1,
    collectedAt: iso(input.collectedAt) || receivedAt,
    receivedAt,
    site: {
      executionSite: siteName(site.executionSite, fallbackSite),
      version: String(site.version || '').slice(0, 80),
      commit,
      dirty: site.dirty === true,
      deployedAt: iso(site.deployedAt),
    },
    host: {
      cpuCount: clamp(host.cpuCount, 1, 4096),
      cpuPercent: host.cpuPercent == null ? null : clamp(host.cpuPercent, 0, 100),
      load1: clamp(host.load1, 0, 100000),
      load5: clamp(host.load5, 0, 100000),
      load15: clamp(host.load15, 0, 100000),
      load1Percent: clamp(host.load1Percent, 0, 1000),
      totalMemoryBytes: clamp(host.totalMemoryBytes, 0, Number.MAX_SAFE_INTEGER),
      usedMemoryBytes: clamp(host.usedMemoryBytes, 0, Number.MAX_SAFE_INTEGER),
      memoryUsedPercent: clamp(host.memoryUsedPercent, 0, 100),
      diskTotalBytes: clamp(host.diskTotalBytes, 0, Number.MAX_SAFE_INTEGER),
      diskUsedBytes: clamp(host.diskUsedBytes, 0, Number.MAX_SAFE_INTEGER),
      diskUsedPercent: clamp(host.diskUsedPercent, 0, 100),
      bridgeRssBytes: clamp(host.bridgeRssBytes, 0, Number.MAX_SAFE_INTEGER),
      bridgeHeapUsedBytes: clamp(host.bridgeHeapUsedBytes, 0, Number.MAX_SAFE_INTEGER),
      bridgeCpuPercent: host.bridgeCpuPercent == null ? null : clamp(host.bridgeCpuPercent, 0, 100),
      uptimeSec: clamp(host.uptimeSec, 0, 10 ** 9),
    },
    platform: {
      bridgeConnected: platform.bridgeConnected === true,
      behaviorContractVersion: String(platform.behaviorContractVersion || '').slice(0, 40),
      botsTotal: clamp(platform.botsTotal, 0, 10000),
      botsConnected: clamp(platform.botsConnected, 0, 10000),
      botsDegraded: clamp(platform.botsDegraded, 0, 10000),
      activeTasks: clamp(platform.activeTasks, 0, 10000),
      waitingTasks: clamp(platform.waitingTasks, 0, 10000),
      queueDepth: clamp(platform.queueDepth, 0, 10000),
      maxParallel: clamp(platform.maxParallel, 0, 10000),
      runnerWorkerConnected: platform.runnerWorkerConnected === true,
      runnerChildren: clamp(platform.runnerChildren, 0, 10000),
      runnerLeases: clamp(platform.runnerLeases, 0, 10000),
      rpcRunning: clamp(platform.rpcRunning, 0, 10000),
      rpcInflight: clamp(platform.rpcInflight, 0, 10000),
      rpcOrphaned: clamp(platform.rpcOrphaned, 0, 10000),
      outboxPending: clamp(platform.outboxPending, 0, 10000),
      orphanedTasks: clamp(platform.orphanedTasks, 0, 10000),
    },
  }
}

function peaks(samples = []) {
  const max = (read) => samples.reduce((value, sample) => Math.max(value, read(sample) || 0), 0)
  return {
    cpuPercent: max((sample) => sample.host.cpuPercent),
    load1Percent: max((sample) => sample.host.load1Percent),
    memoryUsedPercent: max((sample) => sample.host.memoryUsedPercent),
    diskUsedPercent: max((sample) => sample.host.diskUsedPercent),
    bridgeRssBytes: max((sample) => sample.host.bridgeRssBytes),
    activeTasks: max((sample) => sample.platform.activeTasks),
    waitingTasks: max((sample) => sample.platform.waitingTasks),
    queueDepth: max((sample) => sample.platform.queueDepth),
  }
}

function capacity(latest, peak, stale, label = '执行站点') {
  if (!latest) {
    return { level: 'unknown', label: '等待数据', reasons: [`${label}尚未上报性能数据`], nextBatchBots: 0, perUserBotGuide: 1 }
  }
  const reasons = []
  let score = 0
  const host = latest.host
  const platform = latest.platform
  const memory = Math.max(host.memoryUsedPercent, peak.memoryUsedPercent)
  const disk = Math.max(host.diskUsedPercent, peak.diskUsedPercent)
  const cpu = Math.max(host.cpuPercent || 0, peak.cpuPercent || 0)
  const load = Math.max(host.load1Percent, peak.load1Percent)
  if (stale) { score = 2; reasons.push('数据超过 2 分钟未更新') }
  if (!platform.bridgeConnected) { score = 2; reasons.push('Bridge 未全部连接') }
  if (!platform.runnerWorkerConnected) { score = 2; reasons.push('Runner Worker 未连接') }
  if (memory >= 90) { score = 2; reasons.push('内存已进入高风险区') }
  else if (memory >= 75) { score = Math.max(score, 1); reasons.push('内存余量需要关注') }
  if (disk >= 90) { score = 2; reasons.push('磁盘已进入高风险区') }
  else if (disk >= 80) { score = Math.max(score, 1); reasons.push('磁盘余量需要关注') }
  if (cpu >= 95 || load >= 100) { score = 2; reasons.push('CPU 或系统负载接近满载') }
  else if (cpu >= 80 || load >= 75) { score = Math.max(score, 1); reasons.push('CPU 或系统负载偏高') }
  if (platform.waitingTasks > 0 || platform.queueDepth > 0) {
    score = Math.max(score, 1)
    reasons.push('已有任务等待或排队')
  }
  if (platform.rpcOrphaned > 0 || platform.orphanedTasks > 0 || platform.outboxPending > 0) {
    score = 2
    reasons.push('存在未收口任务或待送达结果')
  }
  if (!reasons.length) reasons.push('当前资源与任务队列均在安全区间')
  if (score === 2) return { level: 'critical', label: '暂停扩容', reasons, nextBatchBots: 0, perUserBotGuide: 1 }
  if (score === 1) return { level: 'attention', label: '小步扩容', reasons, nextBatchBots: 1, perUserBotGuide: 2 }
  return { level: 'healthy', label: '余量充足', reasons, nextBatchBots: 3, perUserBotGuide: 3 }
}

const capacityRank = { healthy: 1, attention: 2, critical: 3, unknown: 4 }
const sortSites = (a, b) => (SITE_PRIORITY.get(a) ?? 100) - (SITE_PRIORITY.get(b) ?? 100) || a.localeCompare(b)

export function createRuntimeMetricsStore(file, { now = () => Date.now(), windowHours = 24, expectedSites = [] } = {}) {
  let state = { sites: {} }
  let writeChain = Promise.resolve()

  async function load() {
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
      if (parsed?.sites && typeof parsed.sites === 'object') {
        for (const [rawName, rawSite] of Object.entries(parsed.sites)) {
          const name = siteName(rawName)
          const latest = rawSite?.latest
            ? sanitizeReport({ ...rawSite.latest, site: { ...(rawSite.latest.site || {}), executionSite: name } }, rawSite.latest.receivedAt, { fallbackSite: name })
            : null
          const samples = Array.isArray(rawSite?.samples)
            ? rawSite.samples
              .map((sample) => sanitizeReport({ ...sample, site: { ...(sample.site || {}), executionSite: name } }, sample.receivedAt, { fallbackSite: name }))
              .filter((sample) => sample.collectedAt)
            : []
          state.sites[name] = { latest, samples }
        }
      } else {
        const latest = parsed?.latest ? sanitizeReport(parsed.latest, parsed.latest.receivedAt, { fallbackSite: 'dev198' }) : null
        const samples = Array.isArray(parsed?.samples)
          ? parsed.samples.map((sample) => sanitizeReport(sample, sample.receivedAt, { fallbackSite: 'dev198' })).filter((sample) => sample.collectedAt)
          : []
        if (latest || samples.length) state.sites.dev198 = { latest, samples }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    return view()
  }

  async function persist() {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp.${process.pid}`
    await fs.writeFile(tmp, `${JSON.stringify({ schemaVersion: 2, sites: state.sites })}\n`, { mode: 0o600 })
    await fs.rename(tmp, file)
  }

  async function ingest(input) {
    if (Number(input?.schemaVersion) !== 1) throw new Error('unsupported runtime metrics schema')
    const receivedAt = new Date(now()).toISOString()
    const report = sanitizeReport(input, receivedAt)
    const name = report.site.executionSite
    const current = state.sites[name] || { latest: null, samples: [] }
    const cutoff = now() - windowHours * 60 * 60 * 1000
    const minute = Math.floor(new Date(report.collectedAt).getTime() / 60_000)
    const samples = current.samples.filter((sample) => new Date(sample.collectedAt).getTime() >= cutoff)
    const last = samples.at(-1)
    if (last && Math.floor(new Date(last.collectedAt).getTime() / 60_000) === minute) samples[samples.length - 1] = report
    else samples.push(report)
    state.sites[name] = { latest: report, samples }
    writeChain = writeChain.then(persist, persist)
    await writeChain
    return view()
  }

  function viewSite(name, current) {
    const latest = current?.latest || null
    const peak = peaks(current?.samples || [])
    const ageMs = latest ? Math.max(0, now() - new Date(latest.receivedAt).getTime()) : null
    const stale = ageMs == null || ageMs > 120_000
    return {
      latest,
      peaks: peak,
      sampleCount: current?.samples?.length || 0,
      windowHours,
      ageMs,
      stale,
      capacity: capacity(latest, peak, stale, name),
    }
  }

  function view() {
    const sites = {}
    const names = [...new Set([...expectedSites.map((name) => siteName(name)), ...Object.keys(state.sites)])].sort(sortSites)
    for (const name of names) sites[name] = viewSite(name, state.sites[name])
    const entries = Object.entries(sites)
    const selected = sites.dev198 || sites.mini || entries[0]?.[1] || viewSite('执行站点', null)
    const worst = entries.reduce(
      (value, [, item]) => !value || capacityRank[item.capacity.level] > capacityRank[value.level] ? item.capacity : value,
      null,
    ) || { level: 'unknown', label: '等待数据', reasons: ['执行站点尚未上报性能数据'], nextBatchBots: 0, perUserBotGuide: 1 }
    return {
      sites,
      siteOrder: Object.keys(sites),
      summary: {
        sitesTotal: entries.length,
        sitesStale: entries.filter(([, item]) => item.stale).length,
        botsConnected: entries.reduce((sum, [, item]) => sum + Number(item.latest?.platform?.botsConnected || 0), 0),
        botsTotal: entries.reduce((sum, [, item]) => sum + Number(item.latest?.platform?.botsTotal || 0), 0),
      },
      latest: selected.latest,
      peaks: selected.peaks,
      sampleCount: entries.reduce((sum, [, item]) => sum + item.sampleCount, 0),
      windowHours,
      ageMs: selected.ageMs,
      stale: entries.length === 0 || entries.some(([, item]) => item.stale),
      capacity: worst,
    }
  }

  return { load, ingest, view }
}

export function summarizeRuntimeStatus(view, { controlVersion = '', generatedAt = new Date().toISOString() } = {}) {
  const sites = Object.entries(view?.sites || {}).map(([executionSite, item]) => ({
    executionSite,
    siteVersion: String(item?.latest?.site?.version || '').slice(0, 80),
    behaviorContractVersion: String(item?.latest?.platform?.behaviorContractVersion || '').slice(0, 40),
    botsConnected: Number(item?.latest?.platform?.botsConnected || 0),
    botsTotal: Number(item?.latest?.platform?.botsTotal || 0),
    activeTasks: Number(item?.latest?.platform?.activeTasks || 0),
    waitingTasks: Number(item?.latest?.platform?.waitingTasks || 0),
    queueDepth: Number(item?.latest?.platform?.queueDepth || 0),
    outboxPending: Number(item?.latest?.platform?.outboxPending || 0),
    stale: item?.stale !== false,
  }))
  const sum = (key) => sites.reduce((total, site) => total + Number(site[key] || 0), 0)
  return {
    schemaVersion: 1,
    generatedAt: new Date(generatedAt).toISOString(),
    controlVersion: String(controlVersion || '').slice(0, 40),
    fresh: sites.length > 0 && sites.every((site) => !site.stale),
    summary: {
      botsConnected: sum('botsConnected'),
      botsTotal: sum('botsTotal'),
      activeTasks: sum('activeTasks'),
      waitingTasks: sum('waitingTasks'),
      queueDepth: sum('queueDepth'),
      outboxPending: sum('outboxPending'),
    },
    sites,
  }
}

export { capacity, sanitizeReport }
