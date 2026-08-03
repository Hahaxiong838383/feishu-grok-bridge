export const ARCHITECTURE_CANVAS = Object.freeze({ width: 1900, height: 1180 })

export const ARCHITECTURE_LAYERS = Object.freeze([
  { id: 'access', label: '入口与控制面', description: '用户、飞书和管理员进入 H 平台的入口。', y: 38, height: 360 },
  { id: 'execution', label: '任务执行主链', description: '从租户上下文、策略、调度到真实引擎执行。', y: 420, height: 300 },
  { id: 'capability', label: '平台能力与可靠性', description: '权限、记忆、Skills、送达、恢复和主动能力。', y: 742, height: 388 },
])

const component = (value) => Object.freeze({
  maturity: 'production',
  baseStatus: 'configured',
  h: 118,
  protocols: [],
  codeFiles: [],
  inputs: [],
  outputs: [],
  dependencies: [],
  ...value,
})

export const ARCHITECTURE_COMPONENTS = Object.freeze([
  component({
    id: 'feishu-ingress', label: '飞书 Bot / 卡片', technicalName: 'Feishu WebSocket Ingress', layer: 'access', x: 54, y: 104, w: 228,
    humanDescription: '接收用户私聊、群聊、图片、文件和卡片按钮，把飞书事件送进统一 Bridge。',
    process: 'Bridge', protocols: ['feishu-ws', 'card-callback'], codeFiles: ['bridge.mjs', 'lib/message-parse.mjs', 'lib/media-inbound.mjs'],
    inputs: ['飞书消息与事件'], outputs: ['标准化入站任务'], source: '执行站点 Runtime Report',
  }),
  component({
    id: 'web-console', label: '管理台 / 用户后台', technicalName: 'Server-rendered Web Console', layer: 'access', x: 54, y: 252, w: 228,
    humanDescription: '让管理员和用户查看 Bot、订阅、记忆、Skills、恢复、性能与系统架构。',
    process: 'Control Plane', protocols: ['browser-https', 'admin-json', 'sse'], codeFiles: ['control-plane/lib/html.mjs'],
    inputs: ['浏览器操作'], outputs: ['管理指令与可视化'], source: '当前页面请求',
  }),
  component({
    id: 'bridge', label: 'Bridge 消息入口', technicalName: 'bridge.mjs', layer: 'access', x: 330, y: 104, w: 228,
    humanDescription: 'H 平台执行主入口：识别消息、去重、合并附件、装配上下文并启动任务。',
    process: 'Bridge', protocols: ['feishu-ws', 'internal-json'], codeFiles: ['bridge.mjs', 'lib/dedupe.mjs', 'lib/inbound-debounce.mjs'],
    inputs: ['飞书入站任务'], outputs: ['带租户上下文的任务'], dependencies: ['feishu-ingress'], source: 'Bridge Health',
  }),
  component({
    id: 'control-plane', label: 'H 控制面', technicalName: 'control-plane/server.mjs', layer: 'access', x: 330, y: 252, w: 228,
    humanDescription: '管理用户、Bot、订阅、站点、租约、Skills 和运行报告，并向管理台提供 API。',
    process: 'Control Plane', protocols: ['browser-https', 'admin-json', 'internal-json', 'sse'], codeFiles: ['control-plane/server.mjs'],
    inputs: ['管理操作与执行站点上报'], outputs: ['配置、租约与脱敏快照'], dependencies: ['web-console'], source: '当前控制面实例',
  }),
  component({
    id: 'tenant-context', label: '租户与 Bot 上下文', technicalName: 'App Registry / Session Context', layer: 'access', x: 606, y: 104, w: 228,
    humanDescription: '把用户、Bot、订阅、会话和执行站点绑定成不可混淆的任务上下文。',
    process: 'Bridge + Control Plane', protocols: ['internal-json'], codeFiles: ['lib/app-registry.mjs', 'lib/session-key.mjs', 'control-plane/lib/store.mjs'],
    inputs: ['Bot 与用户身份'], outputs: ['租户任务上下文'], dependencies: ['bridge', 'control-plane'], source: 'Users + App Registry',
  }),
  component({
    id: 'app-placement', label: '多站点唯一租约', technicalName: 'App Placement Lease', layer: 'access', x: 606, y: 252, w: 228,
    humanDescription: '确保同一个飞书 App 任意时刻只由一个站点持有长连接，避免双回复。',
    process: 'Bridge + Control Plane', protocols: ['lease-http'], codeFiles: ['lib/app-placement.mjs', 'control-plane/lib/app-placement-store.mjs'],
    inputs: ['Bot 站点分配'], outputs: ['claim / renew / release 租约'], dependencies: ['control-plane', 'tenant-context'], source: 'App Placement Lease',
  }),
  component({
    id: 'tenant-lifecycle', label: '租户开通与生命周期', technicalName: 'Registration / Person / Bot Lifecycle', layer: 'access', x: 882, y: 104, w: 228,
    humanDescription: '扫码创建或升级 Bot，自动识别人、部门与 Bot 归属，并管理激活、停用和资料更新。',
    process: 'Control Plane', protocols: ['oauth-device-flow', 'internal-json'], codeFiles: ['control-plane/lib/feishu-register.mjs', 'control-plane/lib/register-flows.mjs', 'control-plane/lib/feishu-identity.mjs', 'control-plane/lib/store.mjs'],
    inputs: ['扫码授权、飞书身份与管理员操作'], outputs: ['Person / Bot / 租户登记记录'], dependencies: ['control-plane'], source: 'Users + Persons Store + Registration Flow',
  }),
  component({
    id: 'subscription-vault', label: 'BYOS 订阅与凭据保险库', technicalName: 'Person Subscription / Encrypted Vault', layer: 'access', x: 882, y: 252, w: 228,
    humanDescription: '同一人的多个 Bot 共享一份订阅状态，凭据加密存储并自动刷新，执行面只拿到需要的短时访问数据。',
    process: 'Control Plane', protocols: ['encrypted-vault', 'internal-json'], codeFiles: ['control-plane/lib/person-subs.mjs', 'control-plane/lib/vault.mjs', 'control-plane/lib/token-manager.mjs', 'control-plane/lib/providers.mjs'],
    inputs: ['用户绑定的模型订阅'], outputs: ['按 Person 隔离的可用订阅与执行凭据'], dependencies: ['tenant-lifecycle', 'control-plane'], source: 'Person Subscription State + Vault Metadata',
  }),
  component({
    id: 'behavior-parity', label: '全租户行为一致性', technicalName: 'Shared Bot Behavior Contract', layer: 'access', x: 1140, y: 104, w: 228,
    humanDescription: '所有租户 Bot 共用同一套任务、权限、记忆、送达、恢复和自进化机制，修复一次必须全平台生效。',
    process: 'Bridge + Runner Worker', protocols: ['internal-json'], codeFiles: ['lib/bot-behavior-contract.mjs', 'lib/app-registry.mjs', 'lib/profile-topology.mjs', 'lib/skills-sync.mjs'],
    inputs: ['共享机制版本与租户上下文'], outputs: ['统一行为契约与引擎适配边界'], dependencies: ['tenant-context', 'tenant-lifecycle'], source: 'Behavior Contract Version + Runtime Report',
  }),
  component({
    id: 'policy-engine', label: '权限与行为规则', technicalName: 'Behavior Contract / Policy Engine', layer: 'execution', x: 606, y: 474, w: 228,
    humanDescription: '统一约束所有 Bot 的任务模式、权限、恢复、送达、记忆和错误脱敏行为。',
    process: 'Bridge', protocols: ['internal-json'], codeFiles: ['lib/bot-behavior-contract.mjs', 'lib/task-hints.mjs', 'poc/mini-ab/lib/policy-engine.mjs'],
    inputs: ['租户上下文与任务'], outputs: ['允许的执行路径与规则'], dependencies: ['tenant-context'], source: '共享行为契约与策略代码',
  }),
  component({
    id: 'task-orchestrator', label: '任务分类与公平调度', technicalName: 'Task Orchestrator', layer: 'execution', x: 882, y: 474, w: 252,
    humanDescription: '判断 short/full，管理会话并发、前台转后台、全平台容量和公平排队。',
    process: 'Bridge', protocols: ['internal-json'], codeFiles: ['lib/task-budget.mjs', 'lib/session-queue.mjs', 'lib/fair-capacity-scheduler.mjs', 'lib/foreground-yield-controller.mjs', 'lib/background-tasks.mjs'],
    inputs: ['合规任务'], outputs: ['带执行租约的 Runner 请求'], dependencies: ['policy-engine', 'app-placement', 'profile-rules', 'skills-system'], source: 'Runtime Report + Scheduler Snapshot',
  }),
  component({
    id: 'runner-worker', label: 'Runner Worker', technicalName: 'runner-worker.mjs / IPC v1', layer: 'execution', x: 1416, y: 474, w: 228,
    humanDescription: '独立承接真实模型任务，提供 ACK、进度、取消、超时、心跳和断线恢复。',
    process: 'Runner Worker', protocols: ['unix-jsonl', 'runner-rpc'], codeFiles: ['runner-worker.mjs', 'lib/runner-worker-ipc.mjs', 'lib/runner-rpc.mjs', 'lib/runner-adapter.mjs'],
    inputs: ['Runner 请求'], outputs: ['模型结果、进度和执行状态'], dependencies: ['task-orchestrator', 'isolation'], source: '执行站点 Runtime Report',
  }),
  component({
    id: 'h-engine', label: 'H 引擎 Runner', technicalName: 'lib/grok-runner.mjs', layer: 'execution', x: 1680, y: 430, w: 176, h: 90,
    humanDescription: '使用 H 引擎执行复杂任务，并维护可恢复的会话与进度。',
    process: 'Runner Worker', protocols: ['subprocess-stdio'], codeFiles: ['lib/grok-runner.mjs', 'lib/grok-session.mjs'],
    inputs: ['任务与会话上下文'], outputs: ['H 引擎执行结果'], dependencies: ['runner-worker'], source: '等待引擎独立探针',
  }),
  component({
    id: 'kimi-engine', label: 'Kimi Runner', technicalName: 'lib/kimi-runner.mjs', layer: 'execution', x: 1680, y: 526, w: 176, h: 90,
    humanDescription: '使用用户自己的 Kimi Code 订阅执行任务，返回统一 Runner 结果。',
    process: 'Runner Worker', protocols: ['subprocess-stdio'], codeFiles: ['lib/kimi-runner.mjs', 'lib/kimi-model.mjs'],
    inputs: ['任务与 Kimi 订阅'], outputs: ['统一 Runner 结果'], dependencies: ['runner-worker'], source: '等待引擎独立探针',
  }),
  component({
    id: 'omp-engine', label: 'OMP 国产引擎适配', technicalName: 'lib/omp-runner.mjs', layer: 'execution', x: 1680, y: 622, w: 176, h: 90,
    humanDescription: '适配智谱、MiniMax 等订阅，把不同协议收敛为同一执行接口。',
    process: 'Runner Worker', protocols: ['subprocess-stdio'], codeFiles: ['lib/omp-runner.mjs', 'lib/omp-harness.mjs'],
    inputs: ['任务与国产订阅'], outputs: ['统一 Runner 结果'], dependencies: ['runner-worker'], source: '等待引擎独立探针',
  }),
  component({
    id: 'action-permission', label: '动作与权限网关', technicalName: 'Permission Broker / Action Gateway', layer: 'capability', x: 1416, y: 790, w: 228,
    humanDescription: '外部动作统一检查权限；缺权主动发卡，授权后继续原任务，不要求用户重发。',
    process: 'Bridge + Gateway', protocols: ['lark-cli', 'mcp', 'card-callback'], codeFiles: ['lib/lark-auth-broker.mjs', 'lib/lark-scope-card.mjs', 'lib/interactive-wait.mjs', 'poc/mini-ab/lib/action-gateway.mjs'],
    inputs: ['Action Intent 与权限错误'], outputs: ['已授权动作或用户操作卡'], dependencies: ['runner-worker', 'policy-engine'], source: '共享权限链路；强制网关仍在演进',
  }),
  component({
    id: 'feishu-capabilities', label: '飞书能力出口', technicalName: 'Feishu API / lark-cli / MCP', layer: 'capability', x: 1680, y: 790, w: 176,
    humanDescription: '执行消息、卡片、通讯录、日历、文档、任务、多维表格等飞书操作。',
    process: 'Bridge + Tooling', protocols: ['feishu-api', 'lark-cli', 'mcp'], codeFiles: ['lib/feishu-send.mjs', 'lib/lark-base-adapter.mjs', 'lib/directory-lookup.mjs'],
    inputs: ['已授权飞书动作'], outputs: ['飞书结果与 message ID'], dependencies: ['action-permission', 'durable-state'], source: '飞书 ACK 与任务日志',
  }),
  component({
    id: 'profile-rules', label: '人格与规则装配', technicalName: 'Profile Topology', layer: 'capability', x: 54, y: 790, w: 228,
    humanDescription: '统一装配人格、全局约定、工作区约定和平台规则，避免不同 Bot 逻辑漂移。',
    process: 'Bridge', protocols: ['filesystem'], codeFiles: ['lib/profile-files.mjs', 'lib/profile-topology.mjs', 'lib/role-identity.mjs'],
    inputs: ['用户与平台规则文件'], outputs: ['Runner 上下文规则'], dependencies: ['control-plane'], source: 'Profile 拓扑与托管块',
  }),
  component({
    id: 'skills-system', label: 'Skills L0 / L1 / L2', technicalName: 'Skills Scan / Sync / Publish', layer: 'capability', x: 330, y: 790, w: 228,
    humanDescription: '管理平台全局、组织共享和用户自建技能，并同步到每个 Bot 的执行环境。',
    process: 'Control Plane + Bridge', protocols: ['internal-json', 'filesystem'], codeFiles: ['lib/skills-scan.mjs', 'lib/skills-sync.mjs', 'control-plane/lib/skills-publish.mjs'],
    inputs: ['审核后的 Skill 与本地 Skill'], outputs: ['分层技能目录'], dependencies: ['control-plane'], source: 'Skills Store + Sync 状态',
  }),
  component({
    id: 'memory-system', label: '记忆系统', technicalName: 'ai-memory + Native Memory', layer: 'capability', x: 606, y: 790, w: 228,
    humanDescription: '捕获、分类、同步、检索和镜像用户记忆，并管理生命周期与冲突。',
    process: 'Bridge + Memory Service', protocols: ['mcp', 'internal-json', 'filesystem'], codeFiles: ['lib/memory-capture.mjs', 'lib/memory-sync.mjs', 'lib/memory-mirror.mjs', 'lib/memory-lifecycle.mjs', 'lib/memory-conflict.mjs'],
    inputs: ['任务结果与用户编辑'], outputs: ['可召回记忆与健康状态'], dependencies: ['runner-worker', 'profile-rules'], baseStatus: 'unknown', source: '等待 Memory Health 独立上报',
  }),
  component({
    id: 'durable-state', label: '任务日志与可靠送达', technicalName: 'TaskSessionLog / SQLite / Delivery Outbox', layer: 'capability', x: 882, y: 790, w: 252,
    humanDescription: '先记录真实任务状态并保存待发送结果，飞书确认收到后才把任务标为完成。',
    process: 'Bridge + Runner Worker', protocols: ['sqlite-wal', 'jsonl'], codeFiles: ['lib/task-session-log.mjs', 'lib/sqlite-event-store.mjs', 'lib/delivery-outbox.mjs', 'lib/task-delivery.mjs'],
    inputs: ['Runner 事件与最终结果'], outputs: ['可恢复事件、待送达项与终态'], dependencies: ['runner-worker'], source: 'Recovery Planner + Outbox',
  }),
  component({
    id: 'recovery', label: '异常恢复与人工决策', technicalName: 'Recovery Planner / Orphan Recovery', layer: 'capability', x: 1140, y: 790, w: 228,
    humanDescription: '重启后按执行站点汇总任务与送达状态，安全补发、自动恢复或交给管理员判断，避免 Mini 与 dev198 相互覆盖。',
    process: 'Bridge + Control Plane', protocols: ['site-scoped-json', 'sqlite-wal'], codeFiles: ['lib/recovery-planner.mjs', 'lib/orphan-recovery-coordinator.mjs', 'control-plane/lib/orphan-recovery-store.mjs'],
    inputs: ['任务日志、Outbox 和 RPC 状态'], outputs: ['恢复动作或人工决策项'], dependencies: ['durable-state', 'control-plane'], source: 'Recovery Planner',
  }),
  component({
    id: 'proactive', label: '主动任务与定时执行', technicalName: 'Scheduler / Base Intake / Acceptance', layer: 'capability', x: 330, y: 964, w: 228,
    humanDescription: '让 Bot 主动执行定时任务、需求入口和验收任务，并主动向用户汇报。',
    process: 'Bridge', protocols: ['internal-json', 'feishu-api'], codeFiles: ['lib/schedule-runner.mjs', 'lib/base-intake-worker.mjs', 'lib/proactive-acceptance.mjs'],
    inputs: ['计划、需求和验收请求'], outputs: ['共享执行主链任务'], dependencies: ['task-orchestrator'], source: '调度器与主动验收状态',
  }),
  component({
    id: 'evolution', label: '自进化建议与应用', technicalName: 'Evolve Advisor / Card Actions', layer: 'capability', x: 606, y: 964, w: 228,
    humanDescription: '从使用摩擦中形成建议和提案，通过结构化按钮接受、查看、忽略或应用。',
    process: 'Bridge', protocols: ['card-callback', 'filesystem'], codeFiles: ['lib/evolve-advisor.mjs', 'lib/evolve-card-action.mjs', 'lib/evolve-card-acceptance.mjs'],
    inputs: ['摩擦记录与评估结果'], outputs: ['提案、Skill 或规则修改'], dependencies: ['skills-system', 'profile-rules'], source: '共享自进化模块；租户开放状态待独立验收',
  }),
  component({
    id: 'observability', label: '健康、性能与部署版本', technicalName: 'Health / Runtime Metrics / Deploy Meta', layer: 'capability', x: 882, y: 964, w: 252,
    humanDescription: '采集站点资源、Bot 在线状态、Runner、队列、版本和上下文报告。',
    process: 'Bridge + Control Plane', protocols: ['internal-json', 'sse'], codeFiles: ['lib/health-server.mjs', 'lib/system-metrics.mjs', 'lib/deploy-meta.mjs', 'lib/context-report.mjs'],
    inputs: ['各进程与站点状态'], outputs: ['脱敏 Runtime Report 与架构快照'], dependencies: ['control-plane', 'runner-worker'], baseStatus: 'unknown', source: 'Runtime Report',
  }),
  component({
    id: 'isolation', label: '租户执行隔离', technicalName: 'Sandbox / Tenant Cell', layer: 'capability', x: 1140, y: 964, w: 228,
    humanDescription: '隔离租户文件、进程与资源；Linux 生产隔离和 Mini 新架构试验按真实状态分别展示。',
    process: 'Execution Site', protocols: ['filesystem', 'unix-jsonl'], codeFiles: ['lib/sandbox.mjs', 'poc/mini-ab/lib/cell-manager.mjs', 'poc/mini-ab/lib/router-core.mjs'],
    inputs: ['租户任务与风险等级'], outputs: ['受控执行环境'], dependencies: ['policy-engine'], maturity: 'experimental', baseStatus: 'experimental', source: '部署形态与 POC 状态',
  }),
])

