/**
 * H 平台 · 飞书 PersonalAgent 注册（device-flow 变体），移植自
 * feishu-qr-login-module/src/client.ts。控制面（aliyun-hk）直连
 * accounts.feishu.cn（2026-07-24 实测香港可达 302/<130ms），公网自助注册。
 *
 * 流程：init（确认支持 client_secret）→ begin（拿 device_code + qrUrl）→
 * poll（轮询到 approved 拿 appId/appSecret/openId）→ verify（tenant_token 验活）。
 */
const ACCOUNTS_BASE = {
  feishu: 'https://accounts.feishu.cn',
  lark: 'https://accounts.larksuite.com',
}
const OPEN_API_BASE = {
  feishu: 'https://open.feishu.cn',
  lark: 'https://open.larksuite.com',
}
const REGISTRATION_PATH = '/oauth/v1/app/registration'
const TENANT_TOKEN_PATH = '/open-apis/auth/v3/tenant_access_token/internal'
const TIMEOUT_MS = 20_000

async function postRegistration(brand, params) {
  const res = await fetch(`${ACCOUNTS_BASE[brand] || ACCOUNTS_BASE.feishu}${REGISTRATION_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  let payload = {}
  try {
    payload = await res.json()
  } catch (err) {
    throw new Error(`feishu registration non-JSON (HTTP ${res.status})`)
  }
  if (!res.ok && typeof payload.error !== 'string') {
    throw new Error(`feishu registration HTTP ${res.status}`)
  }
  return payload
}

/** 确认注册服务支持 client_secret archetype。 */
export async function registerInit(brand = 'feishu') {
  const data = await postRegistration(brand, { action: 'init' })
  const methods = Array.isArray(data.supported_auth_methods)
    ? data.supported_auth_methods
    : Array.isArray(data.auth_methods)
      ? data.auth_methods
      : []
  if (!methods.includes('client_secret')) {
    throw new Error('feishu registration 不支持 client_secret')
  }
  return methods
}

/** 开始注册，返回 { deviceCode, qrUrl, expiresInSec, intervalSec, brand }。 */
export async function registerBegin(brand = 'feishu') {
  await registerInit(brand)
  const data = await postRegistration(brand, {
    action: 'begin',
    archetype: 'PersonalAgent',
    auth_method: 'client_secret',
    request_user_info: 'open_id',
  })
  const deviceCode = typeof data.device_code === 'string' ? data.device_code : ''
  const qrUrl =
    typeof data.verification_uri_complete === 'string' ? data.verification_uri_complete : ''
  if (!deviceCode || !qrUrl) {
    throw new Error('feishu begin 缺 device_code / verification URL')
  }
  return {
    deviceCode,
    qrUrl,
    expiresInSec: typeof data.expires_in === 'number' ? data.expires_in : 600,
    intervalSec: Math.max(1, typeof data.interval === 'number' ? data.interval : 5),
    brand,
  }
}

/** 轮询一次。返回 {state:'pending'|'slow_down'|'expired'|'denied'|'approved', credential?}。 */
export async function registerPoll(deviceCode, brand = 'feishu') {
  if (!deviceCode?.trim()) throw new Error('deviceCode required')
  const data = await postRegistration(brand, { action: 'poll', device_code: deviceCode })
  if (typeof data.error === 'string') {
    if (data.error === 'authorization_pending') return { state: 'pending' }
    if (data.error === 'slow_down') return { state: 'slow_down' }
    if (data.error === 'expired' || data.error === 'expired_token') return { state: 'expired' }
    if (data.error === 'access_denied') return { state: 'denied' }
    throw new Error(`feishu poll ${data.error}`)
  }
  const appId = typeof data.client_id === 'string' ? data.client_id : ''
  const appSecret = typeof data.client_secret === 'string' ? data.client_secret : ''
  const userInfo = data.user_info && typeof data.user_info === 'object' ? data.user_info : {}
  if (!appId || !appSecret) {
    throw new Error('feishu approval 缺 App ID / Secret')
  }
  const resolvedBrand = userInfo.tenant_brand === 'lark' ? 'lark' : brand
  return {
    state: 'approved',
    credential: {
      appId,
      appSecret,
      brand: resolvedBrand,
      openId: typeof userInfo.open_id === 'string' ? userInfo.open_id : '',
    },
  }
}

/** 验证凭据能换 tenant_access_token（code===0）。 */
export async function registerVerify(appId, appSecret, brand = 'feishu') {
  try {
    const res = await fetch(`${OPEN_API_BASE[brand] || OPEN_API_BASE.feishu}${TENANT_TOKEN_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) return false
    const body = await res.json()
    return body.code === 0
  } catch {
    return false
  }
}

/**
 * 拿 Bot 自己的展示信息（app_name / avatar）——用户建 Bot 时起的名字，正好
 * 当控制台的用户显示名，免管理员手填。tenant_token 即可调，无额外权限申请。
 * 实测（2026-07-25，owner Bot）：code=0，app_name="陈川AI助手_CC"。
 * @returns {{ok:true, name, avatarUrl, openId} | {ok:false}}
 */
export async function fetchBotProfile(appId, appSecret, brand = 'feishu', { retries = 2, gapMs = 2500 } = {}) {
  for (let i = 0; ; i++) {
    const r = await fetchBotProfileOnce(appId, appSecret, brand)
    if (r.ok && r.name) return r
    if (i >= retries) return r
    // 刚注册出来的 Bot 可能还没就绪（名字取不到）——隔几秒再试
    await new Promise((s) => setTimeout(s, gapMs))
  }
}

async function fetchBotProfileOnce(appId, appSecret, brand = 'feishu') {
  const base = OPEN_API_BASE[brand] || OPEN_API_BASE.feishu
  try {
    const tr = await fetch(`${base}${TENANT_TOKEN_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!tr.ok) return { ok: false }
    const tb = await tr.json()
    if (tb.code !== 0 || !tb.tenant_access_token) return { ok: false }
    const ir = await fetch(`${base}/open-apis/bot/v3/info`, {
      headers: { Authorization: `Bearer ${tb.tenant_access_token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!ir.ok) return { ok: false }
    const ib = await ir.json()
    if (ib.code !== 0 || !ib.bot) return { ok: false }
    return {
      ok: true,
      name: String(ib.bot.app_name || '').slice(0, 64),
      avatarUrl: String(ib.bot.avatar_url || '').slice(0, 300),
      openId: String(ib.bot.open_id || ''),
    }
  } catch {
    return { ok: false }
  }
}
