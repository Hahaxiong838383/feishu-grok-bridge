import {
  companyOntologyWhiteboxMarkup,
  companyOntologyWhiteboxRegistry,
  companyOntologyWhiteboxScript,
  companyOntologyWhiteboxStyles,
} from './company-ontology-whitebox.mjs'
import {
  COMPANY_ARCHITECTURE_CONTRACT_VERSION,
  validateCompanyArchitectureModel,
} from './company-architecture-contract.mjs'

const STATUS_ENDPOINTS = Object.freeze({
  foundation: '/healthz',
  agentCore: '/ontology/status/agent-core',
  hLite: '/ontology/status/h-lite',
  registry: '/ontology/status/registry',
  workProtocol: '/ontology/status/work-protocol',
  practiceProtocol: '/ontology/status/practice-protocol',
  knowledge: '/ontology/status/knowledge',
  domain: '/ontology/status/domain',
  action: '/ontology/status/action',
})

const ALLOWED_STATUS_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

function text(value, max = 120) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max)
}

function count(value, max = 1_000_000) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.max(0, Math.min(max, Math.trunc(number)))
}

function timestamp(value) {
  const date = new Date(value || '')
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function statusBaseUrl(value) {
  const url = new URL(String(value || 'http://127.0.0.1:19180'))
  if (!['http:', 'https:'].includes(url.protocol) || !ALLOWED_STATUS_HOSTS.has(url.hostname)) {
    throw new Error('COMPANY_ONTOLOGY_STATUS_BASE_URL must use a loopback host')
  }
  url.pathname = url.pathname.replace(/\/$/, '')
  url.search = ''
  url.hash = ''
  return url
}

async function fetchJson(fetchImpl, baseUrl, endpoint, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const response = await fetchImpl(new URL(endpoint, `${baseUrl.href}/`), {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal,
    })
    const body = await response.text()
    if (body.length > 65_536) throw new Error('upstream response too large')
    let payload = null
    try { payload = JSON.parse(body) } catch { payload = null }
    if (!response.ok || !payload || typeof payload !== 'object') {
      throw new Error(`upstream returned ${response.status}`)
    }
    return { reachable: true, payload }
  } catch (error) {
    return { reachable: false, error: text(error?.name === 'AbortError' ? 'timeout' : error?.message, 80) }
  } finally {
    clearTimeout(timer)
  }
}

function componentState(reachable, ready) {
  if (!reachable) return 'offline'
  return ready ? 'ready' : 'degraded'
}

