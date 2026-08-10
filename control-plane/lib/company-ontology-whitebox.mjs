import {
  ARCHITECTURE_CAMERA_PRESETS,
  ARCHITECTURE_CONTRACT_TYPES,
  ARCHITECTURE_VIEW_MODES,
  COMPANY_ARCHITECTURE_CONTRACT_VERSION,
} from './company-architecture-contract.mjs'

const node = (value) => Object.freeze({
  build: 'accepted',
  runtimeSource: '',
  milestoneId: '',
  ontologyObjectType: '',
  authorityVisibility: 'admin',
  workCaseStage: '',
  verificationState: 'unverified',
  focusState: 'available',
  cameraPreset: 'front',
  dataVersion: 'goal6-whitebox-v2',
  ...value,
})

export const COMPANY_WHITEBOX_NODES = Object.freeze([
  node({ id: 'company-bot', label: '全员飞书 Bot', technicalName: 'Company Front-door Agent', description: '公司统一私聊、群聊和任务卡片入口。', runtimeSource: 'hLite', layer: 'entry', depth: 0 }),
  node({ id: 'goal-p2', label: '经营目标 / P2', technicalName: 'Goal / P2 / Task', description: '把经营目标编译为可执行、可验证的工作。', runtimeSource: 'practiceProtocol', milestoneId: 'p2', layer: 'entry', depth: 0 }),
  node({ id: 'authority', label: 'Authority & Purpose', technicalName: 'Principal / Purpose / Policy', description: '先判断谁能因为什么使用哪些公司事实。', runtimeSource: 'knowledge', milestoneId: 'knowledge-acl', layer: 'cognition', depth: 1 }),
  node({ id: 'work-case', label: 'WorkCase', technicalName: 'Company Brain Work Protocol', description: '记录一次公司大脑从请求到学习的全过程。', runtimeSource: 'workProtocol', milestoneId: 'p0-epi', layer: 'entry', depth: 0 }),
  node({ id: 'h-lite', label: 'QNAP H-Lite', technicalName: 'Bridge / Outbox / ACK', description: '飞书订阅、去重、会话和可靠交付。', runtimeSource: 'hLite', layer: 'agent', depth: 1 }),
  node({ id: 'agent-core', label: 'Company Agent Core', technicalName: 'Router / Context / Session', description: '上下文编译、并发控制和任务编排。', runtimeSource: 'agentCore', layer: 'agent', depth: 1 }),
  node({ id: 'company-brain', label: 'Company Brain Core', technicalName: 'Evidence + Ontology + Decision + Practice', description: '认识世界、形成决策、组织实践并根据结果修正自身。', runtimeSource: 'agentCore', layer: 'brain', depth: 2 }),
  node({ id: 'h-engine', label: 'H 引擎', technicalName: 'Reasoning Runtime', description: '公司大脑的 AI 计算 Runtime，不单独等同于完整大脑。', runtimeSource: 'hEngine', layer: 'brain', depth: 2 }),
  node({ id: 'epistemic', label: 'Evidence & Epistemic', technicalName: 'Evidence / Claim / Unknown', description: '区分事实、推导、假设、未知和冲突。', runtimeSource: 'workProtocol', milestoneId: 'p0-epi', layer: 'brain', depth: 2 }),
  node({ id: 'ontology-kernel', label: 'Ontology Kernel', technicalName: 'Objects / Links / Policies', description: '公司对象、关系、规则、权限和版本语义。', runtimeSource: 'registry', milestoneId: 'ontology-registry', layer: 'brain', depth: 2 }),
  node({ id: 'decision', label: 'Scenario & Decision', technicalName: 'Alternatives / DRI / Lineage', description: '比较方案、风险和依据，形成可追溯决策。', runtimeSource: 'practiceProtocol', milestoneId: 'p0-dec', layer: 'brain', depth: 2 }),
  node({ id: 'practice', label: 'Practice & Learning', technicalName: 'Task / Outcome / Verification', description: '组织任务、执行、验证和学习闭环。', runtimeSource: 'practiceProtocol', milestoneId: 'p0-dec', layer: 'brain', depth: 2 }),
  node({ id: 'retrieval', label: 'Permissioned Retrieval', technicalName: 'Evidence Package Gateway', description: '只读取当前 Principal 有权使用的证据。', runtimeSource: 'knowledge', milestoneId: 'knowledge-acl', layer: 'gateway', depth: 1 }),
  node({ id: 'action-gateway', label: 'Mandatory Action Gateway', technicalName: 'Intent / Approval / Readback', description: '所有业务写回的强制安全边界。', runtimeSource: 'action', layer: 'gateway', depth: 3 }),
  node({ id: 'registry', label: 'Ontology Compiler & Registry', technicalName: 'Schema / Version / Drift', description: '统一类型、约束、版本和运行时对账。', runtimeSource: 'registry', milestoneId: 'ontology-registry', layer: 'foundation', depth: 2 }),
  node({ id: 'postgres-qdrant', label: 'Postgres / Qdrant', technicalName: 'Truth / Retrieval', description: '结构化事实真源与可重建召回层。', runtimeSource: 'agentCore', layer: 'foundation', depth: 2 }),
  node({ id: 'feishu-knowledge', label: '飞书知识库', technicalName: 'Docs / Wiki / Base', description: '公司知识、协作与权限事实来源。', runtimeSource: 'knowledge', milestoneId: 'knowledge-acl', layer: 'source', depth: 3 }),
  node({ id: 'erp', label: '爱视可 ERP M3', technicalName: 'Operations Source', description: '订单、库存、质检、物流和履约的只读源。', runtimeSource: 'domain', milestoneId: 'erp', ontologyObjectType: 'domain.operations.Order', layer: 'source', depth: 3 }),
  node({ id: 'erp-read-model', label: 'ERP Read Model', technicalName: 'M3 Read-only Projection', description: '只输出经过白名单和脱敏的 Device / Operations 事实。', runtimeSource: 'domain', milestoneId: 'erp', ontologyObjectType: 'domain.operations.FulfillmentEvidence', layer: 'source', depth: 3 }),
  node({ id: 'social', label: '社媒监控', technicalName: 'Normalized Market Source', description: '外部市场信号、趋势、痛点与竞品的归一化只读源。', runtimeSource: 'domain', milestoneId: 'social', ontologyObjectType: 'domain.market.MarketSignal', layer: 'source', depth: 3 }),
  node({ id: 'market-read-model', label: 'Market Read Model', technicalName: 'Normalized Signal Projection', description: '只输出归一化信号和推导标签，不输出正文、账号和原始结果。', runtimeSource: 'domain', milestoneId: 'social', ontologyObjectType: 'domain.market.ContentItem', layer: 'source', depth: 3 }),
  node({ id: 'domain-connector', label: 'Domain Connector', technicalName: 'Read-only Sync / Replay / Dead Letter', description: '以双时间、Provenance、幂等和错误隔离接入领域事实。', runtimeSource: 'domain', milestoneId: 'domain-foundation', ontologyObjectType: 'system.integration.DomainConnector', layer: 'gateway', depth: 1 }),
  node({ id: 'product-domain', label: 'Product Domain', technicalName: 'Product / Version / SKU / BOM', description: '产品、版本、SKU、BOM、功能和约束的最小骨架。', runtimeSource: 'domain', milestoneId: 'domain-foundation', ontologyObjectType: 'domain.product.ProductVersion', layer: 'domain', depth: 2 }),
  node({ id: 'device', label: 'Device Domain', technicalName: 'Device / Serial / State', description: '设备实例、序列号、固件、状态和事件的最小骨架。', runtimeSource: 'domain', milestoneId: 'domain-foundation', ontologyObjectType: 'domain.device.DeviceInstance', layer: 'domain', depth: 2 }),
  node({ id: 'operations-domain', label: 'Operations Domain', technicalName: 'Order / Inventory / Fulfillment', description: '订单、库存、质检、物流、激活与履约事实。', runtimeSource: 'domain', milestoneId: 'domain-foundation', ontologyObjectType: 'domain.operations.Order', layer: 'domain', depth: 2 }),
  node({ id: 'market-domain', label: 'Market Domain', technicalName: 'Signal / Topic / Pain / Opportunity', description: '市场信号、内容、评论信号、趋势、痛点和机会。', runtimeSource: 'domain', milestoneId: 'domain-foundation', ontologyObjectType: 'domain.market.MarketSignal', layer: 'domain', depth: 2 }),
  node({ id: 'operating-model', label: 'Operating Model v1', technicalName: 'Roles / Lifecycle / Gates', description: '定义公司大脑各角色、状态机、人工门禁和退出条件。', runtimeSource: 'registry', milestoneId: 'operating-model', ontologyObjectType: 'core.identity.OperatingRole', layer: 'brain', depth: 2 }),
  node({ id: 'architecture-contract', label: '3D-ready Contract', technicalName: 'Architecture DTO v1', description: '二维、2.5D 和未来真 3D 共用节点、焦点、相机、Trace 与权限协议。', runtimeSource: 'registry', milestoneId: 'architecture-contract', ontologyObjectType: 'system.ontology.ArchitectureView', layer: 'foundation', depth: 2 }),
  node({ id: 'capability-governance', label: '能力治理', technicalName: 'Capability Release / Binding / Override', description: '管理公司能力版本、绑定、覆盖、发布通道和 WorkCase 执行快照；Skill 正文不进入业务本体。', runtimeSource: 'capabilityGovernance', milestoneId: 'capability-governance', ontologyObjectType: 'system.capability.CapabilityDefinition', layer: 'foundation', depth: 2, build: 'planned', verificationState: 'contract_only' }),
  node({ id: 'verification', label: 'Verification & Readback', technicalName: 'Execution / Operation / Goal', description: '分别验证技术执行、业务结果和经营目标。', runtimeSource: 'practiceProtocol', milestoneId: 'p0-dec', layer: 'verification', depth: 4 }),
])

