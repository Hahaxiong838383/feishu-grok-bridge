/**
 * 权限缺口的「自助修复」引导（2026-08-01）。
 *
 * 解决的是这个真实困境：某租户约日程连续失败，连点三轮授权卡都没用——因为
 * 缺的权限**应用侧压根没配**，而授权卡只能拿到「应用已配置权限」的子集。
 * 用户看到的是"授权成功但还是不行"，平台侧当时也答不出为什么。
 *
 * 飞书把权限生命周期分成两个阶段，卡在哪一阶段决定了该做什么：
 *
 *   阶段 1  开发者后台勾权限 → 企业管理员审批 → 应用「拥有」该权限
 *           ↑ 无任何 API 可自动化（lark-cli 无写命令；application v6 是 GET）
 *   阶段 2  用户扫码授权 → user token 拿到「应用已有权限」的子集
 *           ↑ 平台已全自动（auth-broker 自动推卡 + --recommend）
 *
 * 阶段 2 已经做到极限，剩下的全在阶段 1。这个模块不试图自动化阶段 1——
 * 那做不到——而是把用户的人工路径从「报错 → 搞懂为什么 → 找到页面 → 知道该勾
 * 什么」四步压成一次点击。**管理员审批那一下无论如何省不掉。**
 */

const CONSOLE_BASE = process.env.H_LARK_CONSOLE_BASE || 'https://open.feishu.cn/app'

/** 权限域的人话名，用于告诉用户"缺的是什么能力"而不是甩一串 scope 名。 */
const DOMAIN_LABEL = {
  im: '消息与群组',
  calendar: '日历与日程',
  contact: '通讯录',
  mail: '邮箱',
  vc: '视频会议',
  minutes: '妙记',
  docs: '云文档',
  docx: '新版文档',
  sheets: '电子表格',
  drive: '云空间',
  wiki: '知识库',
  base: '多维表格',
  task: '任务',
  approval: '审批',
  search: '搜索',
  directory: '组织架构',
  hire: '招聘',
  performance: '绩效',
  okr: 'OKR 目标',
  offline_access: '长期授权',
  // 2026-08-01 真机：卡上出现了裸的 "aily(22)"，用户不知道那是什么。
  // 下面几个是实测缺口里真出现过的域，补上人话名。
  aily: '智能伙伴',
  application: '应用管理',
  admin: '管理后台',
  bitable: '多维表格',
  helpdesk: '服务台',
  moments: '公司圈',
  board: '画板',
  lingo: '词典',
  baike: '百科',
  attendance: '考勤',
  corehr: '人事',
  payroll: '薪酬',
  acs: '门禁',
  trust_party: '关联组织',
  personal_settings: '个人设置',
  optical_char_recognition: '智能识别',
  speech_to_text: '语音识别',
  translation: '翻译',
  human_authentication: '实名认证',
  compensation: '薪酬管理',
}

export function domainLabel(domain) {
  return DOMAIN_LABEL[domain] || domain
}

/** 开发者后台该 App 的权限管理页直达链接。 */
export function consoleUrl(appId) {
  const id = String(appId || '').trim()
  if (!/^cli_[A-Za-z0-9]+$/.test(id)) return null // 拼不出合法链接就不给，别送用户去 404
  return `${CONSOLE_BASE}/${id}/auth`
}

/**
 * 按用户**实际缺口**裁剪导入 JSON。
 *
 * 刻意不发全量 512：用户要在后台核对这一堆，给他 512 项等于让他自己找差异。
 * 只给缺的，粘贴即所需。
 *
 * tenant 档**按 user 缺口涉及的域收窄**（2026-08-01 实测修正）：原先给基线全量
 * 668 项，理由是「lark-cli 只能查 user 档，平台无从得知 tenant 侧缺什么」。
 * 但实测「缺 24 项 calendar」的场景生成了 24.3KB JSON——user 24 项、tenant 668 项，
 * 体积全是 tenant 撑的，且超出飞书单卡容量后会被切块，**JSON 切开即废**。
 * 收窄到同域后降到 1.9KB。语义也更一致：这次修的是日历，就给日历的两档。
 */