export async function collectCompanyOntologyStatus({
  baseUrl = process.env.COMPANY_ONTOLOGY_STATUS_BASE_URL || 'http://127.0.0.1:19180',
  fetchImpl = fetch,
  timeoutMs = 2500,
  now = () => new Date(),
  releaseProvenance = null,
} = {}) {
  const target = statusBaseUrl(baseUrl)
  const entries = await Promise.all(Object.entries(STATUS_ENDPOINTS).map(async ([key, endpoint]) => [
    key,
    await fetchJson(fetchImpl, target, endpoint, timeoutMs),
  ]))
  const upstream = Object.fromEntries(entries)
  const foundation = upstream.foundation.payload || {}
  const agent = upstream.agentCore.payload || {}
  const hLite = upstream.hLite.payload || {}
  const registry = upstream.registry.payload || {}
  const workProtocol = upstream.workProtocol.payload || {}
  const practiceProtocol = upstream.practiceProtocol.payload || {}
  const knowledge = upstream.knowledge.payload || {}
  const domain = upstream.domain.payload || {}
  const action = upstream.action.payload || {}
  const runtime = agent.runtime && typeof agent.runtime === 'object' ? agent.runtime : {}
  const admission = agent.admission && typeof agent.admission === 'object' ? agent.admission : {}
  const lastRun = knowledge.lastRun && typeof knowledge.lastRun === 'object' ? knowledge.lastRun : {}
  const syncStats = lastRun.stats && typeof lastRun.stats === 'object' ? lastRun.stats : {}
  const skipReasons = syncStats.skipReasons && typeof syncStats.skipReasons === 'object' ? syncStats.skipReasons : {}
  const domainDatabase = domain.database && typeof domain.database === 'object' ? domain.database : {}
  const domainCounts = Array.isArray(domainDatabase.counts) ? domainDatabase.counts : []
  const domainObjectTypeCounts = Array.isArray(domainDatabase.objectTypeCounts) ? domainDatabase.objectTypeCounts : []
  const domainSources = Array.isArray(domain.sources) ? domain.sources : []
  const domainCount = (sourceSystem) => domainCounts
    .filter((row) => text(row?.sourceSystem || row?.source_system, 80) === sourceSystem)
    .reduce((total, row) => total + count(row?.count), 0)
  const domainTypeCount = (prefix) => domainObjectTypeCounts
    .filter((row) => text(row?.objectType || row?.object_type, 120).startsWith(prefix))
    .reduce((total, row) => total + count(row?.count), 0)
  const registryLocal = registry.local && typeof registry.local === 'object' ? registry.local : {}
  const registryActive = registry.active && typeof registry.active === 'object' ? registry.active : {}
  const registryCounts = registryLocal.counts && typeof registryLocal.counts === 'object' ? registryLocal.counts : {}
  const workCaseCounts = workProtocol.counts && typeof workProtocol.counts === 'object' ? workProtocol.counts : {}
  const practiceCounts = practiceProtocol.counts && typeof practiceProtocol.counts === 'object' ? practiceProtocol.counts : {}
  const operationalCounts = practiceProtocol.operationalCounts && typeof practiceProtocol.operationalCounts === 'object'
    ? practiceProtocol.operationalCounts
    : {}
  const allowedStageTypes = new Set(['intake', 'scope', 'authority', 'context', 'evidence', 'synthesis', 'response', 'decision', 'plan', 'execution', 'verification', 'learning'])
  const allowedStageStatuses = new Set(['pending', 'active', 'completed', 'blocked', 'skipped', 'contract_only'])
  const recentCases = (Array.isArray(workProtocol.recentCases) ? workProtocol.recentCases : []).slice(0, 8).map((workCase) => ({
    caseId: text(workCase?.caseId, 64),
    workMode: text(workCase?.workMode, 40),
    status: text(workCase?.status, 40),
    processingMode: text(workCase?.processingMode, 20),
    evidenceCount: count(workCase?.evidenceCount, 10_000),
    confidenceLevel: text(workCase?.confidenceLevel || 'unknown', 20),
    deterministicConclusionAllowed: workCase?.deterministicConclusionAllowed === true,
    responseValidationStatus: text(workCase?.responseValidationStatus || 'unknown', 20),
    startedAt: timestamp(workCase?.startedAt),
    completedAt: timestamp(workCase?.completedAt),
    stages: (Array.isArray(workCase?.stages) ? workCase.stages : []).filter((stage) => allowedStageTypes.has(stage?.stageType)).slice(0, 12).map((stage) => ({
      sequenceNo: count(stage?.sequenceNo, 20),
      stageType: text(stage?.stageType, 30),
      status: allowedStageStatuses.has(stage?.status) ? stage.status : 'blocked',
      blockReasonCode: text(stage?.blockReasonCode || '', 80),
      startedAt: timestamp(stage?.startedAt),
      endedAt: timestamp(stage?.endedAt),
    })),
  }))
  const allowedPracticeStatuses = new Set(['decision_pending', 'plan_pending', 'execution_pending', 'verification_pending', 'learning_pending', 'learning_recorded', 'goal_verified'])
  const recentLineages = (Array.isArray(practiceProtocol.recentLineages) ? practiceProtocol.recentLineages : []).slice(0, 8).map((lineage) => ({
    decisionCaseId: text(lineage?.decisionCaseId, 64),
    decisionCaseExternalKey: text(lineage?.decisionCaseExternalKey, 160),
    questionSummary: text(lineage?.questionSummary, 500),
    decisionStatus: text(lineage?.decisionStatus || 'pending', 40),
    selectedAlternativeExternalKey: text(lineage?.selectedAlternativeExternalKey, 200),
    p2ExternalKey: text(lineage?.p2ExternalKey, 200),
    p2Title: text(lineage?.p2Title, 300),
    taskCount: count(lineage?.taskCount, 10_000),
    acceptedTaskCount: count(lineage?.acceptedTaskCount, 10_000),
    actionCount: count(lineage?.actionCount, 10_000),
    verificationCount: count(lineage?.verificationCount, 10_000),
    learningCount: count(lineage?.learningCount, 10_000),
    executionSuccess: lineage?.executionSuccess === true,
    operationalSuccess: lineage?.operationalSuccess === true,
    goalSuccess: lineage?.goalSuccess === true,
    practiceStatus: allowedPracticeStatuses.has(lineage?.practiceStatus) ? lineage.practiceStatus : 'decision_pending',
    updatedAt: timestamp(lineage?.updatedAt),
  }))
  const releaseState = ['in_sync', 'drifted', 'unverified'].includes(releaseProvenance?.state)
    ? releaseProvenance.state
    : 'unverified'
  const releaseSourceCommit = /^[a-f0-9]{40}$/.test(String(releaseProvenance?.sourceCommit || ''))
    ? String(releaseProvenance.sourceCommit)
    : null
  const releaseFileSetHash = /^[a-f0-9]{64}$/.test(String(releaseProvenance?.fileSetHash || ''))
    ? String(releaseProvenance.fileSetHash)
    : null

  const components = {
    foundation: {
      state: componentState(upstream.foundation.reachable, foundation.status === 'ok'),
      status: text(foundation.status || upstream.foundation.error || 'unknown'),
    },
    hLite: {
      state: componentState(upstream.hLite.reachable, hLite.ok === true && hLite.subscriptionEnabled === true && hLite.feishu?.connected === true),
      status: text(hLite.status || upstream.hLite.error || 'unknown'),
      subscriptionEnabled: hLite.subscriptionEnabled === true,
      feishuConnected: hLite.feishu?.connected === true,
    },
    agentCore: {
      state: componentState(upstream.agentCore.reachable, agent.ok === true && agent.productionReady === true),
      status: text(agent.status || upstream.agentCore.error || 'unknown'),
      productionReady: agent.productionReady === true,
      contractVersion: text(agent.contractVersion || 'unknown', 40),
      databaseReady: agent.database?.ready === true,
      active: count(admission.active, 10_000),
      queued: count(admission.queued, 100_000),
      maxConcurrency: count(admission.maxConcurrency, 10_000),
      maxQueue: count(admission.maxQueue, 100_000),
    },
    hEngine: {
      state: componentState(upstream.agentCore.reachable, runtime.ready === true && runtime.productionReady === true),
      status: runtime.productionReady === true ? 'production-ready' : text(runtime.status || 'not-ready'),
      provider: 'H Engine',
      runtimeMode: text(runtime.mode || 'unknown', 40),
      implementationProvider: text(runtime.engineProvider || runtime.provider || 'unknown', 60),
      model: text(runtime.model || 'unknown', 80),
      credentialMode: text(runtime.credentialMode || 'unknown', 60),
    },
    controlPlaneRelease: {
      sourceCommit: releaseState === 'unverified' ? null : releaseSourceCommit,
      releaseId: releaseState === 'unverified' ? null : text(releaseProvenance?.releaseId, 128),
      fileSetHash: releaseState === 'unverified' ? null : releaseFileSetHash,
      state: releaseState,
      trackedFiles: count(releaseProvenance?.trackedFiles, 256),
      mismatchCount: count(releaseProvenance?.mismatchCount, 256),
      checkedAt: timestamp(releaseProvenance?.checkedAt),
    },
    registry: {
      state: componentState(
        upstream.registry.reachable,
        registry.ok === true && registry.status === 'in_sync' && registryLocal.contentHash === registryActive.contentHash,
      ),
      status: text(registry.status || upstream.registry.error || 'unknown'),
      version: text(registry.version || 'unknown', 40),
      schemaVersion: text(registryActive.schemaVersion || registryLocal.schemaVersion || 'unknown', 40),
      contentHash: text(registryActive.contentHash || registryLocal.contentHash || 'unknown', 64).slice(0, 12),
      sourceCommit: text(registryActive.sourceCommit || 'unknown', 64).slice(0, 12),
      elements: Object.values(registryCounts).reduce((total, value) => total + count(value, 100_000), 0),
    },
    workProtocol: {
      state: componentState(upstream.workProtocol.reachable, workProtocol.ok === true && workProtocol.status === 'active'),
      status: text(workProtocol.status || upstream.workProtocol.error || 'unknown'),
      protocolVersion: text(workProtocol.protocolVersion || 'unknown', 40),
      ontologySchemaVersion: text(workProtocol.ontologySchemaVersion || 'unknown', 40),
      completedCases: count(workCaseCounts.completed),
      blockedCases: count(workCaseCounts.blocked) + count(workCaseCounts.permission_denied),
      recentCases,
      activeStages: (Array.isArray(workProtocol.activeStages) ? workProtocol.activeStages : []).filter((stage) => allowedStageTypes.has(stage)).slice(0, 12),
      contractOnlyStages: (Array.isArray(workProtocol.contractOnlyStages) ? workProtocol.contractOnlyStages : []).filter((stage) => allowedStageTypes.has(stage)).slice(0, 12),
    },
    practiceProtocol: {
      state: componentState(upstream.practiceProtocol.reachable, practiceProtocol.ok === true && practiceProtocol.status === 'active'),
      status: text(practiceProtocol.status || upstream.practiceProtocol.error || 'unknown'),
      protocolVersion: text(practiceProtocol.protocolVersion || 'unknown', 40),
      ontologySchemaVersion: text(practiceProtocol.ontologySchemaVersion || 'unknown', 40),
      goalVerified: count(practiceCounts.goal_verified),
      learningRecorded: count(practiceCounts.learning_recorded),
      actionIntents: count(operationalCounts.actionIntents),
      deliveryOutbox: count(operationalCounts.deliveryOutbox),
      recentLineages,
    },
    knowledge: {
      state: componentState(upstream.knowledge.reachable, knowledge.ok === true),
      status: text(knowledge.status || upstream.knowledge.error || 'unknown'),
      version: text(knowledge.version || 'unknown', 40),
      running: knowledge.running === true,
      lastSyncAt: timestamp(lastRun.at),
      indexed: count(syncStats.indexed),
      skipped: count(syncStats.skipped),
      failed: count(syncStats.failed),
      aclBlocked: count(skipReasons.acl_unknown),
    },
    domain: {
      state: componentState(
        upstream.domain.reachable,
        domain.ok === true && domain.status === 'read_only' && domainSources.filter((source) => source?.enabled === true).length >= 2,
      ),
      status: text(domain.status || upstream.domain.error || 'unknown'),
      version: text(domain.version || 'unknown', 40),
      enabledSources: domainSources.filter((source) => source?.enabled === true).map((source) => text(source?.key, 80)).slice(0, 8),
      erpRecords: domainCount('aishike-erp-m3'),
      marketRecords: domainCount('kidshub-market'),
      operationsRecords: domainTypeCount('domain.operations.'),
      deviceRecords: domainTypeCount('domain.device.'),
    },
    capabilityGovernance: {
      state: 'planned',
      status: 'contract_only',
      contractVersion: '1.0.0',
      canonicalStore: 'git-and-h-platform-l0-store',
      governedObjects: 5,
      releaseChannels: 3,
      corePersonalShadowDenied: true,
      hollowForkDenied: true,
      executionSnapshotRequired: true,
    },
    action: {
      state: componentState(upstream.action.reachable, action.ok === true && action.status === 'ready'),
      status: text(action.status || upstream.action.error || 'unknown'),
      version: text(action.version || 'unknown', 40),
      databaseReady: action.database?.ready === true,
      actionIntents: count(operationalCounts.actionIntents),
      deliveryOutbox: count(operationalCounts.deliveryOutbox),
    },
  }

  const critical = ['foundation', 'hLite', 'agentCore', 'hEngine', 'registry', 'domain', 'action']
  const readyCount = Object.values(components).filter((component) => ['ready', 'in_sync'].includes(component.state)).length
  const overallState = critical.every((key) => components[key].state === 'ready')
    ? (components.knowledge.state === 'ready'
        && components.workProtocol.state === 'ready'
        && components.practiceProtocol.state === 'ready'
        && components.controlPlaneRelease.state === 'in_sync'
      ? 'ready'
      : 'degraded')
    : 'offline'
  const architectureModel = companyOntologyWhiteboxRegistry()
  const architectureValidation = validateCompanyArchitectureModel(architectureModel)
  const architectureContract = {
    state: architectureValidation.ok ? 'ready' : 'degraded',
    contractVersion: COMPANY_ARCHITECTURE_CONTRACT_VERSION,
    viewModes: architectureModel.viewModes.map((mode) => ({
      id: text(mode.id, 40),
      renderer: text(mode.renderer, 40),
      availability: text(mode.availability, 40),
      fallback: mode.fallback ? text(mode.fallback, 40) : null,
    })),
  }

  return {
    ok: overallState !== 'offline',
    generatedAt: now().toISOString(),
    overall: { state: overallState, readyCount, totalCount: Object.keys(components).length },
    components,
    architectureContract,
    acceptedSnapshot: {
      departments: 83,
      people: 414,
      targetEmployees: 300,
      initialCanary: 10,
      rolloutStart: 50,
    },
    milestones: [
      { id: 'qnap', label: 'QNAP 基础设施', done: components.foundation.state === 'ready' },
      { id: 'company-bot', label: '全员飞书 Bot', done: components.hLite.state === 'ready' },
      { id: 'directory', label: '通讯录只读同步', done: true },
      { id: 'h-engine', label: 'H 引擎生产调用', done: components.hEngine.state === 'ready' },
      { id: 'release-provenance', label: 'H 控制面发布溯源', done: components.controlPlaneRelease.state === 'in_sync' },
      { id: 'ontology-registry', label: 'V3 Ontology Compiler / Registry', done: components.registry.state === 'ready' },
      { id: 'p0-epi', label: 'P0-EPI / 公司大脑工作协议', done: components.workProtocol.state === 'ready' },
      { id: 'p0-dec', label: 'P0-DEC / 决策实践闭环', done: components.practiceProtocol.state === 'ready' && components.practiceProtocol.goalVerified > 0 },
      { id: 'knowledge-acl', label: '知识权限正负验收', done: components.knowledge.state === 'ready' && components.knowledge.version === '2026-08-08.3' },
      { id: 'domain-foundation', label: 'P1-DOMAIN 只读领域骨架', done: components.domain.state === 'ready' && components.domain.erpRecords > 0 && components.domain.marketRecords > 0 },
      { id: 'operating-model', label: 'Company Brain Operating Model v1', done: components.registry.state === 'ready' && components.registry.schemaVersion === '3.3.0' },
      { id: 'architecture-contract', label: '3D-ready 统一显示协议', done: architectureContract.state === 'ready' && components.registry.state === 'ready' && components.registry.schemaVersion === '3.3.0' },
      { id: 'capability-governance', label: 'Company Capability Governance v1', done: false },
      { id: 'canary', label: '10 人真实 Canary', done: false },
      { id: 'p2', label: '真实 P2 闭环', done: components.practiceProtocol.goalVerified > 0 },
      { id: 'erp', label: '爱视可 ERP M3 只读接管', done: components.domain.erpRecords > 0 },
      { id: 'social', label: '社媒归一化结果只读接管', done: components.domain.marketRecords > 0 },
    ],
  }
}