export const COMPANY_WHITEBOX_EDGES = Object.freeze([
  ['company-bot', 'h-lite'],
  ['goal-p2', 'work-case'],
  ['h-lite', 'agent-core'],
  ['work-case', 'agent-core'],
  ['agent-core', 'authority'],
  ['authority', 'retrieval'],
  ['retrieval', 'epistemic'],
  ['epistemic', 'ontology-kernel'],
  ['ontology-kernel', 'decision'],
  ['decision', 'practice'],
  ['practice', 'action-gateway'],
  ['action-gateway', 'verification'],
  ['verification', 'practice'],
  ['registry', 'ontology-kernel'],
  ['postgres-qdrant', 'retrieval'],
  ['feishu-knowledge', 'retrieval'],
  ['erp', 'erp-read-model'],
  ['erp-read-model', 'domain-connector'],
  ['social', 'market-read-model'],
  ['market-read-model', 'domain-connector'],
  ['domain-connector', 'operations-domain'],
  ['domain-connector', 'market-domain'],
  ['operations-domain', 'retrieval'],
  ['market-domain', 'retrieval'],
  ['product-domain', 'ontology-kernel'],
  ['device', 'ontology-kernel'],
  ['operating-model', 'company-brain'],
  ['architecture-contract', 'registry'],
  ['capability-governance', 'architecture-contract'],
  ['company-brain', 'h-engine'],
  ['epistemic', 'company-brain'],
  ['ontology-kernel', 'company-brain'],
  ['decision', 'company-brain'],
  ['practice', 'company-brain'],
])

export const COMPANY_WHITEBOX_WORLD = Object.freeze({ width: 1900, height: 1150 })

export const COMPANY_WHITEBOX_OVERVIEW_LAYOUT = Object.freeze({
  'company-bot': { x: 80, y: 105, w: 200, h: 86 },
  'goal-p2': { x: 80, y: 205, w: 200, h: 86 },
  'h-lite': { x: 340, y: 105, w: 200, h: 86 },
  'work-case': { x: 340, y: 205, w: 200, h: 86 },
  'agent-core': { x: 610, y: 155, w: 220, h: 92 },
  authority: { x: 900, y: 155, w: 220, h: 92 },
  'domain-connector': { x: 1190, y: 155, w: 220, h: 92 },
  'operating-model': { x: 1480, y: 155, w: 220, h: 92 },
  'feishu-knowledge': { x: 55, y: 390, w: 200, h: 86 },
  erp: { x: 55, y: 510, w: 200, h: 86 },
  'erp-read-model': { x: 315, y: 510, w: 220, h: 86 },
  social: { x: 55, y: 640, w: 200, h: 86 },
  'market-read-model': { x: 315, y: 640, w: 220, h: 86 },
  retrieval: { x: 605, y: 545, w: 205, h: 104 },
  epistemic: { x: 835, y: 445, w: 205, h: 104 },
  'ontology-kernel': { x: 1090, y: 445, w: 205, h: 104 },
  'h-engine': { x: 960, y: 580, w: 205, h: 104 },
  practice: { x: 835, y: 710, w: 205, h: 104 },
  decision: { x: 1090, y: 710, w: 205, h: 104 },
  'product-domain': { x: 610, y: 850, w: 190, h: 86 },
  device: { x: 820, y: 850, w: 190, h: 86 },
  'operations-domain': { x: 1030, y: 850, w: 190, h: 86 },
  'market-domain': { x: 1240, y: 850, w: 190, h: 86 },
  'action-gateway': { x: 1450, y: 475, w: 205, h: 108 },
  verification: { x: 1450, y: 675, w: 205, h: 108 },
  registry: { x: 610, y: 1055, w: 220, h: 88 },
  'postgres-qdrant': { x: 850, y: 1055, w: 220, h: 88 },
  'architecture-contract': { x: 1090, y: 1055, w: 220, h: 88 },
  'capability-governance': { x: 1330, y: 1055, w: 220, h: 88 },
  'company-brain': { x: 830, y: 348, w: 280, h: 62 },
})

const route = (from, to, tone, points) => Object.freeze({ from, to, tone, points: Object.freeze(points.map((point) => Object.freeze(point))) })

export const COMPANY_WHITEBOX_OVERVIEW_ROUTES = Object.freeze([
  route('company-bot', 'h-lite', 'blue', [[280, 148], [340, 148]]),
  route('goal-p2', 'work-case', 'purple', [[280, 248], [340, 248]]),
  route('h-lite', 'agent-core', 'blue', [[540, 148], [575, 148], [575, 182], [610, 182]]),
  route('work-case', 'agent-core', 'purple', [[540, 248], [575, 248], [575, 220], [610, 220]]),
  route('agent-core', 'authority', 'blue', [[830, 201], [900, 201]]),
  route('authority', 'retrieval', 'blue', [[1010, 247], [1010, 330], [708, 330], [708, 545]]),
  route('feishu-knowledge', 'retrieval', 'green', [[255, 433], [540, 433], [540, 597], [605, 597]]),
  route('erp', 'erp-read-model', 'green', [[255, 553], [315, 553]]),
  route('erp-read-model', 'domain-connector', 'green', [[535, 553], [575, 553], [575, 290], [1300, 290], [1300, 247]]),
  route('social', 'market-read-model', 'green', [[255, 683], [315, 683]]),
  route('market-read-model', 'domain-connector', 'green', [[535, 683], [590, 683], [590, 305], [1330, 305], [1330, 247]]),
  route('domain-connector', 'operations-domain', 'green', [[1270, 247], [1270, 260], [1360, 260], [1360, 834], [1125, 834], [1125, 850]]),
  route('domain-connector', 'market-domain', 'green', [[1410, 247], [1410, 340], [1740, 340], [1740, 893], [1430, 893]]),
  route('operations-domain', 'retrieval', 'green', [[1125, 936], [1125, 945], [545, 945], [545, 620], [605, 620]]),
  route('market-domain', 'retrieval', 'green', [[1335, 936], [1335, 960], [575, 960], [575, 635], [605, 635]]),
  route('retrieval', 'epistemic', 'blue', [[810, 597], [830, 597], [830, 497], [835, 497]]),
  route('epistemic', 'ontology-kernel', 'blue', [[1040, 497], [1090, 497]]),
  route('ontology-kernel', 'decision', 'purple', [[1192, 549], [1192, 710]]),
  route('decision', 'practice', 'purple', [[1090, 762], [1040, 762]]),
  route('practice', 'action-gateway', 'purple', [[937, 814], [937, 820], [1388, 820], [1388, 550], [1450, 550]]),
  route('action-gateway', 'verification', 'purple', [[1552, 583], [1552, 675]]),
  route('verification', 'practice', 'green', [[1655, 729], [1680, 729], [1680, 978], [812, 978], [812, 790], [835, 790]]),
  route('product-domain', 'ontology-kernel', 'soft', [[610, 893], [560, 893], [560, 430], [1160, 430], [1160, 445]]),
  route('device', 'ontology-kernel', 'soft', [[915, 850], [915, 846], [1320, 846], [1320, 420], [1225, 420], [1225, 445]]),
  route('operating-model', 'company-brain', 'soft', [[1590, 247], [1590, 320], [1000, 320], [1000, 348]]),
  route('registry', 'ontology-kernel', 'soft', [[720, 1055], [720, 1048], [1435, 1048], [1435, 520], [1295, 520]]),
  route('architecture-contract', 'registry', 'soft', [[1200, 1055], [1200, 1014], [760, 1014], [760, 1055]]),
  route('capability-governance', 'architecture-contract', 'soft', [[1500, 1055], [1500, 996], [1280, 996], [1280, 1055]]),
  route('postgres-qdrant', 'retrieval', 'soft', [[960, 1055], [960, 1032], [602, 1032], [602, 610], [605, 610]]),
  route('company-brain', 'h-engine', 'blue', [[1065, 410], [1065, 580]]),
  route('epistemic', 'company-brain', 'soft', [[880, 445], [880, 418], [800, 418], [800, 379], [830, 379]]),
  route('ontology-kernel', 'company-brain', 'soft', [[1245, 445], [1245, 405], [1130, 405], [1130, 379], [1110, 379]]),
  route('decision', 'company-brain', 'soft', [[1295, 762], [1375, 762], [1375, 390], [1110, 390]]),
  route('practice', 'company-brain', 'soft', [[835, 762], [815, 762], [815, 395], [830, 395]]),
])

