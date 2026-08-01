const FEISHU_CLI_AUTH_URL_RE = /https:\/\/(?:open\.feishu\.cn\/page\/cli|accounts\.feishu\.cn\/oauth\/v1\/device\/verify)\?[^\s<>()]+/i
const FEISHU_CLI_AUTH_RE = /lark-cli.{0,240}(?:config\s+init|没配置|未配置|授权)|(?:open\.feishu\.cn\/page\/cli|accounts\.feishu\.cn\/oauth\/v1\/device\/verify)\?[^\s]*user_code=/is

const DOMAIN_ALIASES = new Map([
  ['base', 'base'],
  ['bitable', 'base'],
  ['calendar', 'calendar'],
  ['contact', 'contact'],
  ['doc', 'docs'],
  ['docs', 'docs'],
  ['drive', 'drive'],
  ['im', 'im'],
  ['mail', 'mail'],
  ['minutes', 'minutes'],
  ['okr', 'okr'],
  ['sheets', 'sheets'],
  ['task', 'task'],
  ['vc', 'vc'],
  ['wiki', 'wiki'],
])

const TEXT_DOMAIN_HINTS = [
  [/通讯录|部门|联系人|contact/i, 'contact'],
  [/飞书(?:日历|日程)|calendar/i, 'calendar'],
  [/飞书任务|待办事项|\btask\b/i, 'task'],
  [/多维表格|bitable|\bbase\b/i, 'base'],
  [/电子表格|sheets?/i, 'sheets'],
  [/知识库|wiki/i, 'wiki'],
  [/飞书文档|云文档|\bdocs?\b/i, 'docs'],
  [/云空间|drive/i, 'drive'],
  [/飞书消息|群聊|\bim\b/i, 'im'],
  [/邮箱|邮件|mail/i, 'mail'],
  [/飞书会议|妙记|\bvc\b|minutes/i, 'vc'],
  [/OKR/i, 'okr'],
]

