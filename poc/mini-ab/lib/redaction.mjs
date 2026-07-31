const IDENTIFIER = /\b(?:ou|oc|cli)_[A-Za-z0-9]{8,}\b/g
const BEARER = /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi
const API_KEY = /\bsk-[A-Za-z0-9_-]{12,}\b/g
const AUTH_URL = /https?:\/\/[^\s"']*(?:oauth|device\/verify|authorize)[^\s"']*/gi

function redactString(value) {
  return String(value)
    .replace(BEARER, '[REDACTED_BEARER]')
    .replace(API_KEY, '[REDACTED_API_KEY]')
    .replace(IDENTIFIER, '[REDACTED_ID]')
    .replace(AUTH_URL, '[REDACTED_AUTH_URL]')
}

export function redactValue(value, depth = 0) {
  if (depth > 8) return '[TRUNCATED]'
  if (typeof value === 'string') return redactString(value)
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      /token|secret|password|authorization/i.test(key) ? 'redacted' : key,
      /token|secret|password|authorization/i.test(key) ? '[REDACTED]' : redactValue(item, depth + 1),
    ]),
  )
}