export function companyOntologyWhiteboxRegistry() {
  const layers = [
    { id: 'z0-entry', label: '员工与经营入口', zDepth: 0, description: '请求、Goal、P2 与 WorkCase', visibility: 'visible' },
    { id: 'z1-authority', label: 'Authority & Retrieval', zDepth: 1, description: '权限判断、领域同步与最小证据包', visibility: 'visible' },
    { id: 'z2-brain', label: 'Company Brain Core', zDepth: 2, description: '认识、Ontology、领域、决策与实践', visibility: 'visible' },
    { id: 'z3-action', label: 'Action & Business Systems', zDepth: 3, description: '只读事实源与受控行动边界', visibility: 'visible' },
    { id: 'z4-verification', label: 'Verification & Learning', zDepth: 4, description: '三层结果验证和学习', visibility: 'visible' },
  ]
  const layerByDepth = new Map(layers.map((layer) => [layer.zDepth, layer]))
  const edges = COMPANY_WHITEBOX_EDGES.map(([from, to]) => ({
    id: `${from}:${to}`,
    from,
    to,
    relationType: 'architecture.flow',
    status: 'active',
    authorityVisibility: 'admin',
    dataVersion: 'goal6-whitebox-v2',
  }))
  const incoming = new Map()
  const outgoing = new Map()
  for (const edge of edges) {
    incoming.set(edge.to, [...(incoming.get(edge.to) || []), edge.id])
    outgoing.set(edge.from, [...(outgoing.get(edge.from) || []), edge.id])
  }
  const nodes = COMPANY_WHITEBOX_NODES.map((item, index) => ({
    ...item,
    runtimeComponent: item.runtimeSource,
    layerId: layerByDepth.get(item.depth)?.id || '',
    zDepth: item.depth,
    positionHint: { lane: item.layer, order: index, zDepth: item.depth },
    status: 'unknown',
    buildState: item.build === 'planned' ? 'planned' : 'accepted',
    incomingRelationIds: incoming.get(item.id) || [],
    outgoingRelationIds: outgoing.get(item.id) || [],
  }))
  return {
    schemaVersion: '1.2.0',
    contractVersion: COMPANY_ARCHITECTURE_CONTRACT_VERSION,
    contractTypes: ARCHITECTURE_CONTRACT_TYPES,
    focusPolicy: 'effective-viewport-center',
    inputPolicy: 'left-click-nodes-right-drag-canvas-trackpad-pan',
    nodes,
    edges,
    layers,
    depthPlanes: layers.map((layer) => ({ depth: layer.zDepth, label: layer.label, description: layer.description })),
    groups: [...new Set(nodes.map((item) => item.layer))].map((groupId) => ({ id: `group:${groupId}`, label: groupId, nodeIds: nodes.filter((item) => item.layer === groupId).map((item) => item.id), collapsed: false })),
    focus: { nodeId: '', locked: false, policy: 'effective-viewport-center' },
    selection: { nodeIds: [], primaryNodeId: '' },
    cameraState: { preset: 'front', position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 }, zoom: 1, layerSpacing: 1 },
    filter: { layerIds: layers.map((layer) => layer.id), statuses: ['ready', 'degraded', 'offline', 'unknown'], authorityVisibility: ['admin'], query: '', showAdjacentLayers: true },
    trace: { workCaseId: '', activeStage: '', stageNodeIds: [], updatedAt: null },
    viewModes: ARCHITECTURE_VIEW_MODES.map((item) => ({ ...item })),
    cameraPresets: [...ARCHITECTURE_CAMERA_PRESETS],
  }
}

export function companyOntologyWhiteboxMarkup() {
  return `<section class="wb-shell" aria-label="公司 AI Ontology 白盒架构">
  <div class="wb-toolbar">
    <div class="wb-view-tabs" role="tablist" aria-label="白盒观察模式">
      <button type="button" class="wb-view-tab on" data-wb-mode="overview" role="tab" aria-selected="true">总体架构</button>
      <button type="button" class="wb-view-tab" data-wb-mode="depth" role="tab" aria-selected="false">2.5D 纵深诊断</button>
      <button type="button" class="wb-view-tab" data-wb-mode="topology" role="tab" aria-selected="false" disabled title="本轮只固化协议，真 3D 在后续 Goal 实现">真 3D · 协议就绪</button>
    </div>
    <div class="wb-toolbar-note">左键优先点击卡片 · H 引擎 + Evidence + Ontology + Decision + Practice</div>
    <div class="wb-tools">
      <label class="wb-search"><span>查找</span><input type="search" data-wb-search list="wbNodeOptions" placeholder="节点名称"></label>
      <datalist id="wbNodeOptions">${COMPANY_WHITEBOX_NODES.map((item) => `<option value="${item.label}"></option>`).join('')}</datalist>
      <button type="button" class="wb-tool" data-wb-action="zoom-out" aria-label="缩小">−</button>
      <span class="wb-scale" data-wb-scale>100%</span>
      <button type="button" class="wb-tool" data-wb-action="zoom-in" aria-label="放大">＋</button>
      <button type="button" class="wb-tool wb-tool-text" data-wb-action="fit">适配全局</button>
      <button type="button" class="wb-tool wb-tool-text" data-wb-action="focus-lock" aria-pressed="false" disabled>选择节点后聚焦</button>
      <button type="button" class="wb-tool wb-tool-text" data-wb-action="clear">退出焦点</button>
    </div>
  </div>
  <div class="wb-stage">
    <div class="wb-viewport" id="wbViewport" tabindex="0" aria-label="左键点击卡片、双指平移、右键拖动画布、捏合缩放的公司大脑白盒画板">
      <div class="wb-world" id="wbWorld">
        <div class="wb-mode on" id="wbOverview" data-wb-mode-panel="overview"></div>
        <div class="wb-mode" id="wbDepth" data-wb-mode-panel="depth"></div>
      </div>
      <aside class="wb-drawer" id="wbDrawer" aria-live="polite">
        <button type="button" class="wb-drawer-close" data-wb-action="close-detail" aria-label="关闭详情">×</button>
        <div class="wb-detail-title" data-wb-detail="label">Company Brain Core</div>
        <div class="wb-detail-tech" data-wb-detail="technicalName"></div>
        <div class="wb-detail-badges"><span class="wb-badge accepted" data-wb-detail="build">已验收</span><span class="wb-badge runtime" data-wb-detail="runtime">运行状态</span></div>
        <p class="wb-detail-description" data-wb-detail="description"></p>
        <dl class="wb-detail-grid" data-wb-detail="facts"></dl>
        <div class="wb-detail-section"><b>直接关联</b><div class="wb-relations" data-wb-detail="relations"></div></div>
        <div class="wb-detail-section"><b>焦点策略</b><p>点击卡片后焦点始终位于扣除详情抽屉后的有效画布中心；右键拖动或双指平移会解锁位置，但保留选中状态。</p></div>
      </aside>
      <div class="wb-hint">左键点击卡片 · 双指平移 · 右键拖动画布 · 捏合缩放 · F 适配全局 · Esc 退出焦点</div>
    </div>
  </div>
</section>`
}

