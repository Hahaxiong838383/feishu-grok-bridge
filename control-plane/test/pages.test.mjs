/**
 * 页面外壳单测（v1.10.0 起，左栏 tab + 右侧内容）。
 *
 * 为什么值得写死：
 *  1. **每个 `<script>` 块都必须能被解析**。整页是模板字符串拼出来的，一处意外
 *     的换行/反引号就会让某个 script 块变成语法错误——浏览器里**静默不执行**，
 *     console 也不报，只表现为「按钮点了没反应」。这条以前是靠手工跑一行 node
 *     命令查，现在固化成测试。
 *  2. **飞书卡片深链依赖面板 id**：`/go/<token>?to=memory` → `/dashboard#memory`
 *     必须能落到记忆面板。面板 id 改名 = 线上按钮点了没反应，这里锁住。
 *  3. 归属筛选（「我创建的」）两个页面都要在。
 *
 * 跑：node --test test/pages.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  adminLoginPage,
  adminPage,
  companyOntologyLoginPage,
  dashboardPage,
  errorPage,
  landingPage,
  registerPage,
} from '../lib/html.mjs'
import { buildArchitectureSnapshot } from '../lib/architecture-snapshot.mjs'

const skill = (name, layer, createdBy) => ({
  key: layer.startsWith('user:') ? `${layer}/${name}` : name,
  name,
  layer,
  size: 2048,
  sha256: 'a'.repeat(64),
  installedSha: 'a'.repeat(64),
  status: 'active',
  description: '',
  summaryZh: `${name} 的简介`,
  origin: { type: 'manual', sourceUrl: '' },
  createdBy,
  addedAt: '2026-07-25T10:00:00Z',
})

const ARCHITECTURE = buildArchitectureSnapshot({
  generatedAt: '2026-07-29T15:00:00.000Z',
  reason: 'test-fixture',
  controlVersion: '1.38.0',
  users: [{ uid: 'u1', personId: 'p1', appId: 'cli_1', active: true, executionSite: 'dev198' }],
  persons: [{ personId: 'p1', subs: { xai: { bound: true } } }],
  leases: [{ appId: 'cli_1', site: 'dev198' }],
  orphanRecovery: { report: { summary: { total: 0 } }, pending: [] },
  runtime: {
    sites: {
      dev198: { stale: false, latest: { collectedAt: '2026-07-29T15:00:00.000Z', site: { version: '08074df' }, platform: { bridgeConnected: true, runnerWorkerConnected: true, behaviorContractVersion: '2026-08-03.1', botsConnected: 9, botsTotal: 9, activeTasks: 1 } } },
      mini: { stale: false, latest: { collectedAt: '2026-07-29T15:00:00.000Z', site: { version: '022618c' }, platform: { bridgeConnected: true, runnerWorkerConnected: true, behaviorContractVersion: '2026-08-03.1', botsConnected: 1, botsTotal: 1 } } },
    },
  },
})

const ADMIN = adminPage({
  issueTrackerUrl: 'https://futurus.feishu.cn/base/test-issue-tracker',
  users: [
    { uid: 'u1', name: '甲', appId: 'cli_1', engine: 'grok', active: true, usageCount: 5, xai: {}, kimi: {} },
  ],
  unlinkedBots: [],
  skills: [skill('a', 'platform', 'admin'), skill('b', 'user:u1', 'u1')],
  orgs: [{ name: 'growth', label: '增长组', members: 1, skills: 0 }],
  runtimeMetrics: {
    sites: {
      dev198: {
        latest: {
          collectedAt: '2026-07-29T15:00:00.000Z', site: { executionSite: 'dev198', version: '08074df' },
          host: { cpuPercent: 20, load1Percent: 25, memoryUsedPercent: 60, diskUsedPercent: 50, bridgeRssBytes: 256 * 1024 * 1024 },
          platform: { bridgeConnected: true, runnerWorkerConnected: true, botsConnected: 9, botsTotal: 9, activeTasks: 1, waitingTasks: 0, queueDepth: 0, outboxPending: 0, orphanedTasks: 0 },
        },
        peaks: { cpuPercent: 45, load1Percent: 40, memoryUsedPercent: 68, diskUsedPercent: 51, activeTasks: 3, waitingTasks: 1 },
        capacity: { level: 'healthy', label: '余量充足', reasons: ['当前资源与任务队列均在安全区间'], nextBatchBots: 3, perUserBotGuide: 3 },
        sampleCount: 24, stale: false,
      },
      mini: {
        latest: {
          collectedAt: '2026-07-29T15:00:00.000Z', site: { executionSite: 'mini', version: '022618c26352' },
          host: { cpuPercent: 10, load1Percent: 12, memoryUsedPercent: 30, diskUsedPercent: 40, bridgeRssBytes: 128 * 1024 * 1024 },
          platform: { bridgeConnected: true, runnerWorkerConnected: true, botsConnected: 1, botsTotal: 1, activeTasks: 0, waitingTasks: 0, queueDepth: 0, outboxPending: 0, orphanedTasks: 0 },
        },
        peaks: { cpuPercent: 30, load1Percent: 25, memoryUsedPercent: 40, diskUsedPercent: 41, activeTasks: 1, waitingTasks: 0 },
        capacity: { level: 'healthy', label: '余量充足', reasons: ['当前资源与任务队列均在安全区间'], nextBatchBots: 3, perUserBotGuide: 3 },
        sampleCount: 12, stale: false,
      },
    },
    summary: { sitesTotal: 2, sitesStale: 0, botsConnected: 10, botsTotal: 10 },
    capacity: { level: 'healthy', label: '余量充足', reasons: ['当前资源与任务队列均在安全区间'], nextBatchBots: 3, perUserBotGuide: 3 },
    windowHours: 24,
    stale: false,
  },
  architecture: ARCHITECTURE,
})

const DASH = dashboardPage(
  { uid: 'u1', engine: 'grok', appId: 'cli_1', xai: {}, kimi: {} },
  {
    mySkills: [skill('mine', 'user:u1', 'u1')],
    sharedSkills: [skill('shared', 'platform', 'admin')],
    memory: { totals: { pages: 7 } },
  },
)

const ALL = [
  ['adminPage', ADMIN],
  ['dashboardPage', DASH],
  ['registerPage', registerPage('tok', {})],
  ['adminLoginPage', adminLoginPage()],
  ['companyOntologyLoginPage', companyOntologyLoginPage()],
  ['landingPage', landingPage()],
  ['errorPage', errorPage('链接无效')],
]

test('Ontology 独立登录页只提交专属登录端点并进入架构页', () => {
  const page = companyOntologyLoginPage()
  assert.match(page, /公司 AI Ontology 登录/)
  assert.match(page, /Ontology 独立访问密码/)
  assert.match(page, /fetch\('\/admin\/company-ontology\/login'/)
  assert.match(page, /location\.href='\/admin\/company-ontology#architecture'/)
  assert.doesNotMatch(page, /fetch\('\/admin\/login'/)
})

test('每个页面的每个 <script> 块都能解析（模板字符串拼装最容易在这里静默炸）', () => {
  for (const [name, html] of ALL) {
    let n = 0
    for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      n += 1
      assert.doesNotThrow(() => new Function(m[1]), `${name} 第 ${n} 个 script 块语法错误`)
    }
  }
})

test('个人 Skill 后台编辑保留简介并展示 Bot 来源', () => {
  assert.match(DASH, /summaryZh:SV_SUMMARY/)
  assert.match(DASH, /SV_SUMMARY=String\(d\.summaryZh\|\|''\)/)
  const botSkillHtml = dashboardPage(
    { uid: 'u1', engine: 'grok', xai: {}, kimi: {} },
    {
      mySkills: [{ ...skill('bot-made', 'user:u1', 'u1'), origin: { type: 'bot-assisted', sourceUrl: 'proposal:test' } }],
      sharedSkills: [],
    },
  )
  assert.match(botSkillHtml, /Bot 创建/)
})

test('管理台七个面板齐全，且 tab 与面板一一对应', () => {
  for (const t of ['overview', 'recovery', 'architecture', 'runtime', 'users', 'skills', 'orgs']) {
    assert.ok(ADMIN.includes(`id="pane-${t}"`), `缺面板 ${t}`)
    assert.ok(ADMIN.includes(`data-tab="${t}"`), `缺导航项 ${t}`)
  }
})

test('系统架构 Tab 提供完整白盒画板、真实代码、人话说明和实时更新', () => {
  const pane = ADMIN.slice(ADMIN.indexOf('id="pane-architecture"'), ADMIN.indexOf('id="pane-runtime"'))
  assert.match(pane, /当前系统架构/)
  assert.match(pane, /系统实时总览/)
  assert.match(pane, /data-arch-node="site:dev198"/)
  assert.match(pane, /data-arch-node="site:mini"/)
  assert.match(pane, /H 引擎 Runner/)
  assert.match(pane, /lib\/grok-runner\.mjs/)
  assert.match(pane, /动作与权限网关/)
  assert.match(pane, /人格与规则装配/)
  assert.match(pane, /TaskSessionLog \/ SQLite \/ Delivery Outbox/)
  assert.match(pane, /多租户管理核心/)
  assert.match(pane, /Person \/ Bot 账号/)
  assert.match(pane, /BYOS 订阅与凭据保险库/)
  assert.match(pane, /全租户行为一致性/)
  assert.match(pane, /同一人在同一租户下的多个 Bot 归到同一个 Person/)
  assert.match(pane, /lib\/fair-capacity-scheduler\.mjs/)
  assert.match(pane, /data-arch-flow="multi-tenant"/)
  assert.match(pane, /绿色只代表有实时证据/)
  assert.match(pane, /架构治理与漂移门/)
  assert.match(pane, /漂移检查/)
  assert.match(pane, /主动告警/)
  assert.match(pane, /与上一版本对比/)
  assert.match(pane, /历史与登记范围/)
  assert.match(pane, /滚轮缩放/)
  assert.match(pane, /data-arch-action="zoom-in"/)
  assert.match(pane, /data-arch-action="fit"/)
  assert.match(pane, /data-arch-flow="long-task"/)
  assert.match(pane, /id="archDrawer"/)
  assert.match(pane, /id="archRelationSummary"/)
  assert.match(pane, /data-arch-from="app-placement"/)
  assert.match(pane, /data-arch-to="site:mini"/)
  assert.match(pane, /arch-edge-halo/)
  assert.match(ADMIN, /function archFocusNeighborhood/)
  assert.match(ADMIN, /classList\.toggle\('is-incoming'/)
  assert.match(ADMIN, /classList\.toggle\('is-outgoing'/)
  assert.match(ADMIN, /data-arch-related/)
  assert.doesNotMatch(pane, /xray|Grok Build/i)
  assert.match(ADMIN, /new EventSource\('\/admin\/api\/architecture\/events'\)/)
  assert.match(ADMIN, /document\.hidden\?120000:30000/)
  assert.match(ADMIN, /SSE 断开，轮询兜底/)
  assert.match(ADMIN, /addEventListener\('wheel'/)
  assert.match(ADMIN, /setPointerCapture/)
  assert.match(ADMIN, /archFocusNode/)
  assert.match(ADMIN, /function archRenderGovernance\(view\)/)
  assert.match(ADMIN, /reopened_suppressed/)
  assert.match(ADMIN, /\.arch-governance\{padding:16px 0 20px/)
  assert.match(ADMIN, /\.arch-governance-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/)
  assert.match(ADMIN, /\.statbar\.arch-statbar\{display:grid;overflow:hidden/)
  assert.match(ADMIN, /\.statbar\.arch-statbar>div\{min-width:0\}/)
  assert.match(ADMIN, /@media\(max-width:760px\).*\.statbar\.arch-statbar\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/)
})

test('站点性能 Tab 并列展示 Mini 与 dev198 的资源、版本、任务和容量建议，且不出现敏感主机明细', () => {
  const pane = ADMIN.slice(ADMIN.indexOf('id="pane-runtime"'), ADMIN.indexOf('id="pane-users"'))
  assert.match(pane, /CPU 当前 \/ 峰值/)
  assert.match(pane, /内存当前 \/ 峰值/)
  assert.match(pane, /在线 Bot/)
  assert.match(pane, /运行中 \/ 等待/)
  assert.match(pane, /Bridge \/ Runner/)
  assert.match(pane, /单用户建议不超过 3 个 Bot/)
  assert.match(pane, /022618c26352/)
  assert.match(pane, /08074df/)
  assert.match(pane, /data-runtime-site="mini"/)
  assert.match(pane, /data-runtime-site="dev198"/)
  assert.doesNotMatch(pane, /\/home\/|\/srv\/|cli_[a-z0-9]+|ou_[a-z0-9]+|Bearer |\.env|--token=/)
})

test('恢复面显示脱敏任务摘要和用户，重跑必须二次确认并明确由原 Bot 执行', () => {
  const html = adminPage({
    users: [{
      uid: 'u-hx', appId: 'cli_hx', name: '尉鸿轩', realName: '尉鸿轩',
      nameSource: 'directory', botName: '鸿轩产品 Bot',
    }], skills: [], orgs: [], unlinkedBots: [],
    orphanRecovery: {
      report: {
        summary: { total: 1, replayable: 1 },
        orphans: [{
          orphanId: 'abcdef1234567890', site: 'mini', kind: 'rpc', engine: 'kimi', status: 'acked',
          appRef: createHash('sha256').update('cli_hx').digest('hex').slice(0, 12),
          taskRef: 'taskref123456', replayAvailable: true,
          userName: '旧用户名', botName: '旧 Bot 名', taskSummary: '查询本周绩效',
          taskAt: '2026-07-29T07:00:00.000Z', detectedAt: '2026-07-29T08:00:00.000Z',
        }],
        sqliteOps: { integrity: 'ok', alert: false },
      },
      pending: [], audit: [],
    },
  })
  const pane = html.slice(html.indexOf('id="pane-recovery"'), html.indexOf('id="pane-users"'))
  assert.match(pane, /原 Bot 使用真实 Runner/)
  assert.match(html, /confirm\('确认由原 Bot/)
  assert.match(pane, /abcdef1234567890/)
  assert.match(pane, /查询本周绩效/)
  assert.match(pane, /尉鸿轩/)
  assert.match(pane, /鸿轩产品 Bot/)
  assert.doesNotMatch(pane, /旧用户名|旧 Bot 名/)
  assert.match(pane, /已接单，结果未知/)
  assert.match(pane, /站点 mini/)
  assert.match(pane, /发起于/)
  assert.doesNotMatch(pane, /prompt|receiveId|sessionKey|open_id/)
})

test('管理台保留需求闭环和飞书开发文档入口，且新窗口安全打开', () => {
  assert.match(ADMIN, /https:\/\/futurus\.feishu\.cn\/base\/test-issue-tracker/)
  assert.match(ADMIN, /需求与缺陷闭环/)
  assert.match(ADMIN, /https:\/\/open\.feishu\.cn\/document\/home\/index/)
  assert.equal((ADMIN.match(/target="_blank" rel="noopener noreferrer"/g) || []).length, 2)
})

test('用户后台四个面板齐全；memory / skills 是飞书卡片深链的落点，不能改名', () => {
  for (const t of ['overview', 'memory', 'profile', 'skills']) {
    assert.ok(DASH.includes(`id="pane-${t}"`), `缺面板 ${t}`)
    assert.ok(DASH.includes(`data-tab="${t}"`), `缺导航项 ${t}`)
  }
  // server.mjs 的 GO_SECTIONS 白名单值就是这两个 —— 改名等于线上按钮失效
  assert.ok(DASH.includes('id="pane-memory"'))
  assert.ok(DASH.includes('id="pane-skills"'))
})

test('两个页面的 Skills 表都有「我创建的」归属筛选', () => {
  for (const [name, html] of [
    ['adminPage', ADMIN],
    ['dashboardPage', DASH],
  ]) {
    assert.match(html, /data-dim="own" data-v="[a-z]+">我创建的/, `${name} 缺「我创建的」筛选`)
  }
})

test('「归属」筛选在计数为 0 时也要在（置灰），不能整个消失', () => {
  // 线上实证：川哥个人 skill 为 0，零计数选项被隐藏 → 整行只剩「共享给我的」，
  // 看起来就像根本没有「我创建的」这个筛选。二元维度必须常驻。
  const onlyShared = dashboardPage(
    { uid: 'u1', engine: 'grok', xai: {}, kimi: {} },
    { mySkills: [], sharedSkills: [skill('s', 'platform', 'admin')] },
  )
  assert.match(onlyShared, /data-v="mine" disabled>我创建的<i>0<\/i>/)

  const onlyAdmin = adminPage({
    users: [],
    unlinkedBots: [],
    skills: [skill('s', 'platform', 'admin')],
    orgs: [],
  })
  assert.match(onlyAdmin, /data-v="user" disabled>用户创建的<i>0<\/i>/)
})

test('管理台按 createdBy 区分归属，不是按层瞎猜', () => {
  // platform 层是管理员装的、user 层是用户装的 —— 两行分别落到两个归属值
  assert.match(ADMIN, /data-own="admin"/)
  assert.match(ADMIN, /data-own="user"/)
})

test('存量记录（没有 createdBy）按层兜底，不报错也不留空', () => {
  const legacy = skill('old', 'platform', undefined)
  delete legacy.createdBy
  const legacyUser = skill('oldu', 'user:u1', undefined)
  delete legacyUser.createdBy
  const html = adminPage({ users: [], unlinkedBots: [], skills: [legacy, legacyUser], orgs: [] })
  assert.match(html, /data-own="admin"/)
  assert.match(html, /data-own="user"/)
})

test('对外页面不出现 emoji（图标一律内联 SVG）', () => {
  for (const [name, html] of ALL) {
    assert.doesNotMatch(html, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, `${name} 混进了 emoji`)
  }
})

test('版本号在两个页面顶栏都渲染出来了', () => {
  for (const [name, html] of [
    ['adminPage', ADMIN],
    ['dashboardPage', DASH],
  ]) {
    assert.match(html, /badge b-mute mono[^>]*>v\d+\.\d+\.\d+</, `${name} 顶栏缺版本号`)
  }
})

test('管理台标出待补授权：addonsRev 不一致 / 缺失都算待补', () => {
  const mk = (uid, rev) => ({
    uid,
    name: uid,
    appId: `cli_${uid}`,
    engine: 'grok',
    active: true,
    usageCount: 1,
    xai: {},
    kimi: {},
    ...(rev === undefined ? {} : { addonsRev: rev }),
  })
  const html = adminPage({
    users: [mk('uptodate', 'abc123'), mk('stale', 'old999'), mk('legacy')],
    unlinkedBots: [],
    skills: [],
    orgs: [],
    addonsRev: 'abc123',
  })
  // 三个人里两个待补 → 提示行给出人数，行内各挂一个徽标
  assert.match(html, /<b>2 人待补授权<\/b>/)
  assert.equal(html.match(/待补授权<\/span>/g).length, 2)
})

test('没传 addonsRev 时一个都不标（控制面没开这功能就别吓管理员）', () => {
  const html = adminPage({
    users: [{ uid: 'a', appId: 'cli_a', engine: 'grok', active: true, xai: {}, kimi: {} }],
    unlinkedBots: [],
    skills: [],
    orgs: [],
  })
  assert.doesNotMatch(html, /待补授权/)
})

// ── v1.13.0 · 方法论白盒 ───────────────────────────────────────────────

test('两个页面的每一行 skill 都能「查看」正文（白盒的最后一块）', () => {
  for (const [name, html] of [
    ['adminPage', ADMIN],
    ['dashboardPage', DASH],
  ]) {
    assert.ok(html.includes('id="svModal"'), `${name} 缺正文查看弹层`)
    assert.match(html, /onclick="svOpen\('/, `${name} 缺「查看」按钮`)
  }
  // 用户侧共享的和自己的都要有——共享层（含方法论）看不了就等于没白盒
  assert.match(DASH, /onclick="svOpen\('shared','shared'\)"/)
  assert.match(DASH, /onclick="svOpen\('user:u1\/mine','mine'\)"/)
})

test('查看器用 textContent 渲染正文，不能用 innerHTML（skill 正文是任意 markdown）', () => {
  const block = DASH.match(/function svOpen[\s\S]*?\n}/)[0]
  assert.ok(block.includes('.textContent ='), '正文必须走 textContent')
  assert.ok(!block.includes('.innerHTML'), 'svOpen 里出现了 innerHTML')
})

test('「人格与规则」页置顶有默认工作方法卡，且能点开全文', () => {
  assert.ok(DASH.includes('默认工作方法'), '缺方法卡')
  assert.match(DASH, /svOpen\('agent-method','agent-method'\)/, '方法卡缺「查看完整方法」入口')
  // 卡片必须说清"用户写的优先"——否则用户以为平台规则压着他
  assert.ok(DASH.includes('优先级更高'), '方法卡没讲清覆盖关系')
  // 方法卡在 profile 面板里，不能漂到别的 tab
  const pane = DASH.slice(DASH.indexOf('id="pane-profile"'), DASH.indexOf('id="pane-skills"'))
  assert.ok(pane.includes('默认工作方法'), '方法卡不在 pane-profile 内')
})

// ── v1.13.3 · 用户后台要显示"我是谁" ──────────────────────────────────

test('用户后台侧栏显示真人姓名，不是只有一串 uid', () => {
  const withName = dashboardPage(
    { uid: 'u-aca292be3f', name: '陈川Rayman', realName: '陈川Rayman', engine: 'grok', appId: 'cli_1', xai: {}, kimi: {} },
    { mySkills: [], sharedSkills: [] },
  )
  assert.ok(withName.includes('陈川Rayman'), '侧栏没显示用户姓名')
  assert.ok(!withName.includes('识别中'), '已有真名却标了「识别中」')
})

test('姓名还没识别出来时说清楚会自动更新，别让用户以为坏了', () => {
  const pending = dashboardPage(
    { uid: 'u-new', name: 'AI 专家', nameSource: 'bot', engine: 'grok', appId: 'cli_2', xai: {}, kimi: {} },
    { mySkills: [], sharedSkills: [] },
  )
  assert.ok(pending.includes('识别中'), '中间态没有任何提示')
  assert.ok(pending.includes('自动更新'), '没告诉用户它会自己变')
})

test('扫码时就申请通讯录权限（否则开通那刻读不到姓名与部门）', async () => {
  const { H_ADDONS, H_ADDONS_REV } = await import('../lib/feishu-register.mjs')
  assert.ok(H_ADDONS.scopes, 'addons 里没有 scopes —— 又退回「只订事件不要权限」了')
  assert.ok(
    H_ADDONS.scopes.tenant.includes('contact:user.base:readonly'),
    '缺姓名/部门权限：这条是飞书官方错误报文给出的串，别换成没验证过的',
  )
  // 指纹跟着内容走 —— 变了才会触发存量用户补授权
  assert.match(H_ADDONS_REV, /^[0-9a-f]{12}$/)
})

/* ── 记忆检索状态与同步账本（v1.13.5）──────────────────────────────
 * 起因是一次真实故障：两个生产实例里「全局记忆 / 项目记忆」的向量覆盖率
 * 是 1/3 和 0/2 —— 内容在库里、界面上看得见，但**语义检索搜不到**，界面
 * 完全不提示。中文 FTS 走 unicode61 会把整段中文压成一个 token，向量是
 * 唯一可靠的检索腿，所以「有没有向量」等价于「这条记忆还算不算数」。
 * 下面锁的是「这个状态必须说出来」，不是某种样式。
 */
