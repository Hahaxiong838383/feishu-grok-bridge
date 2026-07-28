/**
 * h-control · BYOS OAuth device flows (xAI SuperGrok + Kimi Code).
 *
 * All endpoints/client ids verified 2026-07-24 (no-guessing):
 *  - xAI: OIDC discovery at auth.x.ai lists device_authorization_endpoint
 *    /oauth2/device/code + token /oauth2/token + device_code grant. client_id
 *    and scope are the grok-build CLI's own (shared, per omp + refresh SOP).
 *  - Kimi: auth.kimi.com /api/oauth/device_authorization + /api/oauth/token,
 *    client_id from kimi-code source (packages/oauth/src/constants.ts), device
 *    flow requires KimiCLI-style X-Msh-* headers (packages/.../kimi.ts in omp).
 *
 * Refresh-token custody: everything here stays inside the control plane.
 * Callers must never ship refresh tokens off-box (see server /internal/creds).
 */
import crypto from 'node:crypto'
import os from 'node:os'

export const XAI = {
  issuer: 'https://auth.x.ai',
  deviceUrl: 'https://auth.x.ai/oauth2/device/code',
  tokenUrl: 'https://auth.x.ai/oauth2/token',
  clientId: 'b1a00492-073a-47ea-816f-4c329264a828',
  scope: 'openid profile email offline_access grok-cli:access api:access',
}

export const KIMI = {
  host: 'https://auth.kimi.com',
  clientId: '17e5f671-d194-4dfb-9706-5516cb48c098',
  cliVersion: '0.29.1',
}

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const TIMEOUT_MS = 30_000

async function postForm(url, params, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      ...headers,
    },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  let body = null
  try {
    body = await res.json()
  } catch {
    /* non-JSON error body */
  }
  return { status: res.status, ok: res.ok, body }
}

