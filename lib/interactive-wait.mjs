const FEISHU_CLI_AUTH_URL_RE = /https:\/\/open\.feishu\.cn\/page\/cli\?[^\s<>()]+/i
const FEISHU_CLI_AUTH_RE = /lark-cli.{0,240}(?:config\s+init|没配置|未配置|授权)|open\.feishu\.cn\/page\/cli\?user_code=/is

export function extractUserActionRequest(text) {
  const tail = String(text || '').slice(-6000)
  if (!FEISHU_CLI_AUTH_RE.test(tail)) return null
  const url = tail.match(FEISHU_CLI_AUTH_URL_RE)?.[0] || ''
  if (!url) return null
  return {
    kind: 'feishu_cli_auth',
    url,
    title: '需要你完成飞书授权',
    message: '任务正在等待你完成飞书授权。点击下面按钮授权后，后台任务会继续执行；不用重新发任务。',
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