test('缺向量时仪表带要报语义索引不全，且给出分子分母', () => {
  // v1.37.0 混合版：检索状态从头部徽标挪进仪表带（memMetersRender），
  // 锁的意图不变——「这个状态必须说出来」，且缺失时必须与正常态不同色。
  const block = DASH.match(/function memMetersRender[\s\S]*?\n}/)[0]
  assert.ok(block.includes('语义索引'), '没有语义索引仪表格')
  assert.ok(block.includes('V.withVector') && block.includes('V.total'), '没把分子分母显示出来')
  assert.ok(/warm:\s*V\.missing>0/.test(block), '缺向量时必须是告警色（warm），不能和正常态同色')
  assert.ok(block.includes('待补'), '缺失时没告诉用户会自动补建')
})

test('三态不许被压成两态：hasVector 为 null（读不到）不能标成未建索引', () => {
  const block = DASH.match(/if\(p\.hasVector===false\)[\s\S]{0,400}/)[0]
  assert.ok(block.includes('未建索引'), '缺少单条目的未建索引标记')
  // 用词红线：不能说成「搜不到」——内容并没有丢，那样说会被当成数据出问题
  assert.ok(!/badge b-warn','搜不到'/.test(DASH), '用了会引起误解的「搜不到」')
  // 必须严格等于 false。写成 !p.hasVector 会把 null（向量库读不到）也标成搜不到，
  // 那是把「不知道」谎报成「确定没有」。
  assert.ok(
    !/if\(\s*!p\.hasVector\s*\)/.test(DASH),
    'hasVector 判定退化成了 falsy 检查，会把 null 误报成搜不到',
  )
})

test('同步账本要说清上次同步时间与被拦份数', () => {
  const block = DASH.match(/function memSyncRender[\s\S]*?\n}/)[0]
  assert.ok(block.includes('上次同步'), '没告诉用户上次什么时候同步的')
  assert.ok(block.includes('L.quarantined'), '没说被隐私卡口拦了多少份')
  assert.ok(block.includes('L.synced'), '没说同步了多少份')
  // 没账本时整块不渲染，不能显示成「同步了 0 份」——那是把「不知道」说成「没有」
  assert.ok(/if\(!L\)\s*return/.test(block), '缺少无账本时的早退')
})