/** Decode a JWT payload without verification (identity display only). */
export function jwtPayload(token) {
  try {
    const part = String(token).split('.')[1]
    const pad = part + '='.repeat((4 - (part.length % 4)) % 4)
    return JSON.parse(Buffer.from(pad, 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

// ─── xAI ─────────────────────────────────────────────────────

export async function xaiDeviceStart() {
  const { status, ok, body } = await postForm(XAI.deviceUrl, {
    client_id: XAI.clientId,
    scope: XAI.scope,
  })
  if (!ok || !body?.device_code || !body?.user_code) {
    throw new Error(`xai device start HTTP ${status}: ${JSON.stringify(body).slice(0, 200)}`)
  }
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUri: body.verification_uri || body.verification_url || '',
    verificationUriComplete:
      body.verification_uri_complete || body.verification_uri || '',
    expiresInSec: Number(body.expires_in || 600),
    intervalSec: Math.max(1, Number(body.interval || 5)),
  }
}

/** One poll tick. Returns {state:'pending'|'slow_down'|'done', tokens?} or throws terminal. */
export async function xaiDevicePoll(deviceCode) {
  const { status, ok, body } = await postForm(XAI.tokenUrl, {
    grant_type: DEVICE_GRANT,
    device_code: deviceCode,
    client_id: XAI.clientId,
  })
  if (ok && body?.access_token) {
    return { state: 'done', tokens: normalizeXaiTokens(body) }
  }
  const err = body?.error || `http_${status}`
  if (err === 'authorization_pending') return { state: 'pending' }
  if (err === 'slow_down') return { state: 'slow_down' }
  if (err === 'expired_token') throw new Error('expired')
  if (err === 'access_denied') throw new Error('denied')
  throw new Error(`xai poll ${err}: ${String(body?.error_description || '').slice(0, 160)}`)
}

export async function xaiRefresh(refreshToken) {
  const { status, ok, body } = await postForm(XAI.tokenUrl, {
    grant_type: 'refresh_token',
    client_id: XAI.clientId,
    refresh_token: refreshToken,
  })
  if (ok && body?.access_token) return normalizeXaiTokens(body, refreshToken)
  const detail = JSON.stringify(body || {}).slice(0, 200)
  const revoked =
    status === 400 && /invalid_grant|revoked/i.test(detail)
  const err = new Error(`xai refresh HTTP ${status}: ${detail}`)
  err.revoked = revoked
  throw err
}

function normalizeXaiTokens(body, fallbackRefresh = '') {
  const expiresIn = Number(body.expires_in || 0)
  const skewMs = 60_000
  const expMs = Date.now() + expiresIn * 1000 - skewMs
  const idClaims = jwtPayload(body.id_token) || jwtPayload(body.access_token) || {}
  return {
    access: body.access_token,
    refresh: body.refresh_token || fallbackRefresh,
    expires_at: new Date(expMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    email: idClaims.email || '',
    user_id: idClaims.sub || '',
    obtained_at: new Date().toISOString(),
  }
}

// ─── Kimi ────────────────────────────────────────────────────

export function kimiHeaders(deviceId) {
  return {
    'User-Agent': `KimiCLI/${KIMI.cliVersion}`,
    'X-Msh-Platform': 'kimi_cli',
    'X-Msh-Version': KIMI.cliVersion,
    'X-Msh-Device-Name': os.hostname(),
    'X-Msh-Device-Model': `Linux ${os.release()} ${os.arch()}`,
    'X-Msh-Os-Version': os.version(),
    'X-Msh-Device-Id': deviceId,
  }
}

export function newKimiDeviceId() {
  return crypto.randomUUID().replace(/-/g, '')
}

export async function kimiDeviceStart(deviceId) {
  const { status, ok, body } = await postForm(
    `${KIMI.host}/api/oauth/device_authorization`,
    { client_id: KIMI.clientId },
    kimiHeaders(deviceId),
  )
  if (!ok || !body?.device_code || !body?.user_code) {
    throw new Error(`kimi device start HTTP ${status}: ${JSON.stringify(body).slice(0, 200)}`)
  }
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUri: body.verification_uri || '',
    verificationUriComplete:
      body.verification_uri_complete || body.verification_uri || '',
    expiresInSec: Number(body.expires_in || 900),
    intervalSec: Math.max(1, Number(body.interval || 5)),
  }
}

export async function kimiDevicePoll(deviceCode, deviceId) {
  const { status, ok, body } = await postForm(
    `${KIMI.host}/api/oauth/token`,
    {
      client_id: KIMI.clientId,
      device_code: deviceCode,
      grant_type: DEVICE_GRANT,
    },
    kimiHeaders(deviceId),
  )
  if (ok && body?.access_token) {
    return { state: 'done', tokens: normalizeKimiTokens(body, '', deviceId) }
  }
  const err = body?.error || `http_${status}`
  if (err === 'authorization_pending') return { state: 'pending' }
  if (err === 'slow_down') return { state: 'slow_down' }
  if (err === 'expired_token') throw new Error('expired')
  if (err === 'access_denied') throw new Error('denied')
  throw new Error(`kimi poll ${err}: ${String(body?.error_description || '').slice(0, 160)}`)
}

export async function kimiRefresh(refreshToken, deviceId) {
  const { status, ok, body } = await postForm(
    `${KIMI.host}/api/oauth/token`,
    {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: KIMI.clientId,
    },
    kimiHeaders(deviceId),
  )
  if (ok && body?.access_token) {
    return normalizeKimiTokens(body, refreshToken, deviceId)
  }
  const detail = JSON.stringify(body || {}).slice(0, 200)
  const err = new Error(`kimi refresh HTTP ${status}: ${detail}`)
  err.revoked = isKimiRefreshRevoked(status, body)
  throw err
}

export function isKimiRefreshRevoked(status, body) {
  const code = typeof body?.error === 'string' ? body.error : ''
  return status === 401 || status === 403 || code === 'invalid_grant'
}

function normalizeKimiTokens(body, fallbackRefresh, deviceId) {
  const expiresIn = Number(body.expires_in || 0)
  const skewSec = 300 // kimi-code uses a 5-min client skew
  return {
    access_token: body.access_token,
    refresh_token: body.refresh_token || fallbackRefresh,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn - skewSec,
    expires_in: expiresIn,
    device_id: deviceId,
    obtained_at: new Date().toISOString(),
  }
}
