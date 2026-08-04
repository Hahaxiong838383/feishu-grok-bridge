import crypto from 'node:crypto'

import { architectureRegistry } from './architecture-registry.mjs'
import { routeArchitectureEdges } from './architecture-routing.mjs'
import { PROVIDER_KEYS } from './providers.mjs'

const STATUS = new Set(['healthy', 'attention', 'critical', 'unknown', 'configured', 'experimental'])

function state(value, fallback = 'unknown') {
  const normalized = String(value || '').trim()
  return STATUS.has(normalized) ? normalized : fallback
}

function siteAssignments(users = []) {
  const result = {}
  for (const user of users) {
    if (!user?.active || !user?.appId) continue
    const site = String(user.executionSite || 'dev198').trim() || 'dev198'
    result[site] = (result[site] || 0) + 1
  }
  return result
}

function leaseCounts(leases = []) {
  const result = {}
  for (const lease of leases) {
    const site = String(lease?.site || '').trim()
    if (!site) continue
    result[site] = (result[site] || 0) + 1
  }
  return result
}

function subscriptionCounts(users = [], persons = []) {
  let bound = 0
  let needRebind = 0
  const countState = (state) => {
    if (!state || typeof state !== 'object') return
    if (state.bound === true) bound += 1
    if (state.needRebind === true) needRebind += 1
  }
  for (const person of persons) {
    for (const provider of PROVIDER_KEYS) countState(person?.subs?.[provider])
  }
  for (const user of users) {
    if (user?.personId) continue
    for (const provider of PROVIDER_KEYS) countState(user?.[provider])
  }
  return { bound, needRebind }
}

function siteStatus(siteView = {}) {
  if (!siteView.latest || siteView.stale !== false) return 'unknown'
  const platform = siteView.latest.platform || {}
  if (!platform.bridgeConnected || !platform.runnerWorkerConnected) return 'critical'
  if ((platform.botsDegraded || 0) > 0 || (platform.queueDepth || 0) > 0) return 'attention'
  return 'healthy'
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
}

function aggregateStatus(values, { empty = 'unknown', unknown = 'attention' } = {}) {
  if (!values.length) return empty
  if (values.includes('critical')) return 'critical'
  if (values.includes('attention')) return 'attention'
  if (values.includes('unknown')) return unknown
  return 'healthy'
}

function normalizeDrift(drift = {}) {
  const items = (Array.isArray(drift.items) ? drift.items : []).map((item) => ({
    id: String(item?.id || '').slice(0, 160),
    category: String(item?.category || 'unknown').slice(0, 40),
    severity: String(item?.severity || 'attention').slice(0, 24),
    title: String(item?.title || '').slice(0, 120),
    detail: String(item?.detail || '').slice(0, 280),
    source: String(item?.source || '').slice(0, 120),
  })).sort((a, b) => a.id.localeCompare(b.id))
  const summary = {
    total: items.length,
    critical: items.filter((item) => item.severity === 'critical').length,
    attention: items.filter((item) => item.severity === 'attention').length,
    info: items.filter((item) => item.severity === 'info').length,
  }
  return {
    status: summary.critical ? 'critical' : summary.attention ? 'attention' : 'healthy',
    summary,
    items,
  }
}