test('账本与仪表带都用 DOM API 渲染，不拼 innerHTML（路径来自用户记忆内容）', () => {
  const sync = DASH.match(/function memSyncRender[\s\S]*?\n}/)[0]
  assert.ok(!sync.includes('.innerHTML'), 'memSyncRender 里出现了 innerHTML')
  const vec = DASH.match(/function memMetersRender[\s\S]*?\n}/)[0]
  assert.ok(!vec.includes('.innerHTML'), '仪表带用了 innerHTML')
})

/* ── 上下文装配实况（B 档白盒，v1.13.8）────────────────────────────
 * 它回答的是「这个助手到底被喂了什么」，用来抓一类特定 bug：**规则写了但没生效**。
 * 这类 bug 不报错不崩溃，只表现为「它怎么没按我说的做」。
 */
test('上下文查看器只挂在管理台，不出现在用户后台', () => {
  assert.ok(ADMIN.includes('function ctxView'), '管理台缺上下文查看器')
  // 公开 prompt 装配顺序给租户 = 给提示注入标靶点，这条是安全边界不是排版偏好
  assert.ok(!DASH.includes('ctxView'), '上下文查看器漏进了用户后台')
  assert.ok(!DASH.includes('/admin/api/context'), '用户后台出现了 admin 专属端点')
})