export function companyOntologyWhiteboxStyles() {
  return `
.wb-shell{border:1px solid var(--line);border-radius:16px;background:var(--panel);box-shadow:var(--shadow);overflow:hidden}
.wb-toolbar{min-height:52px;display:flex;align-items:center;gap:12px;padding:8px 10px 8px 13px;border-bottom:1px solid var(--line);background:color-mix(in srgb,var(--panel) 95%,var(--bg))}
.wb-view-tabs{display:flex;padding:3px;border:1px solid var(--line);border-radius:9px;background:var(--bg)}
.wb-view-tab{height:32px;padding:0 14px;border:0;border-radius:6px;background:transparent;color:var(--muted);font:inherit;font-size:12px;cursor:pointer}
.wb-view-tab.on{background:var(--panel);color:var(--text);font-weight:700;box-shadow:0 1px 5px rgba(17,24,39,.08)}
.wb-view-tab:disabled{cursor:not-allowed;opacity:.52}
.wb-toolbar-note{color:var(--muted);font-size:11px}
.wb-tools{margin-left:auto;display:flex;align-items:center;gap:3px}
.wb-search{height:32px;display:flex;align-items:center;gap:5px;margin-right:4px;padding:0 8px;border:1px solid var(--line);border-radius:7px;background:var(--panel);color:var(--muted);font-size:9px}
.wb-search input{width:118px;border:0;outline:0;background:transparent;color:var(--text);font:11px inherit}
.wb-tool{height:32px;min-width:32px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--muted);font:inherit;cursor:pointer}
.wb-tool:hover{border-color:var(--line);background:var(--panel);color:var(--text)}
.wb-tool-text{padding:0 9px;font-size:11px}
.wb-tool.on{border-color:#8eb0eb;background:#edf4ff;color:#315d9d}
.wb-tool:disabled{opacity:.45;cursor:not-allowed}
.wb-scale{min-width:46px;text-align:center;color:var(--muted);font:11px ui-monospace,SFMono-Regular,Menlo,monospace}
.wb-stage{position:relative}
.wb-viewport{position:relative;height:760px;overflow:hidden;outline:none;cursor:default;background-color:var(--bg);background-image:linear-gradient(var(--line) 1px,transparent 1px),linear-gradient(90deg,var(--line) 1px,transparent 1px),linear-gradient(color-mix(in srgb,var(--line) 38%,transparent) 1px,transparent 1px),linear-gradient(90deg,color-mix(in srgb,var(--line) 38%,transparent) 1px,transparent 1px);background-size:80px 80px,80px 80px,16px 16px,16px 16px;overscroll-behavior:contain;touch-action:none;user-select:none}
.wb-viewport:focus-visible{box-shadow:inset 0 0 0 2px #397cf5}
.wb-viewport.is-panning{cursor:grabbing}
.wb-world{position:absolute;left:0;top:0;width:1900px;height:1150px;transform-origin:0 0;will-change:transform}
.wb-world.is-focusing{transition:transform .38s cubic-bezier(.16,1,.3,1)}
.wb-mode{position:absolute;inset:0;display:none}
.wb-mode.on{display:block}
.wb-caption{position:absolute;left:30px;top:22px;z-index:18}
.wb-caption h3{margin:0;font-size:20px;letter-spacing:-.02em}
.wb-caption p{margin:4px 0 0;color:var(--muted);font-size:11px}
.wb-legend{position:absolute;right:28px;top:24px;display:flex;gap:6px;z-index:18}
.wb-legend span{padding:5px 8px;border:1px solid var(--line);border-radius:7px;background:color-mix(in srgb,var(--panel) 96%,transparent);color:var(--muted);font-size:9.5px}
.wb-node{position:absolute;display:flex;flex-direction:column;min-width:180px;min-height:84px;border:1px solid color-mix(in srgb,var(--line) 84%,var(--muted));border-radius:12px;background:color-mix(in srgb,var(--panel) 98%,var(--bg));box-shadow:0 6px 18px rgba(17,24,39,.065);padding:12px 13px;text-align:left;color:var(--text);font:inherit;cursor:pointer;transition:opacity .2s,border-color .2s,box-shadow .2s,transform .2s;z-index:10}
.wb-node:hover{border-color:color-mix(in srgb,#397cf5 52%,var(--line));box-shadow:0 11px 28px rgba(17,24,39,.12);transform:translateY(-2px)}
.wb-node:focus-visible{outline:3px solid color-mix(in srgb,#397cf5 70%,transparent);outline-offset:3px}
.wb-node.is-selected{border-color:#397cf5;box-shadow:0 0 0 4px rgba(57,124,245,.15),0 14px 32px rgba(57,124,245,.18);z-index:16}
.wb-node.is-related{border-color:#88adf2}
.wb-node.is-dim{opacity:.2}
.wb-node-head{display:flex;align-items:flex-start;gap:7px}
.wb-node-head b{font-size:12px;line-height:1.3}
.wb-build{margin-left:auto;padding:2px 6px;border-radius:999px;background:var(--green-bg);color:var(--green);font-size:8px;font-weight:800;white-space:nowrap}
.wb-build.planned{background:var(--gray-bg);color:var(--gray)}
.wb-node-tech{display:block;margin-top:5px;color:var(--muted);font:8.5px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wb-node-description{display:block;margin-top:6px;color:var(--muted);font-size:9.2px;line-height:1.45}
.wb-runtime{display:flex;align-items:center;gap:5px;margin-top:auto;padding-top:7px;color:var(--muted);font-size:8.5px}
.wb-runtime:before{content:"";width:6px;height:6px;border-radius:50%;background:var(--gray)}
.wb-runtime.ready:before{background:var(--green)}
.wb-runtime.degraded:before{background:var(--amber)}
.wb-runtime.offline:before{background:var(--red)}
.wb-overview-scene{position:absolute;inset:0}
.wb-overview-band{position:absolute;border:1px solid color-mix(in srgb,var(--line) 78%,transparent);border-radius:22px;background:color-mix(in srgb,var(--panel) 58%,transparent);z-index:1;pointer-events:none}
.wb-overview-band.entry{left:45px;top:78px;width:1810px;height:210px}
.wb-overview-band.sources{left:28px;top:330px;width:540px;height:620px;background:color-mix(in srgb,var(--green-bg) 25%,var(--panel))}
.wb-overview-band.brain{left:590px;top:322px;width:760px;height:628px;border-color:color-mix(in srgb,#397cf5 28%,var(--line));background:radial-gradient(circle at 62% 47%,color-mix(in srgb,#dce9ff 72%,var(--panel)),color-mix(in srgb,var(--panel) 84%,transparent) 66%);box-shadow:0 25px 70px rgba(57,124,245,.10)}
.wb-overview-band.action{left:1375px;top:330px;width:480px;height:620px;background:color-mix(in srgb,#eef3fb 44%,var(--panel))}
.wb-band-label{position:absolute;left:18px;top:14px;color:var(--muted);font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase}
.wb-band-copy{position:absolute;left:18px;top:35px;color:var(--muted);font-size:9px}
.wb-brain-title{position:absolute;display:flex;flex-direction:column;align-items:center;justify-content:center;border:1px solid color-mix(in srgb,#397cf5 38%,var(--line));border-radius:12px;background:color-mix(in srgb,#edf4ff 82%,var(--panel));color:var(--text);font:inherit;cursor:pointer;z-index:13;box-shadow:0 8px 24px rgba(57,124,245,.09)}
.wb-brain-title b{font-size:14px}.wb-brain-title span{margin-top:3px;color:var(--muted);font-size:8.5px}
.wb-brain-title:hover{border-color:#397cf5;box-shadow:0 12px 30px rgba(57,124,245,.15)}
.wb-brain-title:focus-visible{outline:3px solid color-mix(in srgb,#397cf5 70%,transparent);outline-offset:3px}
.wb-overview-band.brain.is-selected{border-color:#397cf5;box-shadow:0 0 0 5px rgba(57,124,245,.11),0 25px 70px rgba(57,124,245,.15)}
.wb-domain-list{position:absolute;left:1585px;top:410px;width:225px;display:grid;gap:10px;z-index:3;pointer-events:none}
.wb-domain{padding:13px;border:1px solid var(--line);border-radius:10px;background:color-mix(in srgb,var(--panel) 88%,transparent)}
.wb-domain b{display:block;font-size:10.5px}.wb-domain span{display:block;margin-top:4px;color:var(--muted);font-size:8.8px;line-height:1.45}
.wb-overview-lines{position:absolute;inset:0;width:1900px;height:1150px;overflow:visible;pointer-events:none;z-index:5}
.wb-edge-group{opacity:1;transition:opacity .2s}
.wb-edge-halo{fill:none;stroke:color-mix(in srgb,var(--panel) 94%,transparent);stroke-width:10;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.wb-line{fill:none;stroke:color-mix(in srgb,var(--muted) 58%,transparent);stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round;marker-end:url(#wbArrow);vector-effect:non-scaling-stroke;transition:opacity .2s,stroke .2s,stroke-width .2s}
.wb-line.blue{stroke:#4f7fc9;color:#4f7fc9}.wb-line.purple{stroke:#7659c4;color:#7659c4}.wb-line.green{stroke:#3b9369;color:#3b9369}.wb-line.soft{color:color-mix(in srgb,var(--muted) 58%,transparent);stroke-dasharray:6 7;opacity:.72}
.wb-edge-group.is-active .wb-line{stroke:#397cf5;stroke-width:3.4}.wb-edge-halo.is-active{stroke-width:13}
.wb-edge-group.is-dim{opacity:.08}
.wb-edge-halo.is-dim{opacity:.08}
.wb-depth-scene{position:absolute;inset:0;overflow:hidden}
.wb-depth-layout{position:absolute;left:52px;top:105px;width:1210px;height:735px}
.wb-depth-stack{position:absolute;left:10px;top:0;width:1080px;height:710px}
.wb-plane{position:absolute;width:1000px;height:126px;border:1px solid color-mix(in srgb,var(--line) 82%,transparent);border-radius:20px;background:linear-gradient(165deg,color-mix(in srgb,var(--panel) 98%,transparent),color-mix(in srgb,#edf4ff 30%,var(--panel)));box-shadow:0 18px 38px rgba(17,24,39,.085);pointer-events:none;transform-origin:center top;transition:opacity .25s,filter .25s,box-shadow .25s,transform .25s}
.wb-plane[data-depth="0"]{left:0;top:560px;transform:perspective(1100px) rotateX(8deg) rotateZ(-1.2deg) scale(1);z-index:5}
.wb-plane[data-depth="1"]{left:38px;top:430px;transform:perspective(1100px) rotateX(8deg) rotateZ(-1.2deg) scale(.96);z-index:4}
.wb-plane[data-depth="2"]{left:76px;top:300px;transform:perspective(1100px) rotateX(8deg) rotateZ(-1.2deg) scale(.92);z-index:3}
.wb-plane[data-depth="3"]{left:114px;top:170px;transform:perspective(1100px) rotateX(8deg) rotateZ(-1.2deg) scale(.88);z-index:2}
.wb-plane[data-depth="4"]{left:152px;top:40px;transform:perspective(1100px) rotateX(8deg) rotateZ(-1.2deg) scale(.84);z-index:1}
.wb-plane.is-dim{opacity:.14;filter:saturate(.45)}
.wb-plane.is-active{border-color:#397cf5;box-shadow:0 0 0 4px rgba(57,124,245,.14),0 30px 70px rgba(57,124,245,.18)}
.wb-plane-label{position:absolute;left:18px;top:13px;display:flex;flex-direction:column;gap:2px;color:var(--muted)}
.wb-plane-label b{font-size:10.5px;color:var(--text)}.wb-plane-label span{font-size:7.8px}
.wb-plane .wb-node{width:172px;height:82px;min-width:172px;min-height:82px;padding:9px 10px;pointer-events:auto;transform:none}
.wb-plane .wb-node-description{display:none}.wb-plane .wb-node-head b{font-size:10px}.wb-plane .wb-node-tech{font-size:7.5px}.wb-plane .wb-runtime{padding-top:4px;font-size:7.5px}
.wb-plane .wb-node:hover{transform:translateY(-4px)}
.wb-plane .wb-node:nth-of-type(1){left:76px;top:34px}.wb-plane .wb-node:nth-of-type(2){left:260px;top:34px}.wb-plane .wb-node:nth-of-type(3){left:444px;top:34px}.wb-plane .wb-node:nth-of-type(4){left:628px;top:34px}.wb-plane .wb-node:nth-of-type(5){left:812px;top:34px}
.wb-plane-brain{position:absolute;left:230px;top:30px;width:540px;height:86px;padding:13px 18px;border:1px solid color-mix(in srgb,#397cf5 35%,var(--line));border-radius:14px;background:radial-gradient(circle at 50% 50%,color-mix(in srgb,#dce9ff 74%,var(--panel)),color-mix(in srgb,var(--panel) 93%,transparent));color:var(--text);font:inherit;text-align:left;cursor:pointer;pointer-events:auto;box-shadow:0 14px 34px rgba(57,124,245,.14);transition:border-color .2s,box-shadow .2s,transform .2s}
.wb-plane-brain:hover{border-color:#397cf5;box-shadow:0 20px 46px rgba(57,124,245,.2);transform:translateY(-4px)}
.wb-plane-brain:focus-visible{outline:3px solid color-mix(in srgb,#397cf5 72%,transparent);outline-offset:4px}
.wb-plane-brain h4{margin:0;font-size:14px}.wb-plane-brain p{margin:3px 0 8px;color:var(--muted);font-size:8px;line-height:1.4}
.wb-plane-brain-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}.wb-plane-brain-grid span{padding:6px;border:1px solid color-mix(in srgb,#397cf5 22%,var(--line));border-radius:7px;background:color-mix(in srgb,#edf4ff 54%,var(--panel));font-size:7px;text-align:center}
.wb-trace-panel{position:absolute;right:24px;top:110px;bottom:65px;width:310px;border:1px solid var(--line);border-radius:14px;background:color-mix(in srgb,var(--panel) 97%,transparent);box-shadow:var(--shadow);padding:17px;z-index:20}
.wb-trace-panel h4{margin:0;font-size:14px}.wb-trace-panel>p{margin:5px 0;color:var(--muted);font-size:9px}.wb-trace-list{margin-top:12px}
.wb-trace-stage{display:grid;grid-template-columns:30px 1fr;gap:9px;position:relative}.wb-trace-stage:before{content:"";position:absolute;left:14px;top:23px;bottom:-12px;width:1px;background:var(--line)}.wb-trace-stage:last-child:before{display:none}
.wb-trace-number{width:29px;height:29px;border-radius:50%;display:grid;place-items:center;background:var(--gray-bg);color:var(--gray);font-size:8px;z-index:2}.wb-trace-stage.completed .wb-trace-number{background:var(--green-bg);color:var(--green)}.wb-trace-stage.active .wb-trace-number{background:#397cf5;color:#fff;box-shadow:0 0 0 5px rgba(57,124,245,.1)}
.wb-trace-text{padding:5px 0 11px}.wb-trace-text b{font-size:9.5px}.wb-trace-text span{display:block;margin-top:3px;color:var(--muted);font-size:8px}.wb-trace-stage.active .wb-trace-text b{color:#397cf5}
.wb-drawer{position:absolute;top:12px;right:12px;width:350px;max-height:calc(100% - 24px);overflow:auto;padding:18px;border:1px solid var(--line);border-radius:13px;background:color-mix(in srgb,var(--panel) 97%,transparent);box-shadow:0 18px 48px rgba(17,24,39,.16);backdrop-filter:blur(18px);transform:translateX(calc(100% + 28px));opacity:0;pointer-events:none;transition:transform .26s cubic-bezier(.16,1,.3,1),opacity .18s;z-index:30;user-select:text}
.wb-drawer.on{transform:none;opacity:1;pointer-events:auto}.wb-drawer-close{position:absolute;right:10px;top:7px;border:0;background:transparent;color:var(--muted);font-size:21px;cursor:pointer}
.wb-detail-title{padding-right:25px;font-size:17px;font-weight:750}.wb-detail-tech{margin-top:4px;color:var(--muted);font:9px ui-monospace,SFMono-Regular,Menlo,monospace}.wb-detail-badges{display:flex;gap:6px;margin-top:11px}
.wb-badge{padding:4px 8px;border-radius:999px;font-size:8.5px;font-weight:800}.wb-badge.accepted{background:var(--green-bg);color:var(--green)}.wb-badge.planned{background:var(--gray-bg);color:var(--gray)}.wb-badge.runtime{background:var(--gray-bg);color:var(--gray)}.wb-badge.runtime.ready{background:var(--green-bg);color:var(--green)}.wb-badge.runtime.degraded{background:var(--amber-bg);color:var(--amber)}.wb-badge.runtime.offline{background:var(--red-bg);color:var(--red)}
.wb-detail-description{margin:14px 0 0;padding:11px;border:1px solid color-mix(in srgb,#397cf5 18%,var(--line));border-radius:9px;background:color-mix(in srgb,#edf4ff 44%,var(--panel));color:var(--muted);font-size:10.5px;line-height:1.65}
.wb-detail-grid{display:grid;grid-template-columns:92px 1fr;gap:8px 10px;margin-top:14px;padding-top:14px;border-top:1px solid var(--line);font-size:9.5px}.wb-detail-grid dt{color:var(--muted)}.wb-detail-grid dd{margin:0;overflow-wrap:anywhere}
.wb-detail-section{margin-top:14px;padding-top:13px;border-top:1px solid var(--line)}.wb-detail-section>b{font-size:10px}.wb-detail-section p{margin:7px 0 0;color:var(--muted);font-size:9px;line-height:1.6}
.wb-relations{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}.wb-relation{padding:5px 7px;border:1px solid color-mix(in srgb,#397cf5 25%,var(--line));border-radius:6px;background:color-mix(in srgb,#edf4ff 42%,var(--panel));color:#58709b;font-size:8.5px;cursor:pointer}
.wb-hint{position:absolute;left:50%;bottom:12px;transform:translateX(-50%);padding:6px 9px;border:1px solid var(--line);border-radius:7px;background:color-mix(in srgb,var(--panel) 93%,transparent);color:var(--muted);font-size:8.5px;pointer-events:none;z-index:24;backdrop-filter:blur(8px)}
@media(max-width:1080px){.wb-toolbar-note{display:none}.wb-viewport{height:650px}.wb-trace-panel{display:none}}
@media(max-width:760px){.wb-toolbar{align-items:flex-start;flex-wrap:wrap}.wb-tools{width:100%;justify-content:flex-end}.wb-viewport{height:580px}.wb-view-tab[data-wb-mode="depth"]{display:none}.wb-drawer{position:absolute;width:calc(100% - 24px)}.wb-hint{display:none}}
`
}

