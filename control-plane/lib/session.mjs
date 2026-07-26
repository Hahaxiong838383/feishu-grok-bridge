/**
 * h-control · magic links (one-time, 10 min) + HMAC session cookies (24 h).
 * Magic links live in memory only — a restart voids pending links; the bot
 * simply issues a fresh one on the next 「配置」.
 */
import crypto from 'node:crypto'
import { sanitizeEngine } from './providers.mjs'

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
  /**
   * 注册链接：HMAC 无状态、限时、可多次打开（注册可能重试）。
   * **开通意图（uid/engine/org）签进 token**——用户扫完码控制面据此自动建号 +
   * 关联 Bot + 激活，管理员零手工（原来要用户回传 appId 再手动关联，太人工）。
   * 链接泄露的风险边界：只能占用这一个预分配 uid 并建自己的 Bot，拿不到任何
   * 他人数据；uid 已被占用时注册流会拒绝落号。
   */
  function issueRegisterLink({
    uid = '',
    engine = 'grok',
    org = '',
    existing = false,
    ttlMs = REGISTER_TTL_MS,
  } = {}) {
    const exp = Date.now() + ttlMs
    const body = {
      t: 'reg',
      exp,
      n: crypto.randomBytes(6).toString('hex'),
      uid: String(uid || ''),
      engine: sanitizeEngine(engine),
      org: String(org || ''),
      // x=1 → 落地页允许「选择已有应用」（关掉 createOnly）。签进 token 而不是
      // 让前端传：否则任何人改个请求参数就能绕过这道防护。缺省不带 = 只能新建。
      ...(existing ? { x: 1 } : {}),
    }
    const payload = Buffer.from(JSON.stringify(body)).toString('base64url')
    const token = `${payload}.${sign(payload)}`
    return {
      token,
      url: `${baseUrl}/register/${token}`,
      expiresInSec: Math.floor(ttlMs / 1000),
      uid: body.uid,
      engine: body.engine,
      org: body.org,
    }
  }
  /** @returns {false | {uid, engine, org}} */
  function verifyRegisterToken(token) {
    const [payload, mac] = String(token || '').split('.')
    if (!payload || !mac) return false
    const want = sign(payload)
    const a = Buffer.from(mac)
    const b = Buffer.from(want)
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false
    const raw = Buffer.from(payload, 'base64url').toString('utf8')
    // 新格式：JSON（带开通意图）。旧格式 `reg.<exp>.<rand>` 仍接受（无意图，
    // 退回「建完 Bot 进待关联列表」的老路径），避免在途链接失效。
    if (raw.startsWith('{')) {
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        return false
      }
      if (body?.t !== 'reg') return false
      if (!Number.isFinite(body.exp) || body.exp <= Date.now()) return false
      return {
        uid: String(body.uid || ''),
        engine: sanitizeEngine(body.engine),
        org: String(body.org || ''),
        existing: body.x === 1,
      }
    }
    if (!raw.startsWith('reg.')) return false
    const exp = Number(raw.split('.')[1])
    if (!Number.isFinite(exp) || exp <= Date.now()) return false
    return { uid: '', engine: 'grok', org: '', existing: false }
  }

  /**
   * 自动登录链接（飞书卡片「打开我的后台」按钮用）。
   *
   * 为什么不复用 magic link：magic link 是**一次性 + 10 分钟**，为「配置」命令
   * 当场生成当场用而设计。卡片会长期躺在聊天记录里，用户三天后点还得能用，
   * 一次性链接点开就是「已失效」。所以这里用 HMAC 无状态签名 + 7 天有效 +
   * 可重复点。
   *
   * 风险边界：链接只出现在用户与**他自己的** Bot 的单聊里，等价于他的飞书账号
   * 本身；且只能进他自己的 dashboard（绑订阅 / 管自己的 skills），拿不到他人
   * 数据、进不了管理台。
   */
  const AUTOLOGIN_TTL_MS = 7 * 24 * 60 * 60 * 1000
  function issueAutoLogin(uid, ttlMs = AUTOLOGIN_TTL_MS) {
    const exp = Date.now() + ttlMs
    const payload = Buffer.from(JSON.stringify({ t: 'go', uid: String(uid), exp })).toString('base64url')
    const token = `${payload}.${sign(payload)}`
    return { token, url: `${baseUrl}/go/${token}`, expiresInSec: Math.floor(ttlMs / 1000) }
  }
  /** @returns {string|null} uid */
  function verifyAutoLogin(token) {
    const [payload, mac] = String(token || '').split('.')
    if (!payload || !mac) return null
    const a = Buffer.from(mac)
    const b = Buffer.from(sign(payload))
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
    let body
    try {
      body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    } catch {
      return null
    }
    if (body?.t !== 'go' || !body.uid) return null
    if (!Number.isFinite(body.exp) || body.exp <= Date.now()) return null
    return String(body.uid)
  }

  /**
   * 飞书 OAuth 的 state（防 CSRF：回调必须能证明是我们发起的）。
   * 10 分钟够走完一次授权，签进 uid + appId 让回调知道要更新谁。
   */
  const AUTHZ_TTL_MS = 10 * 60 * 1000
  function issueAuthzState({ uid, appId }) {
    const exp = Date.now() + AUTHZ_TTL_MS
    const payload = Buffer.from(
      JSON.stringify({ t: 'authz', uid: String(uid), appId: String(appId || ''), exp }),
    ).toString('base64url')
    return `${payload}.${sign(payload)}`
  }
  /** @returns {false | {uid, appId}} */
  function verifyAuthzState(state) {
    const [payload, mac] = String(state || '').split('.')
    if (!payload || !mac) return false
    const a = Buffer.from(mac)
    const b = Buffer.from(sign(payload))
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false
    let body
    try {
      body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    } catch {
      return false
    }
    if (body?.t !== 'authz' || !body.uid) return false
    if (!Number.isFinite(body.exp) || body.exp <= Date.now()) return false
    return { uid: String(body.uid), appId: String(body.appId || '') }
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
    issueAutoLogin,
    verifyAutoLogin,
    issueAuthzState,
    verifyAuthzState,
    issueAdminCookie,
    verifyAdminCookie,
  }
}