export function buildImportJson(missingUserScopes = [], baselineTenantScopes = []) {
  const user = [...new Set(missingUserScopes.map(String).filter(Boolean))].sort()
  const domains = new Set(user.map((s) => s.split(':')[0]))
  const tenant = [
    ...new Set(
      baselineTenantScopes
        .map(String)
        .filter(Boolean)
        // user 缺口为空时不收窄（调用方显式只要 tenant 档的场景）
        .filter((s) => !domains.size || domains.has(s.split(':')[0])),
    ),
  ].sort()
  return { scopes: { tenant, user } }
}

/**
 * 把「该用户的全部缺口」收窄到「这次请求相关的那部分」。
 *
 * 为什么必须收窄：有的租户应用侧只有 2 个 scope，缺口 510 项。用户只是想约个
 * 日程，却收到一份 510 项的 JSON——他无法判断哪些是当下必需的，多半就放弃了。
 * 按本次请求的 domain/scope 过滤后通常只剩几项，粘贴完立刻能用。
 *
 * 请求侧为空（recommend 模式，飞书推荐集合）时无从收窄，返回全部缺口——
 * 那种情况本来就是"什么都没配"，全给反而正确。
 */
export function narrowToRequest(missingInApp = [], { domains = [], scopes = [] } = {}) {
  const all = missingInApp.map(String).filter(Boolean)
  const domainSet = new Set(domains.map(String).filter(Boolean))
  const scopeSet = new Set(scopes.map(String).filter(Boolean))
  if (!domainSet.size && !scopeSet.size) return all
  const hit = all.filter((s) => scopeSet.has(s) || domainSet.has(s.split(':')[0]))
  // 一条都没命中说明请求的权限应用侧其实都有（问题在别处），此时不该给后台引导
  return hit
}

/**
 * 生成完整引导。返回 null 表示「这个缺口不需要去后台」——
 * 那种情况该走授权卡，别把用户往后台赶。
 *
 * @param {{uid:string, appId:string, missingInApp:string[], tenantScopes?:string[], maxDomains?:number}} o
 */