function componentOverrides({
  sites,
  connected,
  total,
  activeBots,
  activeLeases,
  orphanTotal,
  pendingRecovery,
  people,
  botAccounts,
  identityPending,
  boundSubscriptions,
  subscriptionsNeedRebind,
  contractVersions,
  reportingContractSites,
}) {
  const siteValues = Object.values(sites)
  const siteStates = siteValues.map((site) => site.status)
  const reporting = siteValues.filter((site) => !site.stale)
  const ingressStatus = total === 0 ? 'unknown' : connected === total ? 'healthy' : connected > 0 ? 'attention' : 'critical'
  const runnerStates = reporting.map((site) => site.runnerConnected === true ? 'healthy' : site.runnerConnected === false ? 'critical' : 'unknown')
  const waiting = siteValues.reduce((sum, site) => sum + site.waitingTasks + site.queueDepth, 0)
  const outbox = siteValues.reduce((sum, site) => sum + site.outboxPending, 0)
  const leasesStatus = activeBots === 0 ? 'unknown' : activeLeases === activeBots ? 'healthy' : activeLeases > 0 ? 'attention' : 'critical'
  const behaviorStatus = reporting.length === 0
    ? 'configured'
    : contractVersions.length === 1 && reportingContractSites === reporting.length
      ? 'healthy'
      : 'attention'
  return {
    'feishu-ingress': { status: ingressStatus, detail: `在线 Bot ${connected}/${total}` },
    bridge: { status: aggregateStatus(siteStates), detail: `执行站点 ${reporting.length}/${siteValues.length} 正在上报` },
    'control-plane': { status: 'healthy', detail: '当前管理台请求由控制面实时生成' },
    'tenant-context': { status: 'configured', detail: `Person ${people} · Bot 账号 ${botAccounts} · 活跃 ${activeBots}` },
    'app-placement': { status: leasesStatus, detail: `有效租约 ${activeLeases}/${activeBots}` },
    'tenant-lifecycle': { status: 'configured', detail: `已识别 Person ${people} · 待补身份 ${identityPending}` },
    'subscription-vault': { status: subscriptionsNeedRebind ? 'attention' : 'configured', detail: `已绑定订阅 ${boundSubscriptions} · 需重绑 ${subscriptionsNeedRebind}` },
    'behavior-parity': {
      status: behaviorStatus,
      detail: contractVersions.length === 1
        ? `共享契约 ${contractVersions[0]} · 上报 ${reportingContractSites}/${reporting.length}`
        : contractVersions.length > 1
          ? `检测到 ${contractVersions.length} 个行为契约版本`
          : '共享行为契约已接线；等待执行站点上报版本',
    },
    'policy-engine': { status: 'configured', detail: '共享行为契约已接线；策略结果尚无独立健康探针' },
    'task-orchestrator': { status: waiting > 0 ? 'attention' : aggregateStatus(siteStates), detail: `运行 ${siteValues.reduce((sum, site) => sum + site.activeTasks, 0)} · 等待与队列 ${waiting}` },
    'runner-worker': { status: aggregateStatus(runnerStates), detail: `Runner Worker 上报 ${runnerStates.filter((item) => item === 'healthy').length}/${siteValues.length}` },
    'durable-state': { status: outbox || orphanTotal || pendingRecovery ? 'attention' : aggregateStatus(siteStates), detail: `待送达 ${outbox} · 孤儿 ${orphanTotal} · 待决策 ${pendingRecovery}` },
    recovery: { status: orphanTotal || pendingRecovery ? 'attention' : aggregateStatus(siteStates), detail: `孤儿任务 ${orphanTotal} · 待人工决策 ${pendingRecovery}` },
    'feishu-capabilities': { status: ingressStatus, detail: '状态由 Bot 连接与送达链路综合反映' },
    observability: { status: reporting.length ? aggregateStatus(siteStates) : 'unknown', detail: `Runtime Report ${reporting.length}/${siteValues.length}` },
  }
}

function siteGraphNodes(sites = {}) {
  const names = Object.keys(sites)
  return names.map((name, index) => {
    const site = sites[name]
    const y = 430 + index * 132
    return {
      id: `site:${name}`,
      kind: 'site',
      label: name,
      technicalName: 'Execution Site',
      layer: 'execution',
      x: 1164,
      y,
      w: 204,
      h: 118,
      status: site.status,
      maturity: name === 'mini' ? 'experimental' : 'production',
      humanDescription: `承载 ${site.assignedBots} 个分配 Bot、${site.leasedBots} 个有效租约的执行站点。`,
      detail: `在线 ${site.connectedBots}/${site.totalBots} · 运行 ${site.activeTasks} · 等待 ${site.waitingTasks}`,
      source: '执行站点 Runtime Report + App Placement Lease',
      process: 'Bridge + Runner Worker',
      protocols: ['lease-http', 'unix-jsonl', 'internal-json'],
      codeFiles: ['bridge.mjs', 'runner-worker.mjs', 'lib/app-placement.mjs'],
      inputs: ['已分配 Bot 与任务'],
      outputs: ['站点执行状态与结果'],
      dependencies: ['app-placement', 'task-orchestrator'],
      site: { ...site },
    }
  })
}