export function companyOntologyWhiteboxScript() {
  const registry = JSON.stringify(companyOntologyWhiteboxRegistry()).replace(/</g, '\\u003c')
  const world = JSON.stringify(COMPANY_WHITEBOX_WORLD)
  const layout = JSON.stringify(COMPANY_WHITEBOX_OVERVIEW_LAYOUT).replace(/</g, '\\u003c')
  const routes = JSON.stringify(COMPANY_WHITEBOX_OVERVIEW_ROUTES).replace(/</g, '\\u003c')
  return `
const WB_REGISTRY=${registry};
const WB_WORLD=${world};
const WB_OVERVIEW_LAYOUT=${layout};
const WB_OVERVIEW_EDGES=${routes};
let WB_STATUS=null,WB_MODE='overview',WB_SELECTED='',WB_FOCUS_LOCKED=false,WB_PAN=null;
const WB_TRANSFORM={x:0,y:0,scale:1};
function wbEsc(value){return String(value==null?'':value).replace(/[&<>"']/g,function(ch){return({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]})}
function wbNode(id){return WB_REGISTRY.nodes.find(function(item){return item.id===id})}
function wbNodeMarkup(id,className,box){const item=wbNode(id);if(!item)return'';const style=box?' style="left:'+box.x+'px;top:'+box.y+'px;width:'+box.w+'px;height:'+box.h+'px"':'';return '<button type="button" class="wb-node '+(className||'')+'" data-wb-node="'+wbEsc(id)+'"'+style+' aria-label="查看 '+wbEsc(item.label)+' 详情"><span class="wb-node-head"><b>'+wbEsc(item.label)+'</b><span class="wb-build">已验收</span></span><span class="wb-node-tech">'+wbEsc(item.technicalName)+'</span><span class="wb-node-description">'+wbEsc(item.description)+'</span><span class="wb-runtime">等待实时状态</span></button>'}
function wbEdgePath(points){return points.map(function(point,index){if(index===0)return'M'+point[0]+' '+point[1];const previous=points[index-1];return point[1]===previous[1]?'H'+point[0]:'V'+point[1]}).join(' ')}
function wbEdgeMarkup(edge){const path=wbEdgePath(edge.points),route=edge.points.map(function(point){return point.join(',')}).join(' ');return '<g class="wb-edge-group" data-wb-from="'+wbEsc(edge.from)+'" data-wb-to="'+wbEsc(edge.to)+'" data-wb-route="'+wbEsc(route)+'"><path class="wb-line '+wbEsc(edge.tone||'')+'" d="'+path+'"></path></g>'}
function wbInstallEdgeHalos(root){const svg=root.querySelector('.wb-overview-lines');if(!svg||svg.querySelector('.wb-edge-halo'))return;const defs=svg.querySelector('defs'),halos=document.createDocumentFragment();svg.querySelectorAll('.wb-edge-group').forEach(function(group){const line=group.querySelector('.wb-line');if(!line)return;const halo=line.cloneNode(false);halo.setAttribute('class','wb-edge-halo');halo.dataset.wbFrom=group.dataset.wbFrom;halo.dataset.wbTo=group.dataset.wbTo;halos.appendChild(halo)});svg.insertBefore(halos,defs?defs.nextSibling:svg.firstChild)}
function wbBuildOverview(){const root=document.getElementById('wbOverview');if(!root)return;const nodeIds=['company-bot','goal-p2','h-lite','work-case','agent-core','authority','domain-connector','operating-model','feishu-knowledge','erp','erp-read-model','social','market-read-model','retrieval','epistemic','ontology-kernel','h-engine','practice','decision','product-domain','device','operations-domain','market-domain','action-gateway','verification','registry','postgres-qdrant','architecture-contract','capability-governance'],brain=WB_OVERVIEW_LAYOUT['company-brain'],brainStyle='left:'+brain.x+'px;top:'+brain.y+'px;width:'+brain.w+'px;height:'+brain.h+'px';root.innerHTML='<div class="wb-caption"><h3>Company Brain 中枢白盒</h3><p>领域只读事实经 Domain Connector 进入证据、Ontology、决策、实践与验证闭环。</p></div><div class="wb-legend"><span>蓝：证据与上下文</span><span>紫：决策与行动</span><span>绿：事实与验证</span><span>虚线：基础设施</span></div><div class="wb-overview-scene"><div class="wb-overview-band entry"><span class="wb-band-label">Entry & Orchestration</span><span class="wb-band-copy">员工入口、经营目标、领域接入与 Agent 编排</span></div><div class="wb-overview-band sources"><span class="wb-band-label">Operational World</span><span class="wb-band-copy">公司知识、ERP 与归一化市场事实</span></div><div class="wb-overview-band brain" data-wb-focus-node="company-brain"><span class="wb-band-label">Company Brain Core</span><span class="wb-band-copy">认识 → 本体 → 决策 → 实践</span></div><div class="wb-overview-band action"><span class="wb-band-label">Practice & Physical World</span><span class="wb-band-copy">领域对象、受控行动与结果回读</span></div><svg class="wb-overview-lines" viewBox="0 0 '+WB_WORLD.width+' '+WB_WORLD.height+'" aria-hidden="true"><defs><marker id="wbArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L10 5L0 10z" fill="context-stroke"></path></marker></defs>'+WB_OVERVIEW_EDGES.map(wbEdgeMarkup).join('')+'</svg><button type="button" class="wb-brain-title" style="'+brainStyle+'" data-wb-node="company-brain" aria-label="查看 Company Brain Core 详情"><b>Company Brain Core</b><span>Evidence + Ontology + Decision + Practice</span></button>'+nodeIds.map(function(id){return wbNodeMarkup(id,'',WB_OVERVIEW_LAYOUT[id])}).join('')+'</div>';wbBindNodes(root)}
function wbPlaneNodes(depth){return WB_REGISTRY.nodes.filter(function(item){return item.depth===depth&&item.id!=='company-brain'&&item.id!=='h-engine'}).slice(0,5)}
function wbBuildDepth(){const root=document.getElementById('wbDepth');if(!root)return;let planes='';WB_REGISTRY.depthPlanes.forEach(function(plane){let body='<div class="wb-plane-label"><b>Z'+plane.depth+' · '+wbEsc(plane.label)+'</b><span>'+wbEsc(plane.description)+'</span></div>';if(plane.depth===2){body+='<button type="button" class="wb-plane-brain" data-wb-node="company-brain"><h4>Company Brain Core</h4><p>H 引擎是计算 Runtime；Evidence、Ontology、Decision 和 Practice 共同构成公司大脑。</p><div class="wb-plane-brain-grid"><span>Evidence & Epistemic</span><span>Ontology Kernel</span><span>Scenario & Decision</span><span>Practice & Learning</span></div></button>'}else{wbPlaneNodes(plane.depth).forEach(function(item){body+=wbNodeMarkup(item.id,'')})}planes+='<section class="wb-plane" data-depth="'+plane.depth+'">'+body+'</section>'});root.innerHTML='<div class="wb-caption"><h3>WorkCase 纵深诊断</h3><p>卡片与所属 Z 平面保持一致透视；左键选择，双指或右键移动观察视角。</p></div><div class="wb-legend"><span>X：业务分支</span><span>Y：责任层</span><span>Z：执行深度</span></div><div class="wb-depth-scene"><div class="wb-depth-layout"><div class="wb-depth-stack">'+planes+'</div></div><aside class="wb-trace-panel"><h4 data-wb-trace="title">当前 WorkCase</h4><p data-wb-trace="summary">等待实时 WorkCase</p><div class="wb-trace-list" data-wb-trace="stages"></div></aside></div>';wbBindNodes(root)}
function wbComponentFor(item){if(!WB_STATUS||!item)return null;return WB_STATUS.components&&WB_STATUS.components[item.runtimeSource]||null}
function wbMilestone(item){if(!WB_STATUS||!item||!item.milestoneId)return null;return (WB_STATUS.milestones||[]).find(function(entry){return entry.id===item.milestoneId})||null}
function wbBuildDone(item){const milestone=wbMilestone(item);if(milestone)return milestone.done===true;if(item.build==='planned')return false;const component=wbComponentFor(item);return component?component.state==='ready':item.build==='accepted'}
function wbRuntimeState(item){const component=wbComponentFor(item);return component&&component.state||'unknown'}
function wbRuntimeLabel(item){const component=wbComponentFor(item);if(!component)return'等待实时状态';if(component.state==='ready')return'运行正常';if(component.state==='planned')return'契约就绪，待部署';if(component.state==='degraded')return'需要注意';if(component.state==='offline')return'离线';return'未上报'}
function wbUpdateNodeStates(){document.querySelectorAll('[data-wb-node]').forEach(function(element){const item=wbNode(element.dataset.wbNode);if(!item)return;const build=element.querySelector(':scope > .wb-node-head .wb-build'),runtime=element.querySelector(':scope > .wb-runtime');if(build){const done=wbBuildDone(item);build.textContent=done?'已验收':'待完成';build.className='wb-build '+(done?'accepted':'planned')}if(runtime){const state=wbRuntimeState(item);runtime.textContent=wbRuntimeLabel(item);runtime.className='wb-runtime '+state}});wbUpdateTrace();wbApplySelection()}
function wbTraceStageLabel(type){return({intake:'Intake',scope:'Scope',authority:'Authority',context:'Context',evidence:'Evidence',synthesis:'Synthesis',response:'Response',decision:'Decision',plan:'Plan',execution:'Execution',verification:'Verification',learning:'Learning'})[type]||type}
function wbUpdateTrace(){const title=document.querySelector('[data-wb-trace="title"]'),summary=document.querySelector('[data-wb-trace="summary"]'),root=document.querySelector('[data-wb-trace="stages"]');if(!title||!summary||!root)return;const cases=WB_STATUS&&WB_STATUS.components&&WB_STATUS.components.workProtocol&&WB_STATUS.components.workProtocol.recentCases||[],current=cases[0];if(!current){title.textContent='当前 WorkCase';summary.textContent='暂无运行记录';root.innerHTML='';return}title.textContent='当前 WorkCase · '+String(current.caseId||'').slice(0,8);summary.textContent='模式 '+current.workMode+' · Evidence '+current.evidenceCount;root.innerHTML=(current.stages||[]).map(function(stage,index){return'<div class="wb-trace-stage '+wbEsc(stage.status)+'"><div class="wb-trace-number">'+(index+1)+'</div><div class="wb-trace-text"><b>'+wbEsc(wbTraceStageLabel(stage.stageType))+'</b><span>'+wbEsc(stage.status)+(stage.blockReasonCode?' · '+wbEsc(stage.blockReasonCode):'')+'</span></div></div>'}).join('');const active=(current.stages||[]).find(function(stage){return stage.status==='active'||stage.status==='blocked'});document.querySelectorAll('.wb-plane').forEach(function(plane){plane.classList.remove('is-active')});if(active){const depth=active.stageType==='authority'||active.stageType==='context'||active.stageType==='evidence'?1:active.stageType==='decision'||active.stageType==='synthesis'||active.stageType==='response'?2:active.stageType==='plan'||active.stageType==='execution'?3:active.stageType==='verification'||active.stageType==='learning'?4:0;const plane=document.querySelector('.wb-plane[data-depth="'+depth+'"]');if(plane)plane.classList.add('is-active')}}
function wbFacts(item){
  const components=WB_STATUS&&WB_STATUS.components||{},facts=[];
  const registry=components.registry||{},domain=components.domain||{};
  facts.push(['建设状态',wbBuildDone(item)?'已真实验收':'仍有业务门禁'],['运行状态',wbRuntimeLabel(item)]);
  if(item.id==='company-brain'||item.id==='agent-core')facts.push(['Agent Core',components.agentCore?components.agentCore.contractVersion:'unknown'],['并发',components.agentCore?(components.agentCore.active+'/'+components.agentCore.maxConcurrency):'unknown'],['队列',components.agentCore?(components.agentCore.queued+'/'+components.agentCore.maxQueue):'unknown']);
  if(item.id==='h-engine'||item.id==='company-brain')facts.push(['H 引擎',components.hEngine?components.hEngine.model:'unknown'],['Runtime',components.hEngine?components.hEngine.runtimeMode:'unknown']);
  if(item.id==='capability-governance')facts.push(['契约版本',components.capabilityGovernance?components.capabilityGovernance.contractVersion:'unknown'],['核心能力遮蔽',components.capabilityGovernance&&components.capabilityGovernance.corePersonalShadowDenied?'禁止':'unknown'],['执行快照',components.capabilityGovernance&&components.capabilityGovernance.executionSnapshotRequired?'强制':'unknown']);
  if(item.id==='retrieval'||item.id==='authority'||item.id==='feishu-knowledge')facts.push(['已索引',components.knowledge?components.knowledge.indexed:0],['ACL 阻断',components.knowledge?components.knowledge.aclBlocked:0],['最近同步',components.knowledge&&components.knowledge.lastSyncAt?new Date(components.knowledge.lastSyncAt).toLocaleString('zh-CN',{hour12:false}):'暂无']);
  if(item.id==='ontology-kernel'||item.id==='registry'||item.id==='operating-model'||item.id==='architecture-contract'||item.layer==='domain')facts.push(['Schema',registry.schemaVersion||'unknown'],['Ontology 元素',registry.elements||0]);
  if(item.runtimeSource==='domain')facts.push(['Connector',domain.version||'unknown'],['ERP 记录',domain.erpRecords||0],['市场记录',domain.marketRecords||0],['接入模式',domain.status||'unknown']);
  if(item.id==='ontology-kernel'||item.id==='registry')facts.push(['定义 Hash',registry.contentHash||'unknown']);
  if(item.id==='operating-model')facts.push(['工作协议',components.workProtocol?components.workProtocol.protocolVersion:'unknown'],['实践协议',components.practiceProtocol?components.practiceProtocol.protocolVersion:'unknown']);
  if(item.id==='architecture-contract')facts.push(['显示协议',WB_REGISTRY.contractVersion],['真 3D',WB_REGISTRY.viewModes.find(function(mode){return mode.id==='topology-3d'}).availability],['降级模式','diagnostic-2.5d']);
  if(item.id==='decision'||item.id==='practice'||item.id==='verification'||item.id==='goal-p2')facts.push(['目标已验证',components.practiceProtocol?components.practiceProtocol.goalVerified:0],['Learning',components.practiceProtocol?components.practiceProtocol.learningRecorded:0],['协议',components.practiceProtocol?components.practiceProtocol.protocolVersion:'unknown']);
  return facts
}
function wbRelations(id){const result=[];WB_REGISTRY.edges.forEach(function(edge){if(edge.to===id)result.push({id:edge.from,prefix:'↑'});if(edge.from===id)result.push({id:edge.to,prefix:'↓'})});return result}
function wbOpenDetail(id){const item=wbNode(id);if(!item)return;WB_SELECTED=id;WB_FOCUS_LOCKED=true;const drawer=document.getElementById('wbDrawer');drawer.classList.add('on');const set=function(name,value){const element=drawer.querySelector('[data-wb-detail="'+name+'"]');if(element)element.textContent=value};set('label',item.label);set('technicalName',item.technicalName);set('description',item.description);const build=drawer.querySelector('[data-wb-detail="build"]'),runtime=drawer.querySelector('[data-wb-detail="runtime"]'),done=wbBuildDone(item),state=wbRuntimeState(item);build.textContent=done?'已真实验收':'待完成';build.className='wb-badge '+(done?'accepted':'planned');runtime.textContent=wbRuntimeLabel(item);runtime.className='wb-badge runtime '+state;drawer.querySelector('[data-wb-detail="facts"]').innerHTML=wbFacts(item).map(function(pair){return'<dt>'+wbEsc(pair[0])+'</dt><dd>'+wbEsc(pair[1])+'</dd>'}).join('');drawer.querySelector('[data-wb-detail="relations"]').innerHTML=wbRelations(id).map(function(relation){const target=wbNode(relation.id);return'<button type="button" class="wb-relation" data-wb-related="'+wbEsc(relation.id)+'">'+relation.prefix+' '+wbEsc(target?target.label:relation.id)+'</button>'}).join('');drawer.querySelectorAll('[data-wb-related]').forEach(function(button){button.onclick=function(){wbOpenDetail(button.dataset.wbRelated)}});wbSyncFocusControl();wbApplySelection();requestAnimationFrame(function(){setTimeout(wbFocusSelected,30)})}
function wbApplySelection(){const relations=new Set();if(WB_SELECTED){wbRelations(WB_SELECTED).forEach(function(relation){relations.add(relation.id)})}document.querySelectorAll('[data-wb-node],[data-wb-focus-node]').forEach(function(element){const id=element.dataset.wbNode||element.dataset.wbFocusNode;element.classList.toggle('is-selected',id===WB_SELECTED);element.classList.toggle('is-related',Boolean(WB_SELECTED&&relations.has(id)));element.classList.toggle('is-dim',Boolean(WB_SELECTED&&id!==WB_SELECTED&&!relations.has(id)))});document.querySelectorAll('.wb-edge-group,.wb-edge-halo').forEach(function(edge){const active=WB_SELECTED&&(edge.dataset.wbFrom===WB_SELECTED||edge.dataset.wbTo===WB_SELECTED);edge.classList.toggle('is-active',Boolean(active));edge.classList.toggle('is-dim',Boolean(WB_SELECTED&&!active))});document.querySelectorAll('.wb-plane').forEach(function(plane){if(WB_MODE!=='depth'||!WB_SELECTED){plane.classList.remove('is-dim');return}const selected=wbNode(WB_SELECTED),depth=selected&&selected.depth;plane.classList.toggle('is-dim',Number(plane.dataset.depth)!==Number(depth));plane.classList.toggle('is-active',Number(plane.dataset.depth)===Number(depth))})}
function wbBindNodes(root){wbInstallEdgeHalos(root);root.querySelectorAll('[data-wb-node]').forEach(function(element){const id=element.dataset.wbNode;element.addEventListener('click',function(event){if(event.button!==0)return;event.stopPropagation();wbOpenDetail(id)});element.addEventListener('dblclick',function(event){event.preventDefault();event.stopPropagation();wbOpenDetail(id)})});wbUpdateNodeStates()}
function wbSyncFocusControl(){const button=document.querySelector('[data-wb-action="focus-lock"]'),enabled=Boolean(WB_SELECTED);if(!button)return;button.disabled=!enabled;button.classList.toggle('on',WB_FOCUS_LOCKED);button.setAttribute('aria-pressed',String(WB_FOCUS_LOCKED));button.textContent=!enabled?'选择节点后聚焦':WB_FOCUS_LOCKED?'焦点已锁定':'重新居中'}
function wbUnlockFocus(){if(!WB_FOCUS_LOCKED)return;WB_FOCUS_LOCKED=false;wbSyncFocusControl()}
function wbApplyTransform(focus){const world=document.getElementById('wbWorld');if(!world)return;world.classList.toggle('is-focusing',Boolean(focus));world.style.transform='translate('+WB_TRANSFORM.x+'px,'+WB_TRANSFORM.y+'px) scale('+WB_TRANSFORM.scale+')';const scale=document.querySelector('[data-wb-scale]');if(scale)scale.textContent=Math.round(WB_TRANSFORM.scale*100)+'%';if(focus)setTimeout(function(){world.classList.remove('is-focusing')},420)}
function wbEffectiveCenter(){const viewport=document.getElementById('wbViewport'),drawer=document.getElementById('wbDrawer'),drawerWidth=drawer.classList.contains('on')?drawer.offsetWidth+24:0;return{x:(viewport.clientWidth-drawerWidth)/2,y:viewport.clientHeight/2}}
function wbFocusSelected(settle){if(!WB_SELECTED||!WB_FOCUS_LOCKED)return;const panel=document.querySelector('[data-wb-mode-panel="'+WB_MODE+'"]'),targets=panel&&Array.from(panel.querySelectorAll('[data-wb-node],[data-wb-focus-node]')).filter(function(element){return(element.dataset.wbNode||element.dataset.wbFocusNode)===WB_SELECTED}),target=targets&&targets.find(function(element){return element.matches('button')})||targets&&targets[0];if(!target)return;const viewport=document.getElementById('wbViewport'),viewportRect=viewport.getBoundingClientRect(),targetRect=target.getBoundingClientRect(),center=wbEffectiveCenter(),targetX=viewportRect.left+center.x,targetY=viewportRect.top+center.y;WB_TRANSFORM.x+=targetX-(targetRect.left+targetRect.width/2);WB_TRANSFORM.y+=targetY-(targetRect.top+targetRect.height/2);wbApplyTransform(!settle);if(!settle)setTimeout(function(){wbFocusSelected(true)},410)}
function wbFit(){const viewport=document.getElementById('wbViewport'),world=document.getElementById('wbWorld');if(!viewport||!world)return;viewport.scrollLeft=0;viewport.scrollTop=0;const pad=28,drawer=document.getElementById('wbDrawer'),usableWidth=viewport.clientWidth-(drawer.classList.contains('on')?drawer.offsetWidth+24:0);WB_TRANSFORM.scale=Math.max(.38,Math.min(1,(usableWidth-pad*2)/WB_WORLD.width,(viewport.clientHeight-pad*2)/WB_WORLD.height));WB_TRANSFORM.x=(usableWidth-WB_WORLD.width*WB_TRANSFORM.scale)/2;WB_TRANSFORM.y=(viewport.clientHeight-WB_WORLD.height*WB_TRANSFORM.scale)/2;wbApplyTransform(true);if(WB_FOCUS_LOCKED)setTimeout(wbFocusSelected,430)}
function wbZoom(multiplier,clientX,clientY){const viewport=document.getElementById('wbViewport'),rect=viewport.getBoundingClientRect(),focus=WB_FOCUS_LOCKED?wbEffectiveCenter():{x:clientX==null?rect.width/2:clientX-rect.left,y:clientY==null?rect.height/2:clientY-rect.top},old=WB_TRANSFORM.scale,next=Math.max(.38,Math.min(1.7,old*multiplier)),worldX=(focus.x-WB_TRANSFORM.x)/old,worldY=(focus.y-WB_TRANSFORM.y)/old;WB_TRANSFORM.scale=next;WB_TRANSFORM.x=focus.x-worldX*next;WB_TRANSFORM.y=focus.y-worldY*next;wbApplyTransform(false);if(WB_FOCUS_LOCKED)requestAnimationFrame(wbFocusSelected)}
function wbClearFocus(){WB_SELECTED='';WB_FOCUS_LOCKED=false;document.getElementById('wbDrawer').classList.remove('on');wbSyncFocusControl();wbApplySelection();wbUpdateTrace()}
function wbSwitchMode(mode){if(!['overview','depth'].includes(mode))return;WB_MODE=mode;document.querySelectorAll('[data-wb-mode-panel]').forEach(function(panel){panel.classList.toggle('on',panel.dataset.wbModePanel===mode)});document.querySelectorAll('[data-wb-mode]').forEach(function(button){const active=button.dataset.wbMode===mode;button.classList.toggle('on',active);button.setAttribute('aria-selected',String(active))});wbFit()}
function wbSearchNode(value){const query=String(value||'').trim().toLowerCase();if(!query)return;const item=WB_REGISTRY.nodes.find(function(node){return[node.id,node.label,node.technicalName,node.ontologyObjectType].some(function(field){return String(field||'').toLowerCase()===query})})||WB_REGISTRY.nodes.find(function(node){return[node.id,node.label,node.technicalName,node.ontologyObjectType].some(function(field){return String(field||'').toLowerCase().includes(query)})});if(!item)return;wbSwitchMode('overview');wbOpenDetail(item.id)}
function wbBind(){const viewport=document.getElementById('wbViewport'),search=document.querySelector('[data-wb-search]');document.querySelectorAll('[data-wb-mode]').forEach(function(button){button.onclick=function(){wbSwitchMode(button.dataset.wbMode)}});if(search){search.addEventListener('change',function(){wbSearchNode(search.value)});search.addEventListener('keydown',function(event){if(event.key==='Enter'){event.preventDefault();wbSearchNode(search.value)}})}document.querySelector('[data-wb-action="zoom-out"]').onclick=function(){wbZoom(.88)};document.querySelector('[data-wb-action="zoom-in"]').onclick=function(){wbZoom(1.14)};document.querySelector('[data-wb-action="fit"]').onclick=wbFit;document.querySelector('[data-wb-action="focus-lock"]').onclick=function(){if(!WB_SELECTED)return;if(WB_FOCUS_LOCKED){wbUnlockFocus();return}WB_FOCUS_LOCKED=true;wbSyncFocusControl();wbFocusSelected()};document.querySelector('[data-wb-action="clear"]').onclick=wbClearFocus;document.querySelector('[data-wb-action="close-detail"]').onclick=wbClearFocus;viewport.addEventListener('contextmenu',function(event){event.preventDefault()});viewport.addEventListener('pointerdown',function(event){if(event.button!==2)return;event.preventDefault();wbUnlockFocus();WB_PAN={id:event.pointerId,x:event.clientX,y:event.clientY,tx:WB_TRANSFORM.x,ty:WB_TRANSFORM.y};viewport.setPointerCapture(event.pointerId);viewport.classList.add('is-panning')});viewport.addEventListener('pointermove',function(event){if(!WB_PAN||WB_PAN.id!==event.pointerId)return;WB_TRANSFORM.x=WB_PAN.tx+event.clientX-WB_PAN.x;WB_TRANSFORM.y=WB_PAN.ty+event.clientY-WB_PAN.y;wbApplyTransform(false)});const stop=function(event){if(!WB_PAN||event&&WB_PAN.id!==event.pointerId)return;WB_PAN=null;viewport.classList.remove('is-panning')};viewport.addEventListener('pointerup',stop);viewport.addEventListener('pointercancel',stop);viewport.addEventListener('wheel',function(event){event.preventDefault();if(event.ctrlKey||event.metaKey){wbZoom(event.deltaY<0?1.08:.92,event.clientX,event.clientY);return}wbUnlockFocus();WB_TRANSFORM.x-=event.deltaX;WB_TRANSFORM.y-=event.deltaY;wbApplyTransform(false)},{passive:false});viewport.addEventListener('keydown',function(event){if(event.key==='Escape'){wbClearFocus();return}if(event.key==='f'||event.key==='F'){event.preventDefault();wbFit();return}if(event.key==='+'||event.key==='='){event.preventDefault();wbZoom(1.14);return}if(event.key==='-'){event.preventDefault();wbZoom(.88)}});window.addEventListener('keydown',function(event){if(event.key==='Escape'&&!viewport.contains(event.target))wbClearFocus()});window.addEventListener('resize',function(){if(WB_FOCUS_LOCKED)requestAnimationFrame(wbFocusSelected);else requestAnimationFrame(wbFit)});wbSyncFocusControl()}
wbBuildOverview();wbBuildDepth();wbBind();requestAnimationFrame(wbFit);
`
}
