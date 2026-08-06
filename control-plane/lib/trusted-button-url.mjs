const TRUSTED_BUTTON_HOSTS = new Set([
  'open.feishu.cn',
  'open.larksuite.com',
  'accounts.feishu.cn',
  'accounts.larksuite.com',
  'ai.kidshub.cn',
  'futurus.feishu.cn',
])

export function isTrustedButtonUrl(url) {
  try {
    const parsed = new URL(String(url || ''))
    return parsed.protocol === 'https:' && TRUSTED_BUTTON_HOSTS.has(parsed.hostname)
  } catch {
    return false
  }
}

export function isTrustedFeedbackFormUrl(url) {
  try {
    const parsed = new URL(String(url || ''))
    return parsed.protocol === 'https:' &&
      parsed.hostname === 'futurus.feishu.cn' &&
      parsed.pathname.startsWith('/share/base/form/')
  } catch {
    return false
  }
}