function siteGraphEdges(sites = {}) {
  return Object.keys(sites).flatMap((name) => [
    { id: `app-placement:site:${name}`, from: 'app-placement', to: `site:${name}`, label: '唯一租约', protocol: 'lease-http', flows: ['conversation', 'multi-tenant'] },
    { id: `site:${name}:runner-worker`, from: `site:${name}`, to: 'runner-worker', label: '站点执行', protocol: 'unix-jsonl', flows: ['conversation', 'long-task', 'permission', 'memory', 'recovery', 'multi-tenant'] },
  ])
}

export function buildArchitectureSnapshot({
  runtime = {},
  users = [],
  persons = [],
  leases = [],
  orphanRecovery = {},
  controlVersion = '',
  drift = {},
  generatedAt = new Date().toISOString(),
  reason = 'poll',
} = {}) {
  const registry = architectureRegistry()
  const stableDrift = normalizeDrift(drift)
  const assignments = siteAssignments(users)
  const activeLeaseCounts = leaseCounts(leases)
  const sourceSites = runtime.sites && typeof runtime.sites === 'object' ? runtime.sites : {}
  const siteNames = [...new Set(['dev198', 'mini', ...Object.keys(sourceSites), ...Object.keys(assignments)])]
  const sites = {}
  for (const name of siteNames) {
    const siteView = sourceSites[name] || {}
    const latest = siteView.latest || null
    const platform = latest?.platform || {}
    sites[name] = {
      name,
      status: siteStatus(siteView),
      stale: siteView.stale !== false,
      version: String(latest?.site?.version || ''),
      collectedAt: String(latest?.collectedAt || ''),
      assignedBots: assignments[name] || 0,
      leasedBots: activeLeaseCounts[name] || 0,
      connectedBots: Number(platform.botsConnected || 0),
      totalBots: Number(platform.botsTotal || 0),
      bridgeConnected: latest ? platform.bridgeConnected === true : null,
      runnerConnected: latest ? platform.runnerWorkerConnected === true : null,
      behaviorContractVersion: String(platform.behaviorContractVersion || ''),
      activeTasks: Number(platform.activeTasks || 0),
      waitingTasks: Number(platform.waitingTasks || 0),
      queueDepth: Number(platform.queueDepth || 0),
      outboxPending: Number(platform.outboxPending || 0),
      orphanedTasks: Number(platform.orphanedTasks || 0),
    }
  }

  const connected = Object.values(sites).reduce((sum, site) => sum + site.connectedBots, 0)
  const total = Object.values(sites).reduce((sum, site) => sum + site.totalBots, 0)
  const activeBots = Object.values(assignments).reduce((sum, count) => sum + count, 0)
  const activeLeases = Object.values(activeLeaseCounts).reduce((sum, count) => sum + count, 0)
  const people = persons.length
  const botAccounts = users.length
  const inactiveBots = Math.max(0, botAccounts - activeBots)
  const identityPending = users.filter((user) => !user?.personId).length
  const subscriptions = subscriptionCounts(users, persons)
  const contractVersions = [...new Set(Object.values(sites).map((site) => site.behaviorContractVersion).filter(Boolean))].sort()
  const reportingContractSites = Object.values(sites).filter((site) => !site.stale && site.behaviorContractVersion).length
  const orphanTotal = Number(orphanRecovery?.report?.summary?.total || 0)
  const pendingRecovery = Number(orphanRecovery?.pending?.length || 0)
  const overrides = componentOverrides({
    sites,
    connected,
    total,
    activeBots,
    activeLeases,
    orphanTotal,
    pendingRecovery,
    people,
    botAccounts,
    identityPending,
    boundSubscriptions: subscriptions.bound,
    subscriptionsNeedRebind: subscriptions.needRebind,
    contractVersions,
    reportingContractSites,
  })
  const components = registry.components.map((item) => {
    const override = overrides[item.id] || {}
    return {
      ...item,
      ...override,
      status: state(override.status || item.baseStatus),
      detail: String(override.detail || item.humanDescription || ''),
    }
  })
  const dynamicNodes = siteGraphNodes(sites)

  const allComponents = [...components, ...dynamicNodes]
  const allEdges = routeArchitectureEdges({
    components: allComponents,
    edges: [...registry.edges, ...siteGraphEdges(sites)],
    canvas: registry.canvas,
  })

  const stable = {
    schemaVersion: 5,
    canvas: registry.canvas,
    layers: registry.layers,
    components: allComponents,
    edges: allEdges,
    protocols: registry.protocols,
    routes: registry.routes,
    flows: registry.flows,
    tenantManagement: {
      ...registry.tenantManagement,
      metrics: {
        people,
        botAccounts,
        activeBots,
        inactiveBots,
        identityPending,
        boundSubscriptions: subscriptions.bound,
        subscriptionsNeedRebind: subscriptions.needRebind,
        assignedSites: Object.keys(assignments).length,
        activeLeases,
        contractVersions,
        reportingContractSites,
      },
    },
    sites,
    drift: stableDrift,
    inventory: {
      components: allComponents.length,
      edges: allEdges.length,
      protocols: registry.protocols.length,
      routes: registry.routes.length,
      codeWatch: registry.codeWatch.length,
    },
    summary: {
      users: users.length,
      people,
      botAccounts,
      activeBots,
      inactiveBots,
      boundSubscriptions: subscriptions.bound,
      subscriptionsNeedRebind: subscriptions.needRebind,
      activeLeases,
      sitesReporting: Object.values(sites).filter((site) => !site.stale).length,
      sitesExpected: siteNames.length,
      connectedBots: connected,
      totalBots: total,
      activeTasks: Object.values(sites).reduce((sum, site) => sum + site.activeTasks, 0),
      waitingTasks: Object.values(sites).reduce((sum, site) => sum + site.waitingTasks + site.queueDepth, 0),
      outboxPending: Object.values(sites).reduce((sum, site) => sum + site.outboxPending, 0),
      orphanTotal,
    },
    refresh: {
      visibleMs: 30_000,
      hiddenMs: 120_000,
      passive: 'sse',
      changeDetectionMs: 5_000,
      heartbeatMs: 20_000,
      rationale: '架构快照体积小；页面可见时 30 秒兜底刷新，隐藏后降频；运行报告和配置变化经 SSE 最迟 5 秒推送。',
    },
    mechanisms: [
      '多租户管理先区分 Person、Bot 账号与飞书租户，再绑定 BYOS 订阅、会话和执行站点；任何一层都不能靠名字猜。',
      '同一人的多个 Bot 可以共享一份订阅状态，但租户工作区、会话、权限、记忆和任务记录仍按 Bot 与租户上下文隔离。',
      '所有租户共用一个行为契约版本；功能修复不得按用户名或测试账号分支，上线后必须验证各执行站点契约一致。',
      '多站点先通过唯一租约决定谁持有飞书长连接，再由公平容量调度控制租户并发和前后台让位。',
      '飞书入站先绑定租户与 Bot 上下文，再进入共享权限和行为规则。',
      '任务经过 short/full 分类、会话并发和公平容量调度，再交给独立 Runner Worker。',
      'H 引擎、Kimi 和 OMP 仅在 Runner 适配层保留差异，之后回到同一权限、记忆和送达链。',
      'TaskSessionLog、SQLite、Delivery Outbox 与 Recovery Planner 负责任务和异常恢复闭环。',
      '只有实时运行证据才能显示正常；代码接线、实验能力和未上报状态分别展示。',
    ],
    controlVersion: String(controlVersion || 'unknown'),
  }

  return {
    ...stable,
    drift: {
      ...stableDrift,
      checkedAt: String(drift.checkedAt || generatedAt),
    },
    generatedAt,
    reason: String(reason || 'poll').slice(0, 48),
    revision: digest(stable),
  }
}