function splitValues(value) {
  return String(value || '')
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

/**
 * lark-cli `auth login --domain` 接受的合法域（取自 CLI --help，1.0.71）。
 *
 * 为什么要白名单：域名是从 **Bot 的自然语言正文**里正则抠出来的，措辞一变就带脏字——
 * 实测 markdown 反引号会抠成 `slides\``、中文行尾会抠成 `slides）。`。
 * 这种值送进 broker 的 CLI 调用 → exit 2 → 起不了授权流 → **用户拿不到授权卡**
 * （2026-07-31 真机：产品专家撞墙，只降级成一张没有按钮的通用提示）。
 * 认不出来就丢掉、退回 --recommend，宁可范围宽一点也不能让整条链断掉。
 */
export const LARK_DOMAINS = new Set([
  'application', 'approval', 'apps', 'attendance', 'base', 'calendar', 'contact',
  'docs', 'drive', 'event', 'im', 'mail', 'markdown', 'mindnotes', 'minutes',
  'note', 'okr', 'sheets', 'slides', 'task', 'vc', 'wiki', 'all',
])

/** scope 形如 domain:resource:action；抠出来的值同样可能带 markdown/标点。 */
const SCOPE_RE = /^[a-z][a-z0-9_.-]*:[a-zA-Z0-9_.:-]+$/

/** 削掉两端非标识字符（反引号、中文标点、括号、逗号句号…）。 */
function trimJunk(value) {
  return String(value || '').replace(/^[^a-zA-Z0-9]+/, '').replace(/[^a-zA-Z0-9_.:-]+$/, '')
}

function flagValues(text, flag) {
  const values = []
  const pattern = new RegExp(`${flag}\\s+(?:"([^"]+)"|'([^']+)'|([^\\s]+))`, 'gi')
  for (const match of String(text || '').matchAll(pattern)) {
    values.push(...splitValues(match[1] || match[2] || match[3]))
  }
  return values
}

export function inferLarkAuthorization(text) {
  const source = String(text || '')
  const scopes = new Set(flagValues(source, '--scope').map(trimJunk).filter((item) => SCOPE_RE.test(item)))
  for (const match of source.matchAll(/(?:missing|required|缺少|需要)[^\n]{0,100}?([a-z][a-z0-9_.-]*:[a-z0-9_:.-]+)/gi)) {
    if (SCOPE_RE.test(trimJunk(match[1]))) scopes.add(trimJunk(match[1]))
  }
  const domains = new Set(
    flagValues(source, '--domain')
      .map(trimJunk)
      .map((item) => DOMAIN_ALIASES.get(item) || item)
      .filter((item) => LARK_DOMAINS.has(item)),
  )
  for (const match of source.matchAll(/lark-cli\s+([a-z][a-z0-9-]*)/gi)) {
    const domain = DOMAIN_ALIASES.get(match[1].toLowerCase())
    if (domain) domains.add(domain)
  }
  if (!domains.size && !scopes.size) {
    for (const [pattern, domain] of TEXT_DOMAIN_HINTS) {
      if (pattern.test(source)) domains.add(domain)
    }
  }
  return {
    domains: [...domains].sort(),
    scopes: [...scopes].sort(),
    recommend: domains.size === 0 && scopes.size === 0,
  }
}

/**
 * @param {string} text 本次输出块
 * @param {{context?: string}} [opts] 本任务到目前为止的累积输出
 */
export function extractUserActionRequest(text, { context = '' } = {}) {
  const tail = String(text || '').slice(-6000)
  if (!FEISHU_CLI_AUTH_RE.test(tail)) return null
  const detectedUrl = tail.match(FEISHU_CLI_AUTH_URL_RE)?.[0] || ''
  if (!detectedUrl) return null
  // 域/scope 要从**更大的上下文**推断：授权墙那一小段输出里通常只有 device code，
  // 真正说明「这次要什么权限」的是前面那些 lark-cli 调用（2026-08-01 真机：
  // grok 明明跑了 `calendar +agenda`，卡上却是 mode=recommend、域为空，
  // 于是引导只能甩出全部 374 项缺口，而不是日历那 24 项）。
  const authorization = inferLarkAuthorization(`${context}\n${tail}`.slice(-40_000))
  return {
    kind: 'feishu_cli_auth',
    url: /^https:\/\/accounts\.feishu\.cn\/oauth\/v1\/device\/verify\?/i.test(detectedUrl)
      ? detectedUrl
      : '',
    detectedLegacyUrl: /\/page\/cli\?/i.test(detectedUrl),
    ...authorization,
    title: '授权当前机器人',
    message: '任务正在等待飞书授权。平台会重新生成当前机器人的专属授权卡；完成后后台任务自动继续，不用重新发送。',
  }
}

export function createOutputPublisher({ onProgress, onUserActionRequired, log = () => {} } = {}) {
  let userActionSent = false
  // 累积本任务的输出，供授权请求推断域/scope 用。撞上授权墙那一刻，
  // 「要什么权限」的线索早在前面几个 lark-cli 调用里了，只看当前块必然推不出。
  // 有上限，长任务不至于把内存吃穿。
  let seen = ''
  return function publish(stdout, stderr = '') {
    const text = String(stdout || '').trim()
    if (text && onProgress) Promise.resolve(onProgress(text)).catch(() => {})
    if (userActionSent || !onUserActionRequired) return null
    const chunk = `${stdout || ''}\n${stderr || ''}`
    seen = `${seen}${chunk}`.slice(-40_000)
    const request = extractUserActionRequest(chunk, { context: seen })
    if (!request) return null
    userActionSent = true
    log('user action required', request.kind)
    Promise.resolve(onUserActionRequired(request)).catch(() => {})
    return request
  }
}

/**
 * Bot 在回复里**声称**已经触发/已发授权卡。
 *
 * 2026-08-01 真机：grok 读到历史里自己上次说的「我已触发飞书日历授权，平台会给
 * 你发授权卡」，一字不差照抄了一遍——turns 15→5，一次 lark-cli 都没调，输出里
 * 没有授权 URL，检测器不触发，用户等的卡永远不会来。历史截断（chat-history）
 * 拿掉了最强的诱因，但模型凭空这么说仍然可能。
 *
 * ⚠️ 这个函数**不判定撒谎**。bridge.mjs 里那条既有决策依然成立：语义检测不可靠
 * （"表格改好了"不含"已写入"），机器替人下结论会误伤。它只回答一个便宜的问题
 * ——「要不要去查一下平台侧是不是真发了卡」。真正的决策依据是平台自己的权限
 * 探测：探测说不缺权限就什么都不做，所以这里宁可宽一点（代价是白查一次，
 * 且探测有 15 分钟缓存），也别漏掉真的卡在授权墙前的用户。
 */
const AUTH_CLAIM_PATTERNS = [
  /授权卡/,
  /权限卡/,
  /(已|会|将)(经)?\s*(触发|发起|发送|生成|申请|推送)[^。\n]{0,12}(授权|权限)/,
  /(平台|系统)[^。\n]{0,10}(会|将)[^。\n]{0,10}(发|推)[^。\n]{0,10}(授权|权限)/,
  /请(点击|点|按)[^。\n]{0,16}(完成)?授权/,
  /等待[^。\n]{0,8}授权/,
]

export function claimsLarkAuthTriggered(text) {
  const s = String(text || '')
  if (!s) return false
  return AUTH_CLAIM_PATTERNS.some((re) => re.test(s))
}