test('必须如实声明边界：拿不到模型真正收到的 prompt', () => {
  const block = ADMIN.match(/async function ctxView[\s\S]*?\n\}/)[0]
  assert.ok(block.includes('scopeNote'), '没有渲染边界声明')
  // 缺件要说出后果，否则管理员看到一个 [缺] 也不知道意味着什么
  assert.ok(block.includes('不会生效'), '缺件没有说明后果')
})

test('上下文托管块按引擎判定，并展示四源配置的真实注入通道', async () => {
  const block = ADMIN.match(/async function ctxView[\s\S]*?\n\}/)[0]
  assert.ok(block.includes('managedBlockNote'), '没有展示当前引擎的托管块判定口径')
  assert.ok(block.includes('profileSources'), '没有展示 SOUL/全局/工作区/积累规则四源覆盖')
  assert.ok(block.includes('当前引擎要求此块'), '真缺失没有限定为当前引擎必备块')
  assert.ok(block.includes('不适用但检测到'), '不适用块没有与真故障分开')
  assert.ok(block.includes('不等于平台功能故障'), '空配置仍可能被管理员误读为平台故障')

  const runtime = DASH.match(/async function rtLoad[\s\S]*?\n\}/)[0]
  assert.match(runtime, /managed=ch\.agentsGlobal\|\|ch\.agentsWorkspace/, '用户页仍只认 Grok 全局 AGENTS')
  assert.ok(runtime.includes('profileSources'), '用户页未按引擎无关的四源实况展示')

  const { readFile } = await import('node:fs/promises')
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const endpoint = server.match(/p === '\/internal\/context-report'[\s\S]*?log\('context report'/)[0]
  assert.ok(endpoint.includes('managedBlockNote:'), '控制面白名单漏了判定口径')
  assert.ok(endpoint.includes('profileSources:'), '控制面白名单漏了四源实况')
  for (const key of ['soul:', 'global:', 'workspace:', 'rules:']) {
    assert.ok(endpoint.includes(key), `四源白名单缺 ${key}`)
  }
})

test('查看器用 textContent 渲染（内容含文件名与 skill 名，都是外部可控数据）', () => {
  const block = ADMIN.match(/async function ctxView[\s\S]*?\n\}/)[0]
  assert.ok(block.includes('.textContent'), '正文必须走 textContent')
  assert.ok(!block.includes('.innerHTML'), 'ctxView 里出现了 innerHTML')
})

test('三态不许压成两态：目录不存在要说「目录不存在」，不能显示成 0 个', () => {
  const block = ADMIN.match(/async function ctxView[\s\S]*?\n\}/)[0]
  assert.ok(block.includes('目录不存在'), 'null 被当成空数组渲染了——「不知道」和「没有」是两回事')
})

/* ── 用户侧「它怎么工作」（v1.13.9）────────────────────────────────
 * 产品负责人拍板：白盒不只给管理员，用户自己也要看得到。
 * 与管理台那份的差别**不是界面少显示几行**，而是服务端就不下发内部路径。
 */
test('用户后台有「它怎么工作」tab，且真的会去拉数据', () => {
  assert.match(DASH, /id="pane-runtime"/, '缺 runtime 面板')
  // 断言**渲染结果**不是源码写法：shellTabJs 输出的是求值后的数组
  assert.match(DASH, /H_TABS=\[[^\]]*"runtime"\]/, 'runtime 没注册进 tab 路由')
  assert.ok(DASH.includes('function rtLoad'), '缺渲染函数')
  assert.match(DASH, /\n\s*rtLoad\(\)/, '定义了 rtLoad 却没人调用')
  assert.ok(DASH.includes("fetch('/api/context')"), '没去拉 /api/context')
})

test('用户侧拿的是不带内部路径的那份（服务端剥，不靠界面不显示）', async () => {
  // 真正的保证在服务端：/api/context 必须解构掉 engine，只回传 version。
  // 早先这条写成「页面里不含 engine.bin 字符串」，结果匹配到了解释这件事的注释本身
  // ——断言要盯**保证**，不是盯某个字符串碰巧在不在。
  const { readFile } = await import('node:fs/promises')
  const src = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const ep = src.match(/p === '\/api\/context'[\s\S]*?\n        \}/)[0]
  assert.ok(/const \{ engine, \.\.\.rest \} = c/.test(ep), '用户端点没剥掉 engine 整体')
  assert.ok(/engine: \{ version: engine\?\.version/.test(ep), '回传的 engine 不是只剩 version')
  assert.ok(!/searchParams/.test(ep), '用户端点读了查询参数——结构性隔离被打破')
  // 页面侧：不能出现真实二进制路径
  assert.ok(!DASH.includes('.grok/bin/grok'), '用户页面出现了二进制路径')
})

test('缺件要说「这对我意味着什么」，不能只报字段状态', () => {
  const block = DASH.match(/async function rtLoad[\s\S]*?\n\}/)[0]
  assert.ok(block.includes('内容没丢'), '缺索引没说清内容还在')
  assert.ok(block.includes('联系管理员'), '出故障没给用户下一步动作')
  assert.ok(block.includes('.replaceChildren') || block.includes('memEl'), '必须走 DOM API')
  assert.ok(!block.includes('.innerHTML'), 'rtLoad 里出现了 innerHTML')
})

/* ── 摩擦统计（v1.15.0）────────────────────────────────────────────
 * BYOS 用户任务的成败统计。**这一节的红线是"无正文"** ——
 * 界面上出现任何取自对话内容的字段，都意味着执行面那边先写下来了。
 */
test('两边都渲染摩擦统计，且用词是用户能懂的话', () => {
  const rt = DASH.match(/async function rtLoad[\s\S]*?\n\}/)[0]
  assert.ok(rt.includes('c.friction'), '用户后台没渲染摩擦统计')
  assert.ok(rt.includes('最近两周'), '用户侧缺时间范围说明')
  // 用户看不懂 max_turns / task_error 这种内部枚举，必须翻译
  assert.ok(rt.includes('步骤太多被中止'), 'kind 枚举没翻译成人话')
  assert.ok(!/\bp50\b/.test(rt), '用户侧不该直接甩 p50 这种术语')

  const cv = ADMIN.match(/async function ctxView[\s\S]*?\n\}/)[0]
  assert.ok(cv.includes('c.friction'), '管理台没渲染摩擦统计')
  assert.ok(cv.includes('p50'), '管理台该给分位数')
})

test('摩擦统计里不许出现任何对话正文字段', () => {
  for (const [name, block] of [
    ['rtLoad', DASH.match(/async function rtLoad[\s\S]*?\n\}/)[0]],
    ['ctxView', ADMIN.match(/async function ctxView[\s\S]*?\n\}/)[0]],
  ]) {
    // 取自对话内容的字段名——出现即说明上游存了正文
    for (const banned of ['summary', 'detail', '.text', 'prompt)', 'reply)']) {
      assert.ok(!block.includes(`friction.${banned}`), `${name} 渲染了正文字段 ${banned}`)
      assert.ok(!block.includes(`x.${banned}`), `${name} 渲染了正文字段 ${banned}`)
    }
  }
})