export function companyOntologyDashboardPage({ isAdmin = false } = {}) {
  const whiteboxStyles = companyOntologyWhiteboxStyles()
  const whiteboxMarkup = companyOntologyWhiteboxMarkup()
  const whiteboxScript = companyOntologyWhiteboxScript()
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,">
<title>公司 AI Ontology · H 平台</title><style>
:root{color-scheme:light dark;--bg:#f7f8fa;--panel:#fff;--line:#e5e7eb;--text:#172033;--muted:#6b7280;--green:#168a52;--green-bg:#eaf7ef;--gray:#8a9099;--gray-bg:#eef0f2;--amber:#a26000;--amber-bg:#fff4dd;--red:#b42318;--red-bg:#feeceb;--shadow:0 12px 40px rgba(17,24,39,.07)}
@media(prefers-color-scheme:dark){:root{--bg:#111419;--panel:#181c22;--line:#2a3039;--text:#e8edf5;--muted:#9aa3b2;--green:#77d9a4;--green-bg:#153528;--gray:#9ba3ae;--gray-bg:#262b33;--amber:#f3bd66;--amber-bg:#3c2d15;--red:#ff9b95;--red-bg:#3a211f;--shadow:none}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}.wrap{max-width:1540px;margin:auto;padding:28px 22px 60px}.top{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;margin-bottom:22px}.eyebrow{font-size:12px;font-weight:700;letter-spacing:.12em;color:var(--green);text-transform:uppercase}.top h1{margin:3px 0 5px;font-size:28px;line-height:1.2}.muted{color:var(--muted)}.actions{display:flex;gap:9px}.btn{display:inline-flex;align-items:center;border:1px solid var(--line);border-radius:9px;padding:8px 12px;color:var(--text);background:var(--panel);text-decoration:none;cursor:pointer}.grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:14px}.panel{grid-column:span 12;background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:18px;box-shadow:var(--shadow)}.summary{grid-column:span 4}.truth-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}.truth-card{border:1px solid var(--line);border-radius:10px;padding:13px;background:color-mix(in srgb,var(--panel) 95%,var(--bg))}.truth-card h3{margin:0 0 9px;font-size:12px}.truth-card .kv{margin-top:0}.section-title{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}.section-title h2{margin:0;font-size:15px}.badge,.state{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700}.state:before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}.ready{color:var(--green);background:var(--green-bg)}.planned{color:var(--gray);background:var(--gray-bg)}.degraded{color:var(--amber);background:var(--amber-bg)}.offline{color:var(--red);background:var(--red-bg)}.metric{font:700 28px/1.1 ui-monospace,SFMono-Regular,Menlo,monospace;margin:7px 0 4px}.architecture{display:grid;grid-template-columns:1fr 34px 1.1fr 34px 1.1fr;align-items:stretch;gap:8px}.lane{display:flex;flex-direction:column;gap:10px}.lane-title{font-size:11px;color:var(--muted);font-weight:800;letter-spacing:.08em}.node{border:1px solid var(--line);border-left:4px solid var(--gray);border-radius:10px;padding:12px;background:color-mix(in srgb,var(--panel) 94%,var(--bg))}.node.ready-node{border-left-color:var(--green)}.node h3{margin:0 0 4px;font-size:13px}.node p{margin:0;color:var(--muted);font-size:12px}.arrow{display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:22px}.cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.card{border:1px solid var(--line);border-radius:10px;padding:13px}.card-head{display:flex;justify-content:space-between;align-items:center;gap:8px}.card h3{font-size:13px;margin:0}.kv{display:grid;grid-template-columns:1fr auto;gap:5px 12px;margin-top:11px;font-size:12px}.kv span:nth-child(odd){color:var(--muted)}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}.milestones{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px}.milestone{display:flex;align-items:center;gap:9px;border:1px solid var(--line);border-radius:9px;padding:10px}.dot{width:10px;height:10px;border-radius:50%;background:var(--gray)}.dot.done{background:var(--green);box-shadow:0 0 0 4px var(--green-bg)}.risk{padding:12px;border-radius:10px;background:var(--amber-bg);color:var(--amber)}.foot{margin-top:14px;font-size:12px;color:var(--muted)}
${whiteboxStyles}
.app-shell{min-height:100vh;padding:14px 18px 18px}.app-top{max-width:none;margin:0 0 12px;padding:0 4px;align-items:center}.app-brand{min-width:290px}.app-top h1{margin:1px 0 2px;font-size:22px}.app-top .eyebrow{font-size:10px}.page-tabs{display:flex;align-items:center;gap:4px;padding:4px;border:1px solid var(--line);border-radius:11px;background:color-mix(in srgb,var(--panel) 88%,var(--bg))}.page-tab{height:34px;padding:0 16px;border:0;border-radius:8px;background:transparent;color:var(--muted);font:inherit;font-size:12px;font-weight:700;cursor:pointer}.page-tab.on{background:var(--panel);color:var(--text);box-shadow:0 2px 8px rgba(17,24,39,.08)}.page-view{display:none}.page-view.on{display:block}.architecture-page{height:calc(100vh - 86px);min-height:680px}.architecture-canvas,.architecture-page .wb-shell{height:100%}.architecture-page .wb-shell{display:flex;flex-direction:column;border-radius:14px}.architecture-page .wb-stage{flex:1;min-height:0}.architecture-page .wb-viewport{height:100%;min-height:0}.runtime-page{max-width:1540px;margin:auto;padding:4px 4px 42px}.runtime-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin:4px 0 14px}.runtime-heading h2{margin:0;font-size:20px}.architecture-active{overflow:hidden}.wb-tool.on{border-color:#8eb0eb;background:#edf4ff;color:#315d9d}.wb-tool:disabled{opacity:.45;cursor:not-allowed}
.approval-page{max-width:1540px;margin:auto;padding:4px 4px 42px}.approval-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.approval-summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.approval-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.approval-item{border:1px solid var(--line);border-radius:11px;padding:13px;background:color-mix(in srgb,var(--panel) 96%,var(--bg))}.approval-item-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}.approval-item h3{margin:0;font-size:13px}.approval-item .approval-key{font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--muted)}.approval-controls{display:grid;grid-template-columns:minmax(170px,.7fr) minmax(220px,1.3fr);gap:8px;margin-top:11px}.approval-controls select,.approval-controls input{width:100%;min-height:38px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text);padding:7px 9px;font:inherit}.approval-note{margin-top:8px;font-size:11px;color:var(--muted)}.simulation-banner{display:flex;align-items:flex-start;gap:10px;padding:13px;border:1px solid color-mix(in srgb,var(--amber) 35%,var(--line));border-radius:11px;background:var(--amber-bg);color:var(--amber)}.simulation-banner b{display:block}.approval-empty{padding:22px;text-align:center;color:var(--muted)}
@media(max-width:900px){.app-shell{padding:10px}.app-top{align-items:flex-start;flex-wrap:wrap}.page-tabs{order:3;width:100%}.page-tab{flex:1}.architecture-page{height:calc(100vh - 132px);min-height:560px}.summary{grid-column:span 12}.truth-grid{grid-template-columns:1fr 1fr}.architecture{grid-template-columns:1fr}.arrow{transform:rotate(90deg);height:24px}.cards,.milestones,.approval-list{grid-template-columns:1fr 1fr}}@media(max-width:620px){.actions{margin-top:0}.truth-grid,.cards,.milestones,.approval-list,.approval-summary{grid-template-columns:1fr}.approval-controls{grid-template-columns:1fr}.app-top h1{font-size:20px}.architecture-page{height:calc(100vh - 146px);min-height:500px}}
</style></head><body class="architecture-active"><main class="app-shell"><header class="top app-top"><div class="app-brand"><div class="eyebrow">H Platform · Company Ontology</div><h1>公司 AI Ontology</h1><div class="muted">白盒架构、实时运行与系统审批</div></div><nav class="page-tabs" role="tablist" aria-label="公司 AI Ontology 页面"><button type="button" class="page-tab on" data-page-tab="architecture" role="tab" aria-selected="true">架构白盒</button><button type="button" class="page-tab" data-page-tab="runtime" role="tab" aria-selected="false">运行看板</button><button type="button" class="page-tab" data-page-tab="approvals" role="tab" aria-selected="false">审批中心</button></nav><div class="actions"><button class="btn" onclick="refreshCurrentView()">刷新</button>${isAdmin ? '<a class="btn" href="/admin">返回 H 控制台</a>' : '<a class="btn" href="/admin/company-ontology/logout">退出 Ontology</a>'}</div></header>
<section class="page-view architecture-page on" data-page-view="architecture"><div class="architecture-canvas">${whiteboxMarkup}</div></section>
<section class="page-view runtime-page" data-page-view="runtime"><div class="runtime-heading"><div><div class="eyebrow">Runtime & Delivery</div><h2>运行看板</h2></div><span class="muted">生产状态、WorkCase、Decision Lineage 与实施门禁</span></div><section class="grid"><article class="panel summary"><div class="muted">核心运行状态</div><div id="overall" class="metric">读取中</div><div id="overallNote" class="muted">正在连接 QNAP 状态通道</div></article><article class="panel summary"><div class="muted">H 引擎模型</div><div id="model" class="metric" style="font-size:21px">—</div><div id="provider" class="muted">—</div></article><article class="panel summary"><div class="muted">组织可见范围快照</div><div id="directory" class="metric">—</div><div class="muted">只读同步，不含邮箱、手机号和聊天内容</div></article>
<article class="panel"><div class="section-title"><h2>Goal 6 验收真值</h2><span class="badge ready">脱敏实时状态</span></div><div class="truth-grid"><div class="truth-card"><h3>Ontology</h3><div class="kv"><span>Schema</span><b id="truthSchema" class="mono">—</b><span>Registry</span><b id="truthRegistry" class="mono">—</b></div></div><div class="truth-card"><h3>核心服务</h3><div class="kv"><span>Agent Core</span><b id="truthAgent" class="mono">—</b><span>Domain</span><b id="truthDomain" class="mono">—</b></div></div><div class="truth-card"><h3>Read Model</h3><div class="kv"><span>ERP Read Model</span><b id="truthErp" class="mono">—</b><span>Operations / Device</span><b id="truthErpSplit" class="mono">—</b><span>Market Read Model</span><b id="truthMarket" class="mono">—</b></div></div><div class="truth-card"><h3>安全写回队列</h3><div class="kv"><span>ActionIntent</span><b id="truthActionIntent" class="mono">—</b><span>Delivery Outbox</span><b id="truthOutbox" class="mono">—</b><span>写回关闭</span><b class="mono">closed</b></div></div></div></article>
<article class="panel"><div class="section-title"><h2>部署摘要（兼容视图）</h2><span class="badge planned">绿色已完成 · 灰色待完成</span></div><div class="architecture"><div class="lane"><div class="lane-title">员工入口</div><div id="node-company-bot" class="node"><h3>全员飞书 Bot</h3><p>一个公司级 Agent，并发服务全员</p></div><div class="node ready-node"><h3>员工私人 Bot</h3><p>继续由原 H 平台承载，不迁移、不切换</p></div></div><div class="arrow">→</div><div class="lane"><div class="lane-title">QNAP AI 基座</div><div id="node-h-lite" class="node"><h3>H-Lite</h3><p>订阅、会话、Outbox、去重与交付</p></div><div id="node-agent-core" class="node"><h3>Company Agent Core</h3><p>上下文编译、任务编排与并发控制</p></div><div id="node-h-engine" class="node"><h3>H 引擎</h3><p>公司 Ontology 的核心 AI</p></div></div><div class="arrow">→</div><div class="lane"><div class="lane-title">Ontology 与业务系统</div><div id="node-registry" class="node"><h3>Ontology Registry</h3><p>Git 定义、版本、兼容性与运行时对账</p></div><div id="node-ontology" class="node"><h3>Ontology / Postgres</h3><p>目标、P2、任务、证据、权限和审计真源</p></div><div id="node-knowledge" class="node"><h3>Knowledge Connector</h3><p>飞书知识发现、ACL 映射与权限化检索</p></div><div id="node-action" class="node"><h3>Action Gateway</h3><p>业务写回、人审、回读和回滚边界</p></div><div class="node"><h3>ERP + 社媒监控</h3><p>下一阶段接入业务事实与市场信号</p></div></div></div></article>
<article class="panel"><div class="section-title"><h2>运行组件</h2><span id="updated" class="muted">—</span></div><div id="components" class="cards"></div></article>
<article class="panel"><div class="section-title"><h2>Company Brain Work Protocol</h2><span class="muted">WorkCase 时间线 · Evidence Map · Answer Basis</span></div><div id="workCases" class="cards"></div><div class="cards" style="margin-top:10px"><div class="card"><div class="card-head"><h3>Evidence Map</h3><span class="badge ready">权限化</span></div><div id="evidenceMap" class="kv"></div></div><div class="card"><div class="card-head"><h3>Answer Basis</h3><span class="badge planned">不保存隐藏思维链</span></div><div id="answerBasis" class="kv"></div></div><div class="card"><div class="card-head"><h3>实践阶段</h3><span id="practiceBadge" class="badge planned">读取中</span></div><div id="practiceSummary" class="kv"></div></div></div></article>
<article class="panel"><div class="section-title"><h2>Decision Lineage</h2><span class="muted">Decision → P2 → Task → Action → Verification → Learning</span></div><div id="decisionLineages" class="cards"></div></article>
<article class="panel"><div class="section-title"><h2>实施进展</h2><span class="muted">按生产验收口径，而非仅按代码完成</span></div><div id="milestones" class="milestones"></div></article>
<article class="panel"><div class="section-title"><h2>当前门禁</h2></div><div class="risk">P0-DEC 仅允许单 DRI、单真实 P2 受控试点；10 人真实员工 Canary 继续延后，ERP 与社媒真实写回仍关闭，Learning 只能形成待审提案。</div><div class="foot">页面每 20 秒自动刷新。QNAP 没有直接暴露到公网，公网链路仅落到阿里云回环端口。</div></article></section></section>
<section class="page-view approval-page" data-page-view="approvals"><div class="runtime-heading"><div><div class="eyebrow">Governed Review</div><h2>系统审批中心</h2></div><div class="approval-toolbar"><button type="button" class="btn" onclick="applyApprovalRecommendations()">填充推荐模拟决策</button><button type="button" class="btn" onclick="resetApprovalSimulation()">重置模拟</button></div></div><div class="simulation-banner"><span>⚠</span><div><b>当前为工程模拟模式</b><span>这里用于验证审批流程、字段和交互，不代表实名审批，不会放行生产采集、P003 激活、数据库迁移或七日 Shadow。正式测试阶段再接公司身份、角色权限、Evidence 和 Owner Acceptance。</span></div></div><section class="grid" style="margin-top:14px"><article class="panel"><div class="section-title"><h2>审批进度</h2><span id="approvalUpdated" class="muted">—</span></div><div class="approval-summary"><div class="truth-card"><h3>来源审核</h3><div id="sourceApprovalMetric" class="metric">—</div><div class="muted">首轮 3 条 Shadow 候选，5 条保持暂停</div></div><div class="truth-card"><h3>P003 传导审核</h3><div id="p003ApprovalMetric" class="metric">—</div><div class="muted">4 条提案候选，11 条拒绝，21 条 inactive</div></div><div class="truth-card"><h3>生产门禁</h3><div class="metric offline" style="font-size:20px">始终关闭</div><div class="muted">模拟完成也不会转为生产批准</div></div></div></article><article class="panel"><div class="section-title"><h2>来源合规审核</h2><span class="badge planned">系统草稿</span></div><div id="sourceApprovalList" class="approval-list"><div class="approval-empty">正在读取</div></div></article><article class="panel"><div class="section-title"><h2>P003 因果传导审核</h2><span class="badge planned">全部保持 inactive</span></div><div id="p003ApprovalList" class="approval-list"><div class="approval-empty">正在读取</div></div></article></section></section></main>
<script>
${whiteboxScript}
function setDashboardView(view){const next=['architecture','runtime','approvals'].includes(view)?view:'architecture';document.querySelectorAll('[data-page-view]').forEach(function(panel){panel.classList.toggle('on',panel.dataset.pageView===next)});document.querySelectorAll('[data-page-tab]').forEach(function(button){const on=button.dataset.pageTab===next;button.classList.toggle('on',on);button.setAttribute('aria-selected',String(on))});document.body.classList.toggle('architecture-active',next==='architecture');if(location.hash!=='#'+next)history.replaceState(null,'','#'+next);if(next==='architecture')requestAnimationFrame(wbFit);if(next==='approvals')loadApprovals()}
document.querySelectorAll('[data-page-tab]').forEach(function(button){button.onclick=function(){setDashboardView(button.dataset.pageTab)}});setDashboardView(['#runtime','#approvals'].includes(location.hash)?location.hash.slice(1):'architecture');
const esc=(v)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const SOURCE_DECISIONS=[['pending','待处理'],['approve_for_shadow','批准进入 Shadow'],['keep_paused','保持暂停']];
const P003_DECISIONS=[['pending','待处理'],['approve_for_activation_proposal','形成激活提案候选'],['keep_inactive','保持 inactive'],['reject','拒绝']];
let APPROVALS=null;
function approvalOptions(items,current){return items.map(([value,label])=>'<option value="'+esc(value)+'"'+(value===current?' selected':'')+'>'+esc(label)+'</option>').join('')}
function approvalItem(kind,item){const options=kind==='source'?SOURCE_DECISIONS:P003_DECISIONS;return '<article class="approval-item" data-approval-kind="'+kind+'" data-approval-key="'+esc(item.key)+'"><div class="approval-item-head"><div><h3>'+esc(item.label)+'</h3><div class="approval-key">'+esc(item.key)+'</div></div><span class="badge '+(item.decision==='pending'?'planned':'ready')+'">推荐 '+esc(item.recommendation)+'</span></div><div class="approval-controls"><select aria-label="模拟决策">'+approvalOptions(options,item.decision)+'</select><input aria-label="模拟备注" maxlength="500" placeholder="模拟备注，可选" value="'+esc(item.note||'')+'"></div><div class="approval-note">'+(kind==='p003'?'activationStatus 固定 inactive · ':'')+'仅保存工程模拟草稿</div></article>'}
function renderApprovals(data){APPROVALS=data;sourceApprovalMetric.textContent=data.summary.sourceCompleted+'/'+data.summary.sourceTotal;p003ApprovalMetric.textContent=data.summary.p003Completed+'/'+data.summary.p003Total;approvalUpdated.textContent=data.updatedAt?'更新 '+new Date(data.updatedAt).toLocaleString('zh-CN',{hour12:false}):'尚未修改';sourceApprovalList.innerHTML=data.sourceItems.map(item=>approvalItem('source',item)).join('');p003ApprovalList.innerHTML=data.p003Items.map(item=>approvalItem('p003',item)).join('');document.querySelectorAll('[data-approval-kind]').forEach(function(row){const select=row.querySelector('select'),input=row.querySelector('input');select.onchange=function(){saveApprovalItem(row,select.value,input.value)};input.onchange=function(){saveApprovalItem(row,select.value,input.value)}})}
async function approvalRequest(payload){const r=await fetch('/admin/api/company-ontology/approvals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});if(r.status===401){location.href='/admin/company-ontology';throw new Error('unauthorized')}const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'approval simulation failed');renderApprovals(d.approvals)}
async function loadApprovals(){try{const r=await fetch('/admin/api/company-ontology/approvals',{cache:'no-store'});if(r.status===401){location.href='/admin/company-ontology';return}const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'approval simulation unavailable');renderApprovals(d.approvals)}catch(error){sourceApprovalList.innerHTML='<div class="approval-empty">'+esc(error.message||error)+'</div>';p003ApprovalList.innerHTML=''}}
async function saveApprovalItem(row,decision,note){try{await approvalRequest({action:'update',kind:row.dataset.approvalKind,key:row.dataset.approvalKey,decision,note})}catch(error){alert(String(error.message||error));await loadApprovals()}}
async function applyApprovalRecommendations(){if(!confirm('仅填充工程模拟推荐，不代表生产批准。继续？'))return;try{await approvalRequest({action:'apply_recommendations',confirm:'APPLY_ENGINEERING_RECOMMENDATIONS'})}catch(error){alert(String(error.message||error))}}
async function resetApprovalSimulation(){if(!confirm('重置全部模拟草稿？'))return;try{await approvalRequest({action:'reset',confirm:'RESET_ENGINEERING_SIMULATION'})}catch(error){alert(String(error.message||error))}}
function refreshCurrentView(){if(location.hash==='#approvals')loadApprovals();else loadStatus()}
const stateLabel={ready:'正常',degraded:'需关注',offline:'不可达',in_sync:'已对账',drifted:'源码漂移',unverified:'未验证'};
const stateClass=(s)=>s==='ready'||s==='in_sync'?'ready':s==='degraded'||s==='drifted'||s==='unverified'?'degraded':'offline';
const setNode=(id,ready)=>document.getElementById(id)?.classList.toggle('ready-node',Boolean(ready));
function card(name,c,rows){return '<div class="card"><div class="card-head"><h3>'+esc(name)+'</h3><span class="state '+stateClass(c.state)+'">'+esc(stateLabel[c.state]||c.state)+'</span></div><div class="kv">'+rows.map(([k,v])=>'<span>'+esc(k)+'</span><b class="mono">'+esc(v)+'</b>').join('')+'</div></div>'}
const stageLabel={intake:'Intake',scope:'Scope',authority:'Authority',context:'Context',evidence:'Evidence',synthesis:'Synthesis',response:'Response',decision:'Decision',plan:'Plan',execution:'Execution',verification:'Verification',learning:'Learning'};
function renderWorkCases(c){const cases=c.workProtocol.recentCases||[];workCases.innerHTML=cases.length?cases.slice(0,3).map(w=>'<div class="card"><div class="card-head"><h3>WorkCase '+esc(w.caseId.slice(0,8))+'</h3><span class="badge '+(w.status==='completed'?'ready':'planned')+'">'+esc(w.status)+'</span></div><div class="kv"><span>模式</span><b>'+esc(w.workMode)+'</b><span>证据</span><b>'+esc(w.evidenceCount)+'</b><span>置信</span><b>'+esc(w.confidenceLevel)+'</b><span>校验</span><b>'+esc(w.responseValidationStatus)+'</b></div><div class="foot">'+w.stages.map(x=>'<span class="badge '+(x.status==='completed'?'ready':'planned')+'" style="margin:4px 4px 0 0">'+esc(stageLabel[x.stageType]||x.stageType)+'</span>').join('')+'</div></div>').join(''):'<div class="muted">暂无 WorkCase 运行记录</div>';const latest=cases[0];evidenceMap.innerHTML=latest?'<span>授权证据</span><b>'+esc(latest.evidenceCount)+'</b><span>确定性结论</span><b>'+(latest.deterministicConclusionAllowed?'允许':'阻止')+'</b><span>处理模式</span><b>'+esc(latest.processingMode)+'</b>':'<span>状态</span><b>暂无记录</b>';answerBasis.innerHTML=latest?'<span>置信等级</span><b>'+esc(latest.confidenceLevel)+'</b><span>校验状态</span><b>'+esc(latest.responseValidationStatus)+'</b><span>WorkCase</span><b>'+esc(latest.status)+'</b>':'<span>状态</span><b>暂无记录</b>'}
function renderPractice(c){const p=c.practiceProtocol,lineages=p.recentLineages||[];practiceBadge.textContent=p.status;practiceBadge.className='badge '+(p.state==='ready'?'ready':'planned');practiceSummary.innerHTML='<span>模式</span><b>'+esc(p.status)+'</b><span>目标已验证</span><b>'+esc(p.goalVerified)+'</b><span>Learning</span><b>'+esc(p.learningRecorded+p.goalVerified)+'</b>';decisionLineages.innerHTML=lineages.length?lineages.slice(0,3).map(x=>'<div class="card"><div class="card-head"><h3>'+esc(x.p2Title||x.decisionCaseExternalKey)+'</h3><span class="badge '+(x.practiceStatus==='goal_verified'?'ready':'planned')+'">'+esc(x.practiceStatus)+'</span></div><div class="kv"><span>Decision</span><b>'+esc(x.decisionStatus)+'</b><span>Task</span><b>'+esc(x.acceptedTaskCount)+'/'+esc(x.taskCount)+'</b><span>Action</span><b>'+esc(x.actionCount)+'</b><span>Verification</span><b>'+esc(x.verificationCount)+'</b><span>Learning</span><b>'+esc(x.learningCount)+'</b><span>技术执行</span><b>'+(x.executionSuccess?'成功':'未证实')+'</b><span>业务结果</span><b>'+(x.operationalSuccess?'成功':'未证实')+'</b><span>经营目标</span><b>'+(x.goalSuccess?'达成':'未证实')+'</b></div></div>').join(''):'<div class="muted">暂无 Decision Lineage</div>'}
async function loadStatus(){
  try{
    const r=await fetch('/admin/api/company-ontology',{cache:'no-store'});
    if(r.status===401){location.href='/admin/company-ontology';return}
    const d=await r.json();
    if(!r.ok)throw new Error(d.error||'status unavailable');
    const s=d.status,c=s.components;
    WB_STATUS=s;wbUpdateNodeStates();
    s.overall.state==='ready'?(overall.textContent='运行正常'):(overall.textContent=s.overall.state==='degraded'?'部分待完善':'链路异常');
    overall.className='metric '+stateClass(s.overall.state);
    overallNote.textContent=s.overall.readyCount+'/'+s.overall.totalCount+' 个运行组件就绪';
    model.textContent=c.hEngine.model;
    provider.textContent=c.hEngine.provider+' · '+c.hEngine.implementationProvider+' · '+c.hEngine.credentialMode;
    directory.textContent=s.acceptedSnapshot.departments+' 部门 / '+s.acceptedSnapshot.people+' 人';
    truthSchema.textContent=c.registry.schemaVersion;truthRegistry.textContent=c.registry.status;truthAgent.textContent=c.agentCore.contractVersion;
    truthDomain.textContent=c.domain.version+' / '+c.domain.status;truthErp.textContent=c.domain.erpRecords;
    truthErpSplit.textContent=c.domain.operationsRecords+' / '+c.domain.deviceRecords;truthMarket.textContent=c.domain.marketRecords;
    truthActionIntent.textContent=c.action.actionIntents;truthOutbox.textContent=c.action.deliveryOutbox;
    updated.textContent='更新 '+new Date(s.generatedAt).toLocaleString('zh-CN',{hour12:false});
    setNode('node-company-bot',c.hLite.state==='ready');setNode('node-h-lite',c.hLite.state==='ready');
    setNode('node-agent-core',c.agentCore.state==='ready');setNode('node-h-engine',c.hEngine.state==='ready');
    setNode('node-registry',c.registry.state==='ready');setNode('node-ontology',c.agentCore.databaseReady&&c.registry.state==='ready');
    setNode('node-knowledge',c.knowledge.state==='ready');setNode('node-action',c.action.state==='ready');
    components.innerHTML=[
      card('QNAP Foundation',c.foundation,[['状态',c.foundation.status]]),
      card('H-Lite / 飞书',c.hLite,[['订阅',c.hLite.subscriptionEnabled?'active':'off'],['长连接',c.hLite.feishuConnected?'connected':'offline']]),
      card('Agent Core',c.agentCore,[['版本',c.agentCore.contractVersion],['数据库',c.agentCore.databaseReady?'ready':'not-ready'],['并发',c.agentCore.active+'/'+c.agentCore.maxConcurrency],['队列',c.agentCore.queued+'/'+c.agentCore.maxQueue]]),
      card('H 引擎',c.hEngine,[['模式',c.hEngine.runtimeMode],['模型',c.hEngine.model],['凭据',c.hEngine.credentialMode]]),
      card('H 控制面发布',c.controlPlaneRelease,[['Source Commit',c.controlPlaneRelease.sourceCommit?.slice(0,12)||'unverified'],['发布批次',c.controlPlaneRelease.releaseId||'unverified'],['文件集合',c.controlPlaneRelease.fileSetHash?.slice(0,12)||'unverified'],['跟踪文件',c.controlPlaneRelease.trackedFiles],['不一致',c.controlPlaneRelease.mismatchCount]]),
      card('Ontology Registry',c.registry,[['状态',c.registry.status],['Schema',c.registry.schemaVersion],['定义',c.registry.contentHash],['元素',c.registry.elements]]),
      card('能力治理',c.capabilityGovernance,[['契约',c.capabilityGovernance.contractVersion],['对象',c.capabilityGovernance.governedObjects],['发布通道',c.capabilityGovernance.releaseChannels]]),
      card('Work Protocol',c.workProtocol,[['模式',c.workProtocol.status],['Schema',c.workProtocol.ontologySchemaVersion],['完成',c.workProtocol.completedCases],['阻断',c.workProtocol.blockedCases]]),
      card('Practice Protocol',c.practiceProtocol,[['模式',c.practiceProtocol.status],['Schema',c.practiceProtocol.ontologySchemaVersion],['目标验证',c.practiceProtocol.goalVerified],['Learning',c.practiceProtocol.learningRecorded]]),
      card('Knowledge Connector',c.knowledge,[['版本',c.knowledge.version],['状态',c.knowledge.status],['已索引',c.knowledge.indexed],['跳过',c.knowledge.skipped],['失败',c.knowledge.failed],['ACL 阻断',c.knowledge.aclBlocked]]),
      card('Domain Connector',c.domain,[['版本',c.domain.version],['模式',c.domain.status],['ERP 记录',c.domain.erpRecords],['Operations',c.domain.operationsRecords],['Device',c.domain.deviceRecords],['市场记录',c.domain.marketRecords]]),
      card('Action Gateway',c.action,[['版本',c.action.version],['数据库',c.action.databaseReady?'ready':'not-ready'],['ActionIntent',c.action.actionIntents],['Delivery Outbox',c.action.deliveryOutbox]])
    ].join('');
    renderWorkCases(c);renderPractice(c);
    milestones.innerHTML=s.milestones.map(m=>'<div class="milestone"><span class="dot '+(m.done?'done':'')+'"></span><span>'+esc(m.label)+'</span><span class="badge '+(m.done?'ready':'planned')+'" style="margin-left:auto">'+(m.done?'已完成':'待完成')+'</span></div>').join('')
  }catch(e){overall.textContent='状态不可用';overall.className='metric offline';overallNote.textContent=String(e.message||e)}
}
loadStatus();setInterval(loadStatus,20000);
</script></body></html>`
}
