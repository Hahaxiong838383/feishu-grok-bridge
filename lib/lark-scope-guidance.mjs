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
  // JSON 进卡片的字符上限。sendCard 按 9000 切块，而**被切开的 JSON 不能粘贴**，
  // 所以宁可不给 JSON 也不能给半截。留 1000 字符余量装文案。
  maxJsonChars = 8000,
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
  // 缺口大到 JSON 装不进一张卡时，逐项粘贴这条路本身就不成立了——那种应用
  // 通常是「几乎什么都没配」（实测新建 Bot：512 项里缺 510、横跨 42 个域），
  // 正确动作是去后台全选一次，而不是让用户拼 5 段被切碎的 JSON。
  const jsonChars = JSON.stringify(importJson, null, 2).length
  const oversized = jsonChars > maxJsonChars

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
    jsonChars,
    // 超限时置 null：给半截 JSON 比不给更糟——用户粘贴后会得到一份残缺配置
    importJson: oversized ? null : importJson,
    steps: oversized
      ? [
          '打开上面的链接（需要用创建这个应用的飞书账号登录）',
          '页面右上角 → 批量导入/导出权限 → 导出，先留一份现状备份',
          '回到权限列表，按域批量勾选（你这个应用基本是空的，全选最快）',
          '提交后等企业管理员审批通过（这一步没法自动化）',
          '回来对我说一声，我重新试',
        ]
      : [
          '打开上面的链接（需要用创建这个应用的飞书账号登录）',
          '页面右上角 → 批量导入/导出权限 → 导入',
          '粘贴下面的 JSON → 提交',
          '等企业管理员审批通过（这一步没法自动化）',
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
  if (g.oversized) {
    // 不给 JSON 就必须说清为什么，否则用户会以为平台漏发了附件
    lines.push(
      `你这个应用缺 ${g.missingCount} 项、横跨 ${g.domainCount} 个权限域，` +
        '逐项粘贴不现实（导入 JSON 会超出飞书单条消息容量被截断，粘贴过去是残缺的）。',
    )
    lines.push('直接在后台全选一次最快，勾多了我巡检时会告诉你哪些该取消。')
  } else {
    lines.push(`下面这段 JSON 是按你缺的 ${g.missingCount} 项生成的，直接粘贴就行：`)
  }
  return lines.join('\n')
}