const edge = (from, to, label, protocol, flows = []) => Object.freeze({ id: `${from}:${to}`, from, to, label, protocol, flows })

export const ARCHITECTURE_EDGES = Object.freeze([
  edge('feishu-ingress', 'bridge', '消息与事件', 'feishu-ws', ['conversation', 'long-task', 'permission', 'memory', 'multi-tenant']),
  edge('web-console', 'control-plane', '管理操作', 'browser-https', ['recovery', 'multi-tenant']),
  edge('bridge', 'tenant-context', '装配上下文', 'internal-json', ['conversation', 'long-task', 'permission', 'memory', 'multi-tenant']),
  edge('control-plane', 'tenant-context', '用户与订阅配置', 'internal-json', ['conversation', 'multi-tenant']),
  edge('control-plane', 'tenant-lifecycle', '开通与管理', 'oauth-device-flow', ['multi-tenant']),
  edge('tenant-lifecycle', 'tenant-context', 'Person / Bot 身份', 'internal-json', ['multi-tenant']),
  edge('tenant-lifecycle', 'subscription-vault', '订阅归属', 'encrypted-vault', ['multi-tenant']),
  edge('subscription-vault', 'tenant-context', '引擎与凭据', 'internal-json', ['conversation', 'multi-tenant']),
  edge('tenant-context', 'behavior-parity', '共享契约', 'internal-json', ['conversation', 'long-task', 'permission', 'memory', 'recovery', 'multi-tenant']),
  edge('behavior-parity', 'policy-engine', '统一机制', 'internal-json', ['conversation', 'long-task', 'permission', 'memory', 'recovery', 'multi-tenant']),
  edge('tenant-context', 'policy-engine', '身份与规则', 'internal-json', ['conversation', 'long-task', 'permission', 'memory', 'multi-tenant']),
  edge('tenant-context', 'app-placement', '站点分配', 'lease-http', ['conversation', 'multi-tenant']),
  edge('policy-engine', 'task-orchestrator', '合规任务', 'internal-json', ['conversation', 'long-task', 'permission', 'memory', 'multi-tenant']),
  edge('profile-rules', 'task-orchestrator', '人格与规则', 'filesystem', ['conversation', 'memory']),
  edge('skills-system', 'task-orchestrator', '可用 Skills', 'filesystem', ['conversation', 'long-task']),
  edge('proactive', 'task-orchestrator', '主动任务', 'internal-json', ['long-task']),
  edge('task-orchestrator', 'runner-worker', 'Runner 请求', 'unix-jsonl', ['conversation', 'long-task', 'permission', 'memory', 'recovery', 'multi-tenant']),
  edge('runner-worker', 'h-engine', 'H 引擎任务', 'subprocess-stdio', ['conversation', 'long-task']),
  edge('runner-worker', 'kimi-engine', 'Kimi 任务', 'subprocess-stdio', ['conversation', 'long-task']),
  edge('runner-worker', 'omp-engine', '国产引擎任务', 'subprocess-stdio', ['conversation', 'long-task']),
  edge('runner-worker', 'action-permission', '动作请求', 'mcp', ['permission']),
  edge('action-permission', 'feishu-capabilities', '已授权动作', 'feishu-api', ['permission']),
  edge('runner-worker', 'memory-system', '任务记忆', 'mcp', ['memory']),
  edge('runner-worker', 'durable-state', '进度与结果', 'sqlite-wal', ['conversation', 'long-task', 'recovery']),
  edge('durable-state', 'feishu-capabilities', '可靠送达', 'feishu-api', ['conversation', 'long-task', 'recovery']),
  edge('durable-state', 'recovery', '异常对账', 'sqlite-wal', ['recovery']),
  edge('recovery', 'task-orchestrator', '安全恢复', 'internal-json', ['recovery']),
  edge('control-plane', 'profile-rules', '规则编辑', 'internal-json', ['memory']),
  edge('control-plane', 'skills-system', '技能管理', 'internal-json', ['conversation']),
  edge('control-plane', 'recovery', '人工决策', 'admin-json', ['recovery']),
  edge('evolution', 'profile-rules', '规则提案', 'filesystem', ['conversation']),
  edge('evolution', 'skills-system', 'Skill 提案', 'filesystem', ['conversation']),
  edge('isolation', 'runner-worker', '受控执行环境', 'unix-jsonl', ['conversation', 'long-task', 'multi-tenant']),
  edge('observability', 'control-plane', '状态上报', 'internal-json', ['conversation', 'recovery', 'multi-tenant']),
])

