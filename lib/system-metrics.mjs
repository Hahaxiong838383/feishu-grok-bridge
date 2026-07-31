import fs from 'node:fs/promises'
import os from 'node:os'

const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0))
const pct = (used, total) => (total > 0 ? clamp((used / total) * 100, 0, 100) : 0)
const SAFE_SITE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/

function siteSummary(health = {}) {
  const apps = Object.values(health.apps || {})
  const appSites = [...new Set(apps.map((app) => String(app?.executionSite || '').trim()).filter(Boolean))]
  const requestedSite = String(health.executionSite || (appSites.length === 1 ? appSites[0] : '')).trim()
  const executionSite = SAFE_SITE.test(requestedSite) ? requestedSite : 'unknown'
  const deploy = health.deploy && typeof health.deploy === 'object' ? health.deploy : {}
  const commit = /^[a-f0-9]{7,64}$/i.test(String(deploy.commit || '')) ? String(deploy.commit).toLowerCase() : ''
  const deployedAt = Number.isNaN(new Date(deploy.deployedAt || '').getTime())
    ? ''
    : new Date(deploy.deployedAt).toISOString()
  return {
    executionSite,
    version: String(health.version || '').slice(0, 80),
    commit,
    dirty: deploy.dirty === true,
    deployedAt,
  }
}

function cpuTicks(line) {
  const values = String(line || '')
    .trim()
    .split(/\s+/)
    .slice(1)
    .map(Number)
  if (values.length < 4 || values.some((value) => !Number.isFinite(value))) return null
  const idle = values[3] + (values[4] || 0)
  return { idle, total: values.reduce((sum, value) => sum + value, 0) }
}

function platformSummary(health = {}) {
  const apps = Object.values(health.apps || {})
  const worker = health.runnerWorker || {}
  const work = health.workConcurrency || {}
  const rpc = health.runnerRpc || {}
  const outbox = health.deliveryOutbox || {}
  const recovery = health.orphanRecovery || {}
  return {
    bridgeConnected: health.connected === true,
    behaviorContractVersion: String(health.behaviorContractVersion || '').slice(0, 40),
    botsTotal: clamp(health.appCount ?? apps.length, 0, 10000),
    botsConnected: clamp(apps.filter((app) => app?.connected === true).length, 0, 10000),
    botsDegraded: clamp(apps.filter((app) => app?.connected !== true).length, 0, 10000),
    activeTasks: clamp(Math.max(work.active || 0, worker.active || 0), 0, 10000),
    waitingTasks: clamp(work.waiting || health.queueStats?.waiting || 0, 0, 10000),
    queueDepth: clamp(health.queueDepthTotal || health.queueStats?.totalDepth || 0, 0, 10000),
    maxParallel: clamp(health.maxParallel || work.max || 0, 0, 10000),
    runnerWorkerConnected: worker.connected === true,
    runnerChildren: clamp(worker.children || worker.remoteChildren || 0, 0, 10000),
    runnerLeases: clamp(worker.leases || 0, 0, 10000),
    rpcRunning: clamp(rpc.running || 0, 0, 10000),
    rpcInflight: clamp(rpc.inflight || 0, 0, 10000),
    rpcOrphaned: clamp(rpc.orphaned || 0, 0, 10000),
    outboxPending: clamp((outbox.pending || 0) + (outbox.retrying || 0), 0, 10000),
    orphanedTasks: clamp(recovery.total || 0, 0, 10000),
  }
}

export function createSystemMetricsCollector({
  root = process.cwd(),
  now = () => Date.now(),
  osApi = os,
  fsApi = fs,
  processApi = process,
} = {}) {
  let previousCpu = null
  let previousProcessCpu = null
  let previousAt = null

  return {
    async sample(health = {}) {
      const at = now()
      const cpuCount = Math.max(1, osApi.cpus()?.length || 1)
      let cpuPercent = null
      try {
        const line = (await fsApi.readFile('/proc/stat', 'utf8')).split('\n')[0]
        const current = cpuTicks(line)
        if (current && previousCpu && current.total > previousCpu.total) {
          const total = current.total - previousCpu.total
          const idle = current.idle - previousCpu.idle
          cpuPercent = clamp(((total - idle) / total) * 100, 0, 100)
        }
        previousCpu = current
      } catch {
        cpuPercent = null
      }

      let processCpuPercent = null
      const currentProcessCpu = processApi.cpuUsage()
      if (previousProcessCpu && previousAt != null && at > previousAt) {
        const delta =
          currentProcessCpu.user - previousProcessCpu.user +
          currentProcessCpu.system - previousProcessCpu.system
        processCpuPercent = clamp(delta / ((at - previousAt) * 1000 * cpuCount) * 100, 0, 100)
      }
      previousProcessCpu = currentProcessCpu
      previousAt = at

      const totalMemoryBytes = Math.max(0, Number(osApi.totalmem()) || 0)
      const freeMemoryBytes = Math.max(0, Number(osApi.freemem()) || 0)
      const usedMemoryBytes = Math.max(0, totalMemoryBytes - freeMemoryBytes)
      let disk = { totalBytes: 0, usedBytes: 0, usedPercent: 0 }
      try {
        const stat = await fsApi.statfs(root)
        const blockSize = Number(stat.bsize) || 0
        const totalBytes = Math.max(0, blockSize * (Number(stat.blocks) || 0))
        const availableBytes = Math.max(0, blockSize * (Number(stat.bavail) || 0))
        const usedBytes = Math.max(0, totalBytes - availableBytes)
        disk = { totalBytes, usedBytes, usedPercent: pct(usedBytes, totalBytes) }
      } catch {
        // A missing disk sample must not block the bridge or the rest of the report.
      }

      const load = osApi.loadavg().map((value) => clamp(value, 0, 100000))
      const memory = processApi.memoryUsage()
      return {
        schemaVersion: 1,
        collectedAt: new Date(at).toISOString(),
        host: {
          cpuCount,
          cpuPercent,
          load1: load[0] || 0,
          load5: load[1] || 0,
          load15: load[2] || 0,
          load1Percent: clamp(((load[0] || 0) / cpuCount) * 100, 0, 1000),
          totalMemoryBytes,
          usedMemoryBytes,
          memoryUsedPercent: pct(usedMemoryBytes, totalMemoryBytes),
          diskTotalBytes: disk.totalBytes,
          diskUsedBytes: disk.usedBytes,
          diskUsedPercent: disk.usedPercent,
          bridgeRssBytes: Math.max(0, Number(memory.rss) || 0),
          bridgeHeapUsedBytes: Math.max(0, Number(memory.heapUsed) || 0),
          bridgeCpuPercent: processCpuPercent,
          uptimeSec: Math.max(0, Number(osApi.uptime()) || 0),
        },
        site: siteSummary(health),
        platform: platformSummary(health),
      }
    },
  }
}

export { platformSummary, siteSummary }