test('用户侧要说清这份统计不保存对话内容（不说等于让人猜）', () => {
  const rt = DASH.match(/async function rtLoad[\s\S]*?\n\}/)[0]
  assert.ok(rt.includes('不保存'), '没告诉用户这份统计不含对话内容')
})

test('零样本不能显示成 0%（「没数据」不是「全失败」）', () => {
  const rt = DASH.match(/async function rtLoad[\s\S]*?\n\}/)[0]
  // fr.total 为 0 时整节不渲染；okRate 显示前必须判 null
  assert.ok(/fr&&fr\.total/.test(rt), '没样本时应整节跳过')
  assert.ok(/okRate!=null/.test(rt), 'okRate 没判 null 就直接显示')
})

test('服务端按白名单收摩擦统计（上游多写字段不会漏出去）', async () => {
  const { readFile } = await import('node:fs/promises')
  const src = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const ep = src.match(/p === '\/internal\/context-report'[\s\S]*?log\('context report'/)[0]
  assert.ok(ep.includes('friction:'), '没收 friction')
  // 逐字段挑，而不是整个对象透传
  assert.ok(!/friction: r\.friction \|\|/.test(ep), 'friction 被整体透传了——必须逐字段白名单')
  for (const f of ['total', 'okRate', 'p50Sec', 'byKind', 'recent']) {
    assert.ok(ep.includes(f), `friction 白名单缺 ${f}`)
  }
})

test('上下文引擎信息展示租户入口与隔离模式，拒绝宿主私人路径', async () => {
  const ctx = ADMIN.match(/async function ctxView[\s\S]*?\n\}/)[0]
  assert.ok(ctx.includes('租户运行入口'))
  assert.ok(ctx.includes('执行站点'))
  assert.ok(ctx.includes('隔离模式'))
  assert.ok(ctx.includes("'/var/folders/'"), '前端缺宿主路径兜底过滤')
  assert.match(ctx, /rawEntry=er\.entry\|\|er\.bin\|\|''/, '前端必须统一过滤 entry/bin，不能让 entry 绕过兜底')
  const { readFile } = await import('node:fs/promises')
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const ep = server.match(/p === '\/internal\/context-report'[\s\S]*?log\('context report'/)[0]
  for (const field of ['entry:', 'runtime:', 'executionSite:']) assert.ok(ep.includes(field), `服务端白名单缺 ${field}`)
  assert.match(ep, /runtimeEntry\(r\.engine\?\.bin\)/)
  assert.match(ep, /runtimeEntry\(r\.engine\?\.entry\)/)
  assert.match(ep, /home\|Users\|srv\|root/)
})

test('租户标识端点：只在变化时写，未知 uid 拒绝', async () => {
  const { readFile } = await import('node:fs/promises')
  const src = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const ep = src.match(/p === '\/internal\/tenant-key'[\s\S]*?\n        \}/)[0]
  assert.ok(/unknown uid/.test(ep), '未知 uid 没拒绝')
  assert.ok(/u\.tenantKey !== tk/.test(ep), '没做变化判定——每条消息写一次盘')
  assert.ok(/slice\(0, 64\)/.test(ep), 'tenantKey 没截断')
})

/* ── 时间显示（v1.15.1）──────────────────────────────────────────
 * 2026-07-26：白盒页面把 ISO 串 slice 一段就渲染 = 把 UTC 摆在用户面前不说明。
 * 北京时间下午 4 点的任务显示成「08:01」，被读成"早上八点的旧数据"，
 * 据此报了个"更新机制坏了"的 bug——数据其实是 11 分钟前的。
 * 这类错代码全绿、测试全过，只有人看一眼才发现，所以固化成断言。
 */
test('两个页面都装了时间助手，且没有裸切 ISO 串', () => {
  for (const [name, html] of [['管理台', ADMIN], ['用户后台', DASH]]) {
    assert.ok(html.includes('function hAgo'), `${name}缺相对时间助手`)
    assert.ok(html.includes('function hCn'), `${name}缺北京时间助手`)
  }
  // 裸切 ISO 串的写法：slice(5,19) / slice(0,16) 配 replace('T',' ')
  for (const [name, block] of [
    ['ctxView', ADMIN.match(/async function ctxView[\s\S]*?\n\}/)[0]],
    ['rtLoad', DASH.match(/async function rtLoad[\s\S]*?\n\}/)[0]],
  ]) {
    assert.ok(!/\.slice\(5,\s*19\)/.test(block), `${name} 仍在裸切时间串`)
    assert.ok(!/replace\('T',\s*' '\)/.test(block), `${name} 仍在裸拼 ISO`)
  }
})

test('用户看到的时间必须带时区说明（不标时区等于没给）', () => {
  const rt = DASH.match(/async function rtLoad[\s\S]*?\n\}/)[0]
  assert.ok(rt.includes('北京时间'), '用户侧没标时区')
  assert.ok(rt.includes('hAgo') || rt.includes('hWhen'), '用户侧没有相对时间')
})

test('新鲜度要说出来：这一页是快照，得让人知道多旧', () => {
  const rt = DASH.match(/async function rtLoad[\s\S]*?\n\}/)[0]
  assert.ok(rt.includes('数据采集于'), '没有采集时间说明')
  assert.ok(/一两分钟|自动回传/.test(rt), '没告诉用户多久会更新一次')
})

test('时间助手对坏输入不能吐 Invalid Date', () => {
  // 从渲染出的页面里把函数抠出来真跑一遍——只断言源码含某个字符串证明不了行为
  const src = DASH.match(/function hAgo[\s\S]*?\n\}/)[0] + '\n' +
    DASH.match(/function hCn[\s\S]*?\n\}/)[0] + '\n' +
    DASH.match(/function hWhen[\s\S]*?\n\}/)[0]
  // eslint-disable-next-line no-new-func
  const { hAgo, hCn, hWhen } = new Function(`${src}; return { hAgo, hCn, hWhen }`)()
  assert.equal(hAgo(''), '')
  assert.equal(hAgo(null), '')
  assert.equal(hCn('不是时间'), '—')
  assert.equal(hWhen(undefined), '—')
  assert.equal(hAgo(new Date().toISOString()), '刚刚')
  // UTC 08:01 → 北京 16:01，这正是踩坑那一条
  assert.equal(hCn('2026-07-26T08:01:40.226Z'), '16:01')
  assert.equal(hCn('2026-07-26T08:01:40.226Z', true), '07-26 16:01')
  // 跨日进位：UTC 20:30 → 北京次日 04:30
  assert.equal(hCn('2026-07-26T20:30:00.000Z', true), '07-27 04:30')
})

/* ── Phase A · 多助手切换器（v1.16.0）────────────────────────────
 * 切换器只在 agents ≥ 2 时渲染——顶部那个「每个 script 块可解析」测试用的
 * 默认 fixture 盖不到这个变体，这里必须单独把多助手页面的 script 也过一遍
 * 语法门（模板字符串吞 \n 的坑正是在"条件渲染的块"里最容易藏）。
 */
const DASH_MULTI = dashboardPage(
  { uid: 'u1', name: '陈川Rayman', nameSource: 'directory', engine: 'grok', appId: 'cli_1', xai: {}, kimi: {} },
  {
    mySkills: [],
    sharedSkills: [],
    // 同一个人的两个 Bot：人名（name）两行完全相同，行标签必须用 botName
    agents: [
      { uid: 'u1', name: '陈川Rayman', botName: '智能助手_产品专家', engine: 'grok' },
      { uid: 'u2', name: '陈川Rayman', botName: 'AI 专家', engine: 'kimi' },
    ],
  },
)

test('多助手时侧栏渲染切换器，且该变体的每个 script 块都能解析', () => {
  assert.ok(DASH_MULTI.includes('我的助手 · 2'), '缺切换器')
  assert.ok(DASH_MULTI.includes('function swAgent'), '缺切换函数')
  assert.match(DASH_MULTI, /swAgent\(this,'u2'\)/, '另一个助手不可点')
  assert.ok(DASH_MULTI.includes('>当前<'), '当前助手没标出来')
})