export const ARCHITECTURE_PROTOCOLS = Object.freeze([
  { id: 'feishu-ws', label: '飞书 WebSocket', description: 'Bot 事件长连接入站。' },
  { id: 'browser-https', label: '浏览器 HTTPS', description: '管理台和用户后台访问。' },
  { id: 'admin-json', label: '管理台 JSON API', description: '管理员查询和控制操作。' },
  { id: 'internal-json', label: '内部 Bearer HTTP/JSON', description: '控制面与执行站点交换脱敏配置和状态。' },
  { id: 'sse', label: 'SSE', description: '架构状态变化被动推送，断开后轮询兜底。' },
  { id: 'lease-http', label: '租约 claim / renew / release', description: '保证一个 App 只被一个站点接管。' },
  { id: 'unix-jsonl', label: 'Unix Socket + JSON Lines v1', description: 'Bridge 与 Runner Worker 的本机 IPC。' },
  { id: 'runner-rpc', label: 'Runner RPC', description: '提供 request ID、ACK、进度、结果、取消和恢复语义。' },
  { id: 'subprocess-stdio', label: '子进程 stdio', description: 'Runner 调用各订阅引擎。' },
  { id: 'mcp', label: 'MCP', description: '模型访问受控工具和记忆能力。' },
  { id: 'lark-cli', label: 'lark-cli', description: '以用户权限查飞书 schema 并执行飞书能力。' },
  { id: 'card-callback', label: '飞书卡片 Callback', description: '权限、自进化和恢复按钮操作。' },
  { id: 'feishu-api', label: '飞书 OpenAPI', description: '消息、卡片、日历、文档、任务和多维表格等能力。' },
  { id: 'sqlite-wal', label: 'SQLite WAL', description: '任务、送达、RPC 和恢复的事务真源。' },
  { id: 'jsonl', label: 'JSONL 回滚镜像', description: '保留可审计、可降级的事件镜像。' },
  { id: 'filesystem', label: '租户文件系统', description: '人格、规则、Skills 和原生记忆文件。' },
  { id: 'oauth-device-flow', label: '飞书扫码注册 / 增量授权', description: '创建新 Bot 或给已有 Bot 增补平台能力，并回填用户身份和部门。' },
  { id: 'encrypted-vault', label: 'AES-GCM 凭据保险库', description: '按 Person / 租户隔离保存订阅凭据，控制面负责刷新和最小化下发。' },
])

