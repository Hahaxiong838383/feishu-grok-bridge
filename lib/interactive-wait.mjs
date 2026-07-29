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
  const scopes = new Set(flagValues(source, '--scope'))
  for (const match of source.matchAll(/(?:missing|required|缺少|需要)[^\n]{0,100}?([a-z][a-z0-9_.-]*:[a-z0-9_:.-]+)/gi)) {
    scopes.add(match[1])
  }
  const domains = new Set(flagValues(source, '--domain').map((item) => DOMAIN_ALIASES.get(item) || item))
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

export function extractUserActionRequest(text) {
  const tail = String(text || '').slice(-6000)
  if (!FEISHU_CLI_AUTH_RE.test(tail)) return null
  const detectedUrl = tail.match(FEISHU_CLI_AUTH_URL_RE)?.[0] || ''
  if (!detectedUrl) return null
  const authorization = inferLarkAuthorization(tail)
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
  return function publish(stdout, stderr = '') {
    const text = String(stdout || '').trim()
    if (text && onProgress) Promise.resolve(onProgress(text)).catch(() => {})
    if (userActionSent || !onUserActionRequired) return null
    const request = extractUserActionRequest(`${stdout || ''}\n${stderr || ''}`)
    if (!request) return null
    userActionSent = true
    log('user action required', request.kind)
    Promise.resolve(onUserActionRequired(request)).catch(() => {})
    return request
  }
}