export function buildGuidance({
  uid,
  appId,
  missingInApp = [],
  tenantScopes = [],
  maxDomains = 6,
  // 飞书错误报文里带的申请页链接（含预填 scope），优先于自拼
  feishuConsoleUrl = null,
  // 连"查询自身权限"都被挡住时，报文点名缺的那几项元权限
  blockedByScopes = [],
  // JSON 单条消息的字符上限。**这个门槛必须盯 sendText 的 3500 切块**，不是
  // sendCard 的 9000——JSON 走的是纯文本消息通道（feishu-send splitText 3500）。
  // 2026-08-11 真机教训：这里曾设 8000，7174 字符的 JSON 判定「装得下」走了
  // sendText，被静默切成 3 条，每条都不是合法 JSON，用户粘进飞书后台报
  // 「格式错误，请检查」。3400 留 100 字符余量，超过就改文件投递（内容不变）。
  maxJsonChars = 3400,
} = {}) {
  const missing = [...new Set(missingInApp.map(String).filter(Boolean))]
  const blocked = [...new Set(blockedByScopes.map(String).filter(Boolean))]
  // 两种都没有才是「不需要去后台」；只要探测被挡住，就必须告诉用户
  if (!missing.length && !blocked.length) return null

  // 飞书自己给的链接直接指向要申请的那几项，比按 appId 拼的准。
  // 2026-08-01 教训：我手拼 /app/<id>/auth，而报文里本来就带着更好的。
  const url = (typeof feishuConsoleUrl === 'string' && feishuConsoleUrl.startsWith('https://open.feishu.cn/')
    ? feishuConsoleUrl
    : null) || consoleUrl(appId)
  const byDomain = new Map()
  for (const s of missing) {
    const d = s.split(':')[0]
    byDomain.set(d, (byDomain.get(d) || 0) + 1)
  }
  const domains = [...byDomain.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([domain, count]) => ({ domain, label: domainLabel(domain), count }))

  const shown = domains.slice(0, maxDomains)
  const restCount = domains.length - shown.length
  // 截断必须说出来——否则用户以为"就这几项"，勾完发现还是不行
  const summary =
    shown.map((d) => `${d.label}(${d.count})`).join('、') +
    (restCount > 0 ? ` 等 ${domains.length} 个权限域` : '')

  const importJson = buildImportJson(missing, tenantScopes)
  const jsonChars = JSON.stringify(importJson, null, 2).length
  // 装不进一张卡（sendCard 按 9000 字符切块，切开的 JSON 粘贴过去是残缺配置）。
  //
  // ⚠️ 这里**曾经**的兜底是「让用户去后台全选一次」。那是个错误建议：全选会勾上
  // corehr / payroll / attendance / acs 等 11 个禁止域——正是标准包特意排除的那些。
  // 照做等于先制造一个隐私风险窗口，再让巡检去收拾。
  //
  // 正确解是把**完整 JSON 原样交到用户手里**：超容量时改用文件发送，内容一字不减。
  // JSON 永远给，只是换个通道。
  const deliverAsFile = jsonChars > maxJsonChars
  const oversized = deliverAsFile

  return {
    uid,
    appId,
    url,
    // 探测本身被挡住时的元权限缺口：这类用户连"缺什么"都查不出来，
    // 不单独说明的话，他只会看到一句「查不到」而不知道从哪下手
    blockedByScopes: blocked,
    // 没有 url 时不能让用户无从下手，退化成让他自己在后台找这个 appId
    urlFallback: url ? null : `开发者后台搜索应用 ${appId} → 权限管理`,
    missingCount: missing.length,
    domainCount: domains.length,
    domains,
    summary,
    oversized,
    // 超容量只改**投递通道**（文件），不改内容——JSON 一字不减
    deliverAsFile,
    jsonChars,
    importJson,
    steps: [
      '打开上面的链接（需要用创建这个应用的飞书账号登录）',
      '页面右上角 → 批量导入/导出权限 → 导出，先留一份现状备份',
      deliverAsFile
        ? '点「导入」，把我随后发你的 JSON 文件内容粘贴进去'
        : '点「导入」，粘贴下面这段 JSON',
      '提交后等企业管理员审批通过（这一步没法自动化）',
      '回来对我说一声，我重新试',
    ],
  }
}

/**
 * 渲染成给用户看的一段话。**不含任何 token / open_id**。
 *
 * 措辞刻意直说事、不用机器人腔（对应行为规则 P24）：用户此刻正卡着，
 * 需要的是"怎么办"，不是"很抱歉地通知您"。
 */