export const ARCHITECTURE_FLOWS = Object.freeze([
  { id: 'all', label: '全部模块', description: '显示平台完整静态拓扑与当前运行状态。' },
  { id: 'multi-tenant', label: '多租户管理', description: '查看从开通、身份、订阅、统一行为、站点租约、公平调度到隔离送达的核心链路。' },
  { id: 'conversation', label: '普通对话', description: '飞书消息进入 Bridge，经过上下文、规则、调度、Runner 和可靠送达。' },
  { id: 'long-task', label: '长任务', description: '任务转后台后继续占用真实并发，完成结果经 Outbox 主动送达。' },
  { id: 'permission', label: '权限恢复', description: '缺权时发送卡片，授权完成后自动续跑原任务。' },
  { id: 'memory', label: '记忆闭环', description: '任务上下文读取记忆，结果完成后捕获、同步并供后续召回。' },
  { id: 'recovery', label: '异常恢复', description: '通过 TaskSessionLog、Outbox 与 RPC 状态对账并安全恢复。' },
])

export const ARCHITECTURE_TENANT_MANAGEMENT = Object.freeze({
  title: '多租户管理核心',
  description: 'H 平台不是把多个 Bot 简单放在一起运行，而是对“人、Bot、订阅、会话、执行站点、资源和结果”逐层绑定、隔离和统一治理。',
  stages: Object.freeze([
    Object.freeze({
      id: 'provision', label: '1. 开通与身份归属',
      description: '扫码后自动创建或升级 Bot，读取飞书身份与部门；同一人在同一租户下的多个 Bot 归到同一个 Person。',
      codeFiles: Object.freeze(['control-plane/lib/feishu-register.mjs', 'control-plane/lib/feishu-identity.mjs', 'control-plane/lib/store.mjs']),
    }),
    Object.freeze({
      id: 'subscription', label: '2. BYOS 订阅隔离',
      description: '订阅按 Person 保存，同一个人只保留一份同厂商凭据；不同租户绝不共享凭据，刷新失败会标记需重绑。',
      codeFiles: Object.freeze(['control-plane/lib/person-subs.mjs', 'control-plane/lib/vault.mjs', 'control-plane/lib/token-manager.mjs']),
    }),
    Object.freeze({
      id: 'context', label: '3. 租户任务上下文',
      description: '每条消息都绑定 uid、appId、会话、引擎、工作区和 executionSite，未知 App 不会被隐式接管。',
      codeFiles: Object.freeze(['lib/app-registry.mjs', 'lib/session-key.mjs', 'bridge.mjs']),
    }),
    Object.freeze({
      id: 'parity', label: '4. 全租户统一机制',
      description: '任务模式、权限卡、记忆、恢复、送达和自进化由共享行为契约控制，禁止按用户名或测试账号写分支。',
      codeFiles: Object.freeze(['lib/bot-behavior-contract.mjs', 'lib/profile-topology.mjs', 'lib/skills-sync.mjs']),
    }),
    Object.freeze({
      id: 'placement', label: '5. 多站点唯一接管',
      description: 'executionSite 决定 Bot 去哪个站点；leaseId、site、instanceId 三元校验确保一个 App 只有一条飞书长连接。',
      codeFiles: Object.freeze(['lib/app-placement.mjs', 'control-plane/lib/app-placement-store.mjs', 'lib/app-lock.mjs']),
    }),
    Object.freeze({
      id: 'capacity', label: '6. 公平并发与容量',
      description: '会话可以并发，但由全平台容量、租户权重和前后台让位共同约束，防止单个租户吃满所有 Runner。',
      codeFiles: Object.freeze(['lib/session-queue.mjs', 'lib/fair-capacity-scheduler.mjs', 'lib/foreground-yield-controller.mjs']),
    }),
    Object.freeze({
      id: 'isolation', label: '7. 工作区与执行隔离',
      description: '每个租户拥有独立工作区、人格、规则、Skills 和记忆；生产 Linux 与 Mini POC 的隔离强度按真实状态标识。',
      codeFiles: Object.freeze(['lib/sandbox.mjs', 'poc/mini-ab/lib/cell-manager.mjs', 'poc/mini-ab/lib/router-core.mjs']),
    }),
    Object.freeze({
      id: 'delivery', label: '8. 可靠送达与审计',
      description: '任务状态和待发送结果先落事务真源，只有飞书 ACK 后才完成；异常可自动恢复或进入人工决策。',
      codeFiles: Object.freeze(['lib/task-session-log.mjs', 'lib/delivery-outbox.mjs', 'lib/recovery-planner.mjs']),
    }),
  ]),
})

export function architectureRegistry() {
  return {
    canvas: { ...ARCHITECTURE_CANVAS },
    layers: ARCHITECTURE_LAYERS.map((item) => ({ ...item })),
    components: ARCHITECTURE_COMPONENTS.map((item) => ({ ...item, protocols: [...item.protocols], codeFiles: [...item.codeFiles], inputs: [...item.inputs], outputs: [...item.outputs], dependencies: [...item.dependencies] })),
    edges: ARCHITECTURE_EDGES.map((item) => ({ ...item, flows: [...item.flows] })),
    protocols: ARCHITECTURE_PROTOCOLS.map((item) => ({ ...item })),
    flows: ARCHITECTURE_FLOWS.map((item) => ({ ...item })),
    tenantManagement: {
      ...ARCHITECTURE_TENANT_MANAGEMENT,
      stages: ARCHITECTURE_TENANT_MANAGEMENT.stages.map((item) => ({ ...item, codeFiles: [...item.codeFiles] })),
    },
  }
}
