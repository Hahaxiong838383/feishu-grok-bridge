/**
 * h-control · magic links (one-time, 10 min) + HMAC session cookies (24 h).
 * Magic links live in memory only — a restart voids pending links; the bot
 * simply issues a fresh one on the next 「配置」.
 */
import crypto from 'node:crypto'

const MAGIC_TTL_MS = 10 * 60 * 1000
const SESSION_TTL_MS = 24 * 60 * 60 * 1000
export const COOKIE_NAME = 'hsid'

export function createSessions({ secret, baseUrl }) {
  if (!secret || secret.length < 32) {
    throw new Error('SESSION_SECRET must be >=32 chars')
  }
  const magic = new Map() // token -> { uid, exp }

  function sweep() {
    const now = Date.now()
    for (const [t, v] of magic) if (v.exp < now) magic.delete(t)
  }

  function issueMagicLink(uid) {
    sweep()
    const token = crypto.randomBytes(24).toString('base64url')
    magic.set(token, { uid, exp: Date.now() + MAGIC_TTL_MS })
    return { token, url: `${baseUrl}/d/${token}`, expiresInSec: MAGIC_TTL_MS / 1000 }
  }

  /** One-time consume; returns uid or null. */
  function consumeMagicLink(token) {
    sweep()
    const v = magic.get(token)
    if (!v) return null
    magic.delete(token)
    if (v.exp < Date.now()) return null
    return v.uid
  }

  function sign(payload) {
    return crypto.createHmac('sha256', secret).update(payload).digest('base64url')
  }

  function issueCookie(uid) {
    const exp = Date.now() + SESSION_TTL_MS
    const payload = Buffer.from(`${uid}.${exp}`).toString('base64url')
    const value = `${payload}.${sign(payload)}`
    return (
      `${COOKIE_NAME}=${value}; Path=/; Max-Age=${SESSION_TTL_MS / 1000}; ` +
      'HttpOnly; Secure; SameSite=Lax'
    )
  }

  /** Verify a Cookie header; returns uid or null. */
  function verifyCookie(cookieHeader) {
    const m = String(cookieHeader || '').match(
      new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`),
    )
    if (!m) return null
    const [payload, mac] = m[1].split('.')
    if (!payload || !mac) return null
    const want = sign(payload)
    const a = Buffer.from(mac)
    const b = Buffer.from(want)
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
    const raw = Buffer.from(payload, 'base64url').toString('utf8')
    const i = raw.lastIndexOf('.')
    if (i <= 0) return null
    const uid = raw.slice(0, i)
    const exp = Number(raw.slice(i + 1))
    if (!uid || !Number.isFinite(exp) || exp < Date.now()) return null
    return uid
  }

  function pendingCount() {
    sweep()
    return magic.size
  }

  // 注册链接：HMAC 无状态、限时（默认 30min）、可多次打开（注册可能重试）。
  // 建成的 Bot 仍需 cc 激活才上线，所以链接泄露最多建孤立 Bot（不激活无害）。
  const REGISTER_TTL_MS = 30 * 60 * 1000
  function issueRegisterLink(ttlMs = REGISTER_TTL_MS) {
    const exp = Date.now() + ttlMs
    const payload = Buffer.from(
      `reg.${exp}.${crypto.randomBytes(6).toString('hex')}`,
    ).toString('base64url')
    const token = `${payload}.${sign(payload)}`
    return { token, url: `${baseUrl}/register/${token}`, expiresInSec: Math.floor(ttlMs / 1000) }
  }
  function verifyRegisterToken(token) {
    const [payload, mac] = String(token || '').split('.')
    if (!payload || !mac) return false
    const want = sign(payload)
    const a = Buffer.from(mac)
    const b = Buffer.from(want)
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false
    const raw = Buffer.from(payload, 'base64url').toString('utf8')
    if (!raw.startsWith('reg.')) return false
    const exp = Number(raw.split('.')[1])
    return Number.isFinite(exp) && exp > Date.now()
  }

  // 管理员会话（独立 cookie `hadm`，HMAC 签名，12h）。
  const ADMIN_COOKIE = 'hadm'
  const ADMIN_TTL_MS = 12 * 60 * 60 * 1000
  function issueAdminCookie() {
    const exp = Date.now() + ADMIN_TTL_MS
    const payload = Buffer.from(`admin.${exp}`).toString('base64url')
    const value = `${payload}.${sign(payload)}`
    return (
      `${ADMIN_COOKIE}=${value}; Path=/; Max-Age=${ADMIN_TTL_MS / 1000}; ` +
      'HttpOnly; Secure; SameSite=Lax'
    )
  }
  function verifyAdminCookie(cookieHeader) {
    const m = String(cookieHeader || '').match(
      new RegExp(`(?:^|;\\s*)${ADMIN_COOKIE}=([^;]+)`),
    )
    if (!m) return false
    const [payload, mac] = m[1].split('.')
    if (!payload || !mac) return false
    const a = Buffer.from(mac)
    const b = Buffer.from(sign(payload))
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false
    const raw = Buffer.from(payload, 'base64url').toString('utf8')
    if (!raw.startsWith('admin.')) return false
    const exp = Number(raw.slice('admin.'.length))
    return Number.isFinite(exp) && exp > Date.now()
  }

  return {
    issueMagicLink,
    consumeMagicLink,
    issueCookie,
    verifyCookie,
    pendingCount,
    issueRegisterLink,
    verifyRegisterToken,
    issueAdminCookie,
    verifyAdminCookie,
  }
}
