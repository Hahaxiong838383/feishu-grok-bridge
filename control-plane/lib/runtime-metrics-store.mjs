import fs from 'node:fs/promises'
import path from 'node:path'

const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0))
const iso = (value) => {
  const date = new Date(value || '')
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

const GATE_IDS = ['format', 'bypass', 'readback']

/**
 * 动作门统计的清洗。**必须显式接住**——本文件是严格白名单，
 * 不在这里列出的字段一律被静默丢弃（面板会永远空着且零报错）。
 * 门统计只有计数与百分比，没有 uid、没有命令内容，符合本报告"不含用户标识"的约定。
 */
function sanitizeGates(input) {
  if (!input || typeof input !== 'object') return null
  const src = input.gates && typeof input.gates === 'object' ? input.gates : {}
  const gates = {}
  for (const id of GATE_IDS) {
    const g = src[id] || {}
    const reasons = {}
    if (g.reasons && typeof g.reasons === 'object') {
      for (const [k, v] of Object.entries(g.reasons).slice(0, 12)) {
        reasons[String(k).slice(0, 40)] = clamp(v, 0, 10 ** 7)
      }
    }
    gates[id] = {
      triggered: clamp(g.triggered, 0, 10 ** 7),
      violations: clamp(g.violations, 0, 10 ** 7),
      bypassed: clamp(g.bypassed, 0, 10 ** 7),
      exempt: clamp(g.exempt, 0, 10 ** 7),
      allowed: clamp(g.allowed, 0, 10 ** 7),
      violationRate: g.violationRate == null ? null : clamp(g.violationRate, 0, 100),
      falseDenyRate: g.falseDenyRate == null ? null : clamp(g.falseDenyRate, 0, 100),
      reasons,
    }
  }
  return {
    ok: input.ok === true,
    mode: String(input.mode || 'audit').slice(0, 16),
    days: clamp(input.days, 0, 3650),
    tenantsSeen: clamp(input.tenantsSeen, 0, 10000),
    lastEventAt: iso(input.lastEventAt),
    gates,
  }
}

function sanitizeReport(input = {}, receivedAt = new Date().toISOString()) {
  const host = input.host || {}
  const platform = input.platform || {}
  return {
    schemaVersion: 1,
    collectedAt: iso(input.collectedAt) || receivedAt,
    receivedAt,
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
    gates: sanitizeGates(input.gates),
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

function capacity(latest, peak, stale) {
  if (!latest) {
    return { level: 'unknown', label: '等待数据', reasons: ['dev198 尚未上报性能数据'], nextBatchBots: 0, perUserBotGuide: 1 }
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

export function createRuntimeMetricsStore(file, { now = () => Date.now(), windowHours = 24 } = {}) {
  let state = { latest: null, samples: [] }
  let writeChain = Promise.resolve()

  async function load() {
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
      state.latest = parsed?.latest ? sanitizeReport(parsed.latest, parsed.latest.receivedAt) : null
      state.samples = Array.isArray(parsed?.samples)
        ? parsed.samples.map((sample) => sanitizeReport(sample, sample.receivedAt)).filter((sample) => sample.collectedAt)
        : []
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    return view()
  }

  async function persist() {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp.${process.pid}`
    await fs.writeFile(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 })
    await fs.rename(tmp, file)
  }

  async function ingest(input) {
    if (Number(input?.schemaVersion) !== 1) throw new Error('unsupported runtime metrics schema')
    const receivedAt = new Date(now()).toISOString()
    const report = sanitizeReport(input, receivedAt)
    const cutoff = now() - windowHours * 60 * 60 * 1000
    const minute = Math.floor(new Date(report.collectedAt).getTime() / 60_000)
    const samples = state.samples.filter((sample) => new Date(sample.collectedAt).getTime() >= cutoff)
    const last = samples.at(-1)
    if (last && Math.floor(new Date(last.collectedAt).getTime() / 60_000) === minute) samples[samples.length - 1] = report
    else samples.push(report)
    state = { latest: report, samples }
    writeChain = writeChain.then(persist, persist)
    await writeChain
    return view()
  }

  function view() {
    const latest = state.latest
    const peak = peaks(state.samples)
    const ageMs = latest ? Math.max(0, now() - new Date(latest.receivedAt).getTime()) : null
    const stale = ageMs == null || ageMs > 120_000
    return {
      latest,
      peaks: peak,
      sampleCount: state.samples.length,
      windowHours,
      ageMs,
      stale,
      capacity: capacity(latest, peak, stale),
    }
  }

  return { load, ingest, view }
}

export { capacity, sanitizeReport }