test('切换器行标签是 Bot 名，不是人名（人名每行一样，标了等于没标）', () => {
  // 川哥真机反馈（v1.16.1）：两行都显示「陈川Rayman」根本分不出哪个是哪个
  assert.ok(DASH_MULTI.includes('智能助手_产品专家'), '当前行没显示 Bot 名')
  assert.match(DASH_MULTI, /swAgent\(this,'u2'\)[^>]*>AI 专家</, '可点行没显示 Bot 名')
  // 没有 botName 的存量记录退回人名，不能显示成空
  const fallback = dashboardPage(
    { uid: 'u1', engine: 'grok', appId: 'cli_1', xai: {}, kimi: {} },
    {
      mySkills: [],
      sharedSkills: [],
      agents: [
        { uid: 'u1', name: '甲', engine: 'grok' },
        { uid: 'u2', name: '乙', engine: 'grok' },
      ],
    },
  )
  assert.match(fallback, /swAgent\(this,'u2'\)[^>]*>乙</, '无 botName 时没退回人名')
  let n = 0
  for (const m of DASH_MULTI.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    n += 1
    assert.doesNotThrow(() => new Function(m[1]), `DASH_MULTI 第 ${n} 个 script 块语法错误`)
  }
  assert.ok(n > 0, '多助手页面一个 script 块都没有——切换器丢了？')
})

test('单助手 / 无 agents 时页面没有切换器（单账号用户体验不变）', () => {
  assert.ok(!DASH.includes('我的助手 ·'), '默认页面出现了切换器')
  const single = dashboardPage(
    { uid: 'u1', engine: 'grok', appId: 'cli_1', xai: {}, kimi: {} },
    { mySkills: [], sharedSkills: [], agents: [{ uid: 'u1', name: 'x', engine: 'grok' }] },
  )
  assert.ok(!single.includes('我的助手 ·'), '单助手也渲染了切换器')
})

test('切换门在服务端：/api/agent-switch 只认 samePerson，不信前端', async () => {
  const { readFile } = await import('node:fs/promises')
  const src = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const ep = src.match(/p === '\/api\/agent-switch'[\s\S]*?\n        \}/)[0]
  assert.ok(/samePerson\(uid, target\)/.test(ep), '没走 samePerson 门')
  assert.ok(/issueCookie\(target\)/.test(ep), '没换发目标 uid 的会话')
  assert.ok(/403/.test(ep), '越权没拒')
})

// ── v1.23.0 · 同一人多 Bot 合并显示 ────────────────────────────────────