export function renderGuidanceText(g) {
  if (!g) return ''
  const lines = []
  if (g.blockedByScopes?.length) {
    // 这种状态下平台连"你缺哪些权限"都查不出来，先把这层说清楚，
    // 否则用户对着一句「查不到」无从下手
    lines.push('这件事我做不了，而且现在连"你缺哪些权限"我都查不出来了——')
    lines.push(`应用缺这几项基础权限：${g.blockedByScopes.join('、')}。`)
    lines.push('把它们补上之后，我才能告诉你还差什么。')
  } else {
    lines.push(`这件事我做不了，缺权限：${g.summary}。`)
  }
  lines.push('')
  lines.push('这类缺口点授权卡没用——权限得先在开发者后台开通，授权只能拿到已开通的部分。')
  lines.push('')
  lines.push(g.url ? `你的应用权限页：${g.url}` : g.urlFallback)
  lines.push('')
  g.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`))
  lines.push('')
  if (g.deliverAsFile) {
    // 说清「文件马上到」，否则用户以为平台漏发了附件。
    // ⚠️ 绝不能建议「后台全选」——那会勾上 corehr/payroll/acs 等 11 个禁止域。
    lines.push(
      `你缺的这 ${g.missingCount} 项横跨 ${g.domainCount} 个权限域，导入 JSON 有 ` +
        `${Math.round(g.jsonChars / 1024)}KB，塞进消息会被截断，所以我用**文件**发你（下一条）。`,
    )
    lines.push('下载后把内容粘进导入框即可。这份清单已经排除了人事、薪酬、考勤、门禁这些不该给的权限——**别在后台用「全选」**，那会把它们一起勾上。')
  } else {
    // JSON 单独发在下一条：卡片里的代码块只能框选，手机上几乎选不准
    lines.push(
      `JSON 我单独发在下一条（按你缺的 ${g.missingCount} 项生成）——**长按那条消息就能整条复制**，粘进导入框即可。`,
    )
  }
  return lines.join('\n')
}

/**
 * 把导入 JSON 按域切成多份**各自完整合法**的 JSON。
 *
 * 只在文件发送失败时用（比如应用还没有发文件所需的 im 权限——恰恰是权限
 * 最缺的用户最可能撞上）。每一份都能单独粘贴导入，用户多导几次即可；
 * 切分边界永远落在域上，不会把一个域劈成两半。
 *
 * 单个域自身就超限时不再细切——那份仍然完整输出，宁可让它偏大，
 * 也不能产出一份粘贴后残缺的配置。
 */
export function splitImportJsonByDomain(importJson, maxChars = 8000) {
  const user = importJson?.scopes?.user || []
  const tenant = importJson?.scopes?.tenant || []
  const domains = [...new Set(user.map((s) => s.split(':')[0]))].sort()
  const byDomain = domains.map((d) => ({
    domain: d,
    user: user.filter((s) => s.split(':')[0] === d),
    tenant: tenant.filter((s) => s.split(':')[0] === d),
  }))
  const parts = []
  let cur = { user: [], tenant: [] }
  const sizeOf = (c) => JSON.stringify(buildImportJson(c.user, c.tenant), null, 2).length
  for (const grp of byDomain) {
    const next = { user: [...cur.user, ...grp.user], tenant: [...cur.tenant, ...grp.tenant] }
    if (cur.user.length && sizeOf(next) > maxChars) {
      parts.push(cur)
      cur = { user: [...grp.user], tenant: [...grp.tenant] }
    } else {
      cur = next
    }
  }
  if (cur.user.length) parts.push(cur)
  return parts.map((p, i) => ({
    part: i + 1,
    total: parts.length,
    json: buildImportJson(p.user, p.tenant),
  }))
}

/**
 * 「应用未配置」的 owner 摘要卡（P2b 事件驱动化，2026-08-03）。
 *
 * 用户侧引导卡解决「用户该做什么」；这张解决「管理员怎么知道谁卡住了」——
 * 此前只能靠定期扫权限清单表。触发即事件驱动：任何租户任务撞到后台未开通的
 * 权限，owner Bot 给管理员推一张摘要（去重在调用方，同一应用 24h 一次）。
 * 只含身份 / 权限元数据（姓名、uid、appId、缺口域汇总），不含任何对话内容。
 */
export function buildConsoleGapOwnerCard({ userName = '', uid = '', appId = '', guidance = {} } = {}) {
  const who = userName ? `${userName}（${uid}）` : (uid || '未知租户')
  const gap = guidance.blockedByScopes?.length
    ? `连权限自查都被挡住，缺元权限：${guidance.blockedByScopes.join('、')}`
    : `缺口：${guidance.summary || '未知'}（共 ${guidance.missingCount ?? '?'} 项）`
  const lines = [
    `**${who}** 的 Bot 在任务里撞到「应用未配置」的权限——点授权卡拿不到，需要开发者后台开通：`,
    '',
    gap,
    '',
    `应用：\`${appId || guidance.appId || '?'}\``,
    guidance.url ? `权限页：${guidance.url}` : (guidance.urlFallback || `开发者后台搜索应用 ${appId || guidance.appId || ''} → 权限管理`),
    '',
    '用户侧已同步收到操作引导与导入 JSON；同一应用 24 小时内只提醒一次。',
  ]
  return {
    title: '🧩 租户权限缺口（需后台配置）',
    template: 'orange',
    body: lines.join('\n'),
  }
}