test('同一人多 Bot 合并：姓名 rowspan 只渲染一次，uid 下沉到 appId 格', () => {
  const mk = (uid, appId, personId) => ({
    uid, appId, personId,
    name: personId === 'p1' ? '陈川Rayman' : '路宁',
    nameSource: 'directory', engine: 'grok', active: true, xai: {}, kimi: {},
  })
  const html = adminPage({
    users: [mk('ua', 'cli_a', 'p1'), mk('uc', 'cli_c', 'p2'), mk('ub', 'cli_b', 'p1')],
    persons: [
      { personId: 'p1', name: '陈川Rayman', subs: {} },
      { personId: 'p2', name: '路宁', subs: {} },
    ],
    unlinkedBots: [], skills: [], orgs: [],
  })
  assert.equal((html.match(/rowspan="2"/g) || []).length, 1, '两 Bot 的组应恰有一个 rowspan=2')
  assert.equal((html.match(/<b>陈川Rayman<\/b>/g) || []).length, 1, '姓名格只渲染一次')
  assert.match(html, /2 个助手 · 订阅共享/)
  // 组内两行的 appId 格各带自己的 uid（乱序输入也要聚到一起）
  assert.match(html, /cli_a[\s\S]{0,160}>ua</)
  assert.match(html, /cli_b[\s\S]{0,160}>ub</)
  // 单 Bot 的路宁不合并：无多余 rowspan，uid 仍在姓名格下方老样式
  assert.doesNotMatch(html, /rowspan="1"/)
  assert.match(html, /<b>路宁<\/b>[\s\S]{0,200}class="tiny mono">uc</)
  // 每个 Bot 的操作（引擎切换/停用）都还在自己那行
  assert.equal((html.match(/op\('ua','engine'/g) || []).length, 1)
  assert.equal((html.match(/op\('ub','engine'/g) || []).length, 1)
})

// ── P0b（2026-08-03）：grok 模型选择器 ──────────────────────────────────

test('xai 用户 + 已上报列表 → 渲染模型下拉与 setGrokModel，script 块可解析', () => {
  const page = dashboardPage(
    { uid: 'u1', engine: 'xai', xai: {}, kimi: {} },
    {
      mySkills: [],
      sharedSkills: [],
      grokModel: { current: 'grok-4.3', available: ['grok-4.20-0309-reasoning', 'grok-4.3', 'grok-4.5'], defaultModel: 'grok-4.5' },
    },
  )
  assert.match(page, /setGrokModel\(this\.value\)/)
  assert.match(page, /平台默认（grok-4\.5）/)
  assert.match(page, /<option value="grok-4\.3" selected>/)
  assert.match(page, /<option value="grok-4\.5">/)
  for (const m of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    assert.doesNotThrow(() => new Function(m[1]), 'xai 模型选择器页面 script 块必须可解析')
  }
})

test('xai 用户 + 列表未上报 → 占位说明（不渲染空下拉）', () => {
  const page = dashboardPage(
    { uid: 'u1', engine: 'xai', xai: {}, kimi: {} },
    { mySkills: [], sharedSkills: [], grokModel: { current: '', available: [], defaultModel: 'grok-4.5' } },
  )
  assert.ok(!page.includes('setGrokModel(this.value)'))
  assert.match(page, /id="grokModelPending"/)
  assert.match(page, /正在同步可选模型/)
  assert.match(page, /新助手首次完成一条对话后自动出现，本页会自动更新/)
  assert.match(page, /fetch\('\/api\/model-state'/)
  assert.match(page, /renderGrokModelState/)
  // 接口报错必须与「列表还没到」分开显示：否则服务端 500 会被渲染成
  // 「首次对话后自动出现」，用户永远在等一个不会来的东西。
  assert.match(page, /模型接口异常 HTTP/)
  assert.match(page, /请把这行告诉管理员/)
  for (const m of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    assert.doesNotThrow(() => new Function(m[1]), '模型待同步页面 script 块必须可解析')
  }
})

// ── v1.48.0：grok 自定义端点绑定（URL + API key）─────────────────────────
//
// ⚠️ 这一组必须单独存在。顶部那个「每个 script 块可解析」的默认 fixture
// 里 endpointBinding 是缺省的 → allowed 为假 → 整段 UI 与它的四个 JS 函数
// **一行都不渲染**，那道门看不见这里的任何代码。这正是本文件 684 行
// 已经写下过的教训（默认 fixture 盖不到变体），换个功能又踩一次。

function endpointPage(eb, user = {}) {
  return dashboardPage(
    { uid: 'u1', engine: 'xai', xai: {}, kimi: {}, ...user },
    { mySkills: [], sharedSkills: [], grokModel: { current: '', available: [], defaultModel: 'grok-4.5' }, endpointBinding: eb },
  )
}

test('灰度关闭 → 端点绑定的入口与表单不渲染（点了会 403 的入口，不如不给）', () => {
  const page = endpointPage({ allowed: false, mode: '', baseUrl: '', models: [], current: '' })
  // 守的是**可点的入口与可填的表单**，不是 JS 函数定义。四个 ep* 函数住在
  // 静态 script 块里、对所有人都注入，跟 keySubmit 那些一样——它们在没有
  // onclick 引用时是死代码，真正的防线是服务端那两个 403（灰度门在
  // endpointBindingAllowed，前端拿不到放开的办法）。把断言写成「函数不存在」
  // 会是在守一个不存在的边界。
  assert.ok(!page.includes('onclick="epOpen()"'), '灰度关闭时不该有可点的入口')
  assert.ok(!page.includes('id="epurl"'), '灰度关闭时不该渲染地址输入框')
  assert.ok(!page.includes('id="epkey"'), '灰度关闭时不该渲染 key 输入框')
  assert.ok(!page.includes('自定义接口地址'), '灰度关闭时不该出现这个功能的名字')
  // 正例锚：同一份页面在灰度开启时四项都必须出现，否则上面全绿也可能
  // 只是因为 endpointPage 压根没渲染出东西来
  const on = endpointPage({ allowed: true, mode: '', baseUrl: '', models: [], current: '' })
  assert.match(on, /onclick="epOpen\(\)"/)
  assert.match(on, /id="epurl"/)
  assert.match(on, /id="epkey"/)
  assert.match(on, /自定义接口地址/)
})

test('灰度开启 · 未绑定 → 渲染表单，script 块可解析', () => {
  const page = endpointPage({ allowed: true, mode: '', baseUrl: '', models: [], current: '' })
  assert.match(page, /id="epurl"/)
  assert.match(page, /id="epkey"/)
  assert.match(page, /type="password"/) // key 输入框不能明文回显
  assert.match(page, /未绑定/)
  let n = 0
  for (const m of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    n += 1
    assert.doesNotThrow(() => new Function(m[1]), `端点绑定页第 ${n} 个 script 块语法错误`)
  }
  assert.ok(n > 0, '一个 script 块都没有——页面结构变了？')
})

test('灰度开启 · 已绑定但没选模型 → 必须明说助手跑不了', () => {
  const page = endpointPage({
    allowed: true,
    mode: 'endpoint',
    baseUrl: 'https://api.example.com/v1',
    models: ['gpt-5.5', 'grok-4.5'],
    current: '',
  })
  assert.match(page, /还没选模型，助手暂时跑不了/)
  assert.match(page, /请选择（必选）/)
  // 自定义端点下**不许**出现「平台默认」那个选项——真机实测自动默认会选到
  // 图像模型，那种失败表现为答非所问，比直接报错难查得多
  assert.ok(!page.includes('平台默认（grok-4.5）'), '端点模式不该出现平台默认选项')
  assert.match(page, /setEndpointModel\(this\.value\)/)
  for (const m of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    assert.doesNotThrow(() => new Function(m[1]), '已绑定态 script 块必须可解析')
  }
})

test('灰度开启 · 已绑定且选了模型 → 显示地址、模型数与当前模型', () => {
  const page = endpointPage({
    allowed: true,
    mode: 'endpoint',
    baseUrl: 'https://api.example.com/v1',
    models: ['gpt-5.5', 'grok-4.5', 'claude-opus-4-6'],
    current: 'gpt-5.5',
  })
  assert.match(page, /https:\/\/api\.example\.com\/v1/)
  assert.match(page, /读到 3 个模型/)
  assert.match(page, /<option value="gpt-5\.5" selected>/)
  // 非 grok 模型必须能出现在下拉里（川哥定：任意 OpenAI 兼容网关）
  assert.match(page, /<option value="claude-opus-4-6">/)
  assert.ok(!page.includes('还没选模型'), '已选模型时不该再提示没选')
  assert.match(page, /epClear\(\)/)
})

test('端点绑定变体不出现 emoji（顶部那道 emoji 门只遍历固定 PAGES，盖不到本变体）', () => {
  const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu
  // 先证明这把尺子是活的：零命中必须配一个期望非零的锚，否则「0」既可能是
  // 干净，也可能是正则压根没生效（[[feedback_truncated_output_negative_conclusion]]）
  assert.equal('锚🔴'.match(EMOJI)?.length, 1, '检测器本身失效了')
  for (const eb of [
    { allowed: true, mode: '', baseUrl: '', models: [], current: '' },
    { allowed: true, mode: 'endpoint', baseUrl: 'https://api.example.com/v1', models: ['gpt-5.5'], current: '' },
    { allowed: true, mode: 'endpoint', baseUrl: 'https://api.example.com/v1', models: ['gpt-5.5'], current: 'gpt-5.5' },
  ]) {
    assert.doesNotMatch(endpointPage(eb), EMOJI, `端点变体 mode=${eb.mode || '未绑定'} 混进了 emoji`)
  }
})

test('端点地址是用户可控输入，必须转义后再进页面', () => {
  const page = endpointPage({
    allowed: true,
    mode: 'endpoint',
    baseUrl: 'https://evil.example.com/v1"><img src=x onerror=alert(1)>',
    models: ['gpt-5.5'],
    current: 'gpt-5.5',
  })
  assert.ok(!page.includes('<img src=x onerror='), '用户填的地址必须转义')
  assert.match(page, /&lt;img src=x onerror=/)
})

// ── v1.51.0 · Owner Bot 引擎面板（管理台）───────────────────────────────
test('Owner 面板 · 绑定/未绑定/未选模型三态渲染 + script 块全部可编译', () => {
  const base = {
    users: [], unlinkedBots: [], skills: [], orgs: [], persons: [],
    orphanRecovery: { report: { summary: {}, orphans: [], sqliteOps: {} }, pending: [], audit: [] },
  }
  const bound = adminPage({
    ...base,
    ownerEndpoint: {
      bound: true, baseUrl: 'https://gw.example.com/v1', host: 'gw.example.com',
      model: 'grok-4.5', contextWindow: 500000,
      models: [{ id: 'grok-4.5' }, { id: 'gpt-5.5' }],
    },
  })
  // 面板锚（塞在非首位）：标题、四个动作函数、当前模型、上下文窗口回显
  for (const anchor of ['oepSubmit', 'Owner Bot 引擎', 'oepSetModel', 'oepSetCw', 'oepClear', '/admin/api/owner-endpoint']) {
    assert.ok(bound.includes(anchor), `绑定态缺锚：${anchor}`)
  }
  assert.match(bound, /当前用 <span class="mono">grok-4\.5/)
  assert.ok(bound.includes('value="500000"'), '上下文窗口须回显')

  const unbound = adminPage({ ...base, ownerEndpoint: { bound: false } })
  assert.ok(unbound.includes('本机 SuperGrok 订阅'), '未绑定态必须说明当前走 device OAuth')
  // 「解绑」两个字在 oepClear 的 confirm 文案里恒在（script 块无条件渲染），
  // 判据必须收敛到按钮本身的 HTML 形状，否则恒红
  assert.ok(!unbound.includes('onclick="oepClear()">解绑'), '未绑定态不该渲染解绑按钮')
  assert.ok(bound.includes('onclick="oepClear()">解绑'), '绑定态必须有解绑按钮（正例锚）')

  const noModel = adminPage({
    ...base,
    ownerEndpoint: { bound: true, baseUrl: 'https://gw.example.com/v1', model: '', models: [{ id: 'a' }] },
  })
  assert.ok(noModel.includes('还没选模型'), '绑了没选模型必须给出警示')

  // 三态的每个 script 块都要能编译（oep* 是新加的，模板字符串最容易在这里静默炸）
  for (const [name, html] of [['bound', bound], ['unbound', unbound], ['noModel', noModel]]) {
    let n = 0
    for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      n += 1
      assert.doesNotThrow(() => new Function(m[1]), `${name} 第 ${n} 个 script 块语法错误`)
    }
    assert.ok(n >= 1, `${name} 一个 script 块都没抠到——正则或页面结构变了`)
  }
})

test('H-0065：记忆新建有 AI 自动档，UI 消费 classifySource 徽章', () => {
  const html = dashboardPage(DASH)
  // 自动档按钮在场（仅新建 draft 显示的逻辑在运行时，源码形状先锁住）
  assert.ok(html.includes("opt('AI 自动'"), '新建记忆必须提供 AI 自动分类档')
  // 自动档提交时三个分类字段与 tier 条件携带——否则执行面永远收到显式值，
  // 自动分类一次都不会触发（沉默失效，界面看不出来）
  assert.ok(html.includes('if(lifecycle||cognitiveType||memoryKind)'), 'create 必须条件携带分类字段')
  // 徽章消费 mirror 带出的 classifySource——消费缺失=分类了但用户永远看不见来源
  assert.ok(html.includes("classifySource==='auto'"), '详情页必须消费 classifySource 渲染 AI 分类徽章')
  assert.ok(html.includes('classifyConfidence'), '徽章 tooltip 必须带置信度')
  // 新建重置为自动档（空三元组），不再是钉死的 long/semantic/fact
  assert.ok(html.includes("MEM_META={lifecycle:'',cognitiveType:'',kind:''"), '新建默认必须是自动档')
})

test('H-0028：分享链三跳齐备——UI 容器/动作 → 路由 → store（漏任一跳=功能静默残缺）', async () => {
  const { readFile } = await import('node:fs/promises')
  // 跳 1 · UI：收件箱与发出管理容器 + 加载器 + 三个动作入口
  assert.ok(DASH.includes('id="shareInbox"'), 'skills 面板必须有收件箱容器')
  assert.ok(DASH.includes('id="shareOut"'), 'skills 面板必须有发出管理容器')
  assert.ok(DASH.includes('loadShares()'), '页面必须主动加载分享状态')
  assert.ok(DASH.includes("shareSkill('"), '自己的 skill 条目必须有分享入口')
  assert.ok(DASH.includes('分享给公司同事，对方确认后生效'), '分享入口必须展示全员范围语义')
  assert.ok(!DASH.includes('分享给同部门同事'), '页面不许残留旧的同部门范围文案')
  assert.ok(DASH.includes("action: 'share-decide'"), '收件箱必须能接受/拒绝')
  assert.ok(DASH.includes("action: 'share-revoke'"), '发出管理必须能撤回')
  // 跳 2 · 路由：会话身份绑定 + 全员范围 + 双视角列表与选人接口
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.ok(server.includes("body.action === 'share'"), '路由必须有 share 动作')
  // v1.58.1 川哥拍板全员可分享：不得再出现部门收窄，且目标必须校验已激活
  assert.ok(!server.includes('只能分享给同部门同事'), '分享范围已放开全员，不许残留部门收窄')
  assert.ok(server.includes('分享对象不存在或未激活'), '分享目标必须校验存在且已激活')
  assert.ok(server.includes("p === '/api/skill-shares'"), '必须有双视角列表路由')
  assert.ok(server.includes("p === '/api/share-targets'"), '必须有选人路由')
  const registry = await readFile(new URL('../lib/architecture-registry.mjs', import.meta.url), 'utf8')
  assert.ok(registry.includes('可分享对象（全员已激活用户）'), '白盒架构登记必须与全员范围一致')
  assert.ok(!registry.includes('可分享对象（同部门已激活同事）'), '白盒架构登记不许残留旧范围')
  // 跳 3 · store：领域动作 + share 副本纳入 pristine 跟随 + 撤回走 pristine 判定
  const store = await readFile(new URL('../lib/skills-store.mjs', import.meta.url), 'utf8')
  assert.ok(store.includes('async function shareCreate'), 'store 必须有 shareCreate')
  assert.ok(store.includes("['fork', 'share'].includes"), 'share 副本必须纳入 pristine 跟随')
  assert.ok(store.includes('来自 H 平台同事分享'), 'share 注释文案必须存在且可被 stripForkNote 剥离')
  assert.ok(/stripForkNote[\s\S]{0,400}来自 H 平台同事分享/.test(store), 'stripForkNote 必须兼容 share 注释')
  // 跳 4 · H-0086 接收方 Bot 提醒链：store 清单/回报 → internal 路由 → 架构登记
  assert.ok(store.includes('function shareNotifyPending'), 'store 必须有待提醒清单')
  assert.ok(store.includes('async function shareMarkNotified'), 'store 必须有送达回报')
  assert.ok(server.includes("p === '/internal/share-pending'"), '执行面拉取路由必须存在')
  assert.ok(server.includes("p === '/internal/share-notified'"), '执行面回报路由必须存在')
  assert.ok(registry.includes('分享待提醒清单'), '白盒架构登记必须含分享提醒拉取路由')
  assert.ok(registry.includes('分享提醒送达回报'), '白盒架构登记必须含分享提醒回报路由')
})

// ── v1.62.0 · 对话引擎区「线路」切换控件的渲染条件 ────────────────────
// 双份配置都在才渲染；只有一份 = 没得切，不给入口。灰度关着整段消失。
test('线路切换 · 双凭据+灰度开 → 渲染控件；缺任一 → 不渲染', () => {
  const base = { uid: 'u1', engine: 'xai', appId: 'cli_1', xai: {}, kimi: {} }
  const eb = (over) => ({
    mySkills: [],
    sharedSkills: [],
    endpointBinding: {
      allowed: true,
      mode: 'endpoint',
      baseUrl: 'https://api.example.com/v1',
      models: ['grok-4.5'],
      current: 'grok-4.5',
      contextWindow: 0,
      hasSubCreds: true,
      hasEndpointCreds: true,
      ...over,
    },
  })
  const both = dashboardPage(base, eb({}))
  assert.match(both, /name="xaichannel"/)
  assert.match(both, /switchChannel\('subscription'\)/)
  assert.match(both, /已保存 · 未启用|已绑定/) // 绑定区徽章存在
  // 只有端点、没订阅凭据 → 不渲染切换
  assert.doesNotMatch(dashboardPage(base, eb({ hasSubCreds: false })), /name="xaichannel"/)
  // 只有订阅、没端点凭据 → 不渲染切换
  assert.doesNotMatch(dashboardPage(base, eb({ hasEndpointCreds: false })), /name="xaichannel"/)
  // 灰度关 → 整段不渲染
  assert.doesNotMatch(dashboardPage(base, eb({ allowed: false })), /name="xaichannel"/)
  // 第三态徽章：mode 空但端点配置在 → 「已保存 · 未启用」
  const savedState = dashboardPage(base, eb({ mode: '' }))
  assert.match(savedState, /已保存 · 未启用/)
  assert.match(savedState, /一键切回/)
})

test('v1.64.0 刷新链三跳齐备：按钮 → 函数 → 路由（漏一跳 = 按钮点了没反应）', async () => {
  const { readFile } = await import('node:fs/promises')
  // 跳 1 · 租户 UI：端点模式下必须同时有刷新按钮、对应函数、以及快照时间。
  // 快照时间不是装饰——列表只在绑定/刷新时抓一次，不摆出来用户根本无从判断
  // 「网关新上的模型为什么不在下拉里」，只会以为平台坏了。
  const page = endpointPage({
    allowed: true,
    mode: 'endpoint',
    baseUrl: 'https://api.example.com/v1',
    models: ['grok-4.5', 'gpt-5.5'],
    current: 'grok-4.5',
    modelsAt: '2026-08-08T15:01:05.716Z',
  })
  assert.ok(page.includes('onclick="refreshEndpointModels()"'), '端点模式必须有可点的刷新入口')
  assert.ok(page.includes('async function refreshEndpointModels'), '按钮对应的函数必须存在')
  assert.match(page, /列表读取于 2026-08-08/, '必须摆出列表快照时间')
  assert.match(page, /接口新上的模型要点刷新才出现/, '必须说清列表不会自己更新')
  let n = 0
  for (const m of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    n += 1
    assert.doesNotThrow(() => new Function(m[1]), `刷新链页面第 ${n} 个 script 块语法错误`)
  }
  assert.ok(n > 0, '一个 script 块都没有——页面结构变了？')

  // 跳 2 · owner UI：管理台 Owner 引擎面板同一套
  const admin = adminPage({
    users: [],
    unlinkedBots: [],
    skills: [],
    orgs: [],
    ownerEndpoint: {
      bound: true,
      baseUrl: 'https://api-direct.example.com/v1',
      model: 'grok-4.5',
      models: [{ id: 'grok-4.5' }, { id: 'gpt-5.5' }],
      modelsAt: '2026-08-09T02:35:17.464Z',
      contextWindow: 500000,
    },
  })
  assert.ok(admin.includes('onclick="oepRefresh()"'), 'Owner 面板必须有可点的刷新入口')
  assert.ok(admin.includes('async function oepRefresh'), 'owner 刷新函数必须存在')
  assert.match(admin, /列表读取于 2026-08-09/, 'Owner 面板必须摆出快照时间')
  for (const m of admin.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    assert.doesNotThrow(() => new Function(m[1]), '管理台 script 块必须可解析')
  }

  // 跳 3 · 路由：两个端点都得在，且 dashboard 真的把 modelsAt 传下来了
  //（漏传就是 UI 永远显示不出快照时间，而页面测试用的是自造 fixture，看不出来）
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.ok(server.includes("p === '/api/endpoint-models-refresh'"), '租户刷新路由必须存在')
  assert.ok(server.includes("p === '/admin/api/owner-endpoint-refresh'"), 'owner 刷新路由必须存在')
  assert.ok(server.includes('modelsAt: subs.xai?.modelsAt'), 'dashboard 必须把 modelsAt 传给 UI')
  // 语义防线：刷新失败一律不能覆盖旧列表（清空会让 resolveChannelSwitch
  // 因 models 为空拒绝切回自定义接口，网关抖一下就把用户锁死）
  assert.ok(
    server.includes('保持旧列表原样'),
    '刷新失败保留旧列表这条语义必须留在代码里（含解释，别被后人当冗余删掉）',
  )
})

test('v1.64.0 灰度关闭 → 不渲染刷新入口（对照：开启时必须有）', () => {
  const off = endpointPage({ allowed: false, mode: 'endpoint', baseUrl: '', models: ['grok-4.5'], current: 'grok-4.5' })
  assert.ok(!off.includes('onclick="refreshEndpointModels()"'), '灰度关闭时不该有可点的刷新入口')
  // 阳性锚：同样的数据在灰度开启下必须出现，否则上面的断言可能只是因为
  // 「这个按钮压根没实现」而恒绿
  const on = endpointPage({ allowed: true, mode: 'endpoint', baseUrl: 'https://api.example.com/v1', models: ['grok-4.5'], current: 'grok-4.5' })
  assert.ok(on.includes('onclick="refreshEndpointModels()"'), '灰度开启时必须有刷新入口')
})
