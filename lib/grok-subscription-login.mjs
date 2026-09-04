/**
 * grok 订阅登录（OIDC session）灰度 —— v1.68.0，2026-09-04/05。
 *
 * ## 解决什么
 *
 * 平台给租户注入 `XAI_API_KEY`，grok 据此走 **API key 通道**（`api.x.ai/v1`）。
 * 而 SuperGrok 订阅额度与 xAI Console 的 API credits 是**两个独立计费池**——
 * 注入 key 跑出来的量记在 API credits 上，用户的订阅额度根本没被用上。
 *
 * 同一个 access token 改写进 `auth.json` 走 session 鉴权，请求就落在
 * **`cli-chat-proxy.grok.com/v1`**，吃订阅额度。**令牌来源一个字都不用改**，
 * 变的只是消费方式。
 *
 * ## 令牌从哪来（第一版写错过，记在这里）
 *
 * 来自控制面 `/internal/creds/<uid>`，它**本来就下发**了
 * `{mode, access, expires_at, email, user_id}` —— 构造 auth.json 需要的字段全有。
 * 每个租户是自己的订阅令牌，续期由控制面 token-manager 负责
 * （`xaiRefresh`，剩 <4h 自动刷；刷不动才 `markNeedRebind` 让用户重新授权）。
 * 注释原话：**the control plane is the ONLY refresher**（防 xAI rotation war）。
 *
 * ⚠️ 第一版我没查平台已有设施，改成从 **owner 本机** `~/.grok/auth.json` 读令牌
 * ——那不可推广（别的租户没有）、也绕开了自刷新，等于把一条现成的正路走成歪路。
 * 教训：**动手前先查平台有没有现成机制**，这已经是同一晚第三次踩它。
 *
 * ## 实测依据（判据是「真发一次推理请求」，不是自述）
 *
 * ⚠️ 最初用 `grok models` 的自述行（`You are logged in with grok.com.`）当判据，
 * **把 key 改坏它照样说已登录**——那行只反映本地 auth.json 解析、不打服务器，
 * 模型列表也是读本地缓存。判据换成真实 `grok -p` 后负锚才正确翻红（401）。
 * **结论必须建立在会失败的判据上。**
 *
 * 在该判据下（grok 1.0.13）测得：
 * - `refresh_token` **可为空** → 平台不持有 refresh 也能鉴权，且天然不会和
 *   用户本机 CLI 抢刷同一个令牌
 * - `create_time` **必需**（7 个 profile 字段逐个加回只有它转绿），可自造
 * - 其余 profile 字段（first_name/last_name/team_id/principal_id/
 *   profile_image_asset_id/coding_data_retention_opt_out）全不需要
 * - 订阅通道模型池只有 `grok-4.5` / `grok-4.6` 两项（端点池有 27~29 项），
 *   但**画图仍可用**（grok 内建能力，不靠模型池里的 imagine 模型）
 *
 * ## ⚠️ 必须与「不注入 XAI_API_KEY」成套
 *
 * grok 每请求鉴权序是 **per-model api_key/env_key > session(auth.json)**。
 * 真机实测：同一份有效 auth.json，注入一个**无效** `XAI_API_KEY` 立刻 401
 * （`auth_kind=bearer`）——session 被架空。所以调用方启用时必须同时清空
 * `xaiApiKey`/`xaiBaseUrl`，并剜掉 config.toml 的 per-model 覆盖块。
 *
 * ## 灰度与急停
 *
 * `H_GROK_SUBSCRIPTION_LOGIN_UIDS`：逗号分隔 uid，或 `all`；空/未设 = 全关。
 * 急停 = 摘掉 uid 重启。**任何一步不成立都回退到原有 API key 路径**，
 * 绝不让「订阅登录不可用」升级成「这个 bot 跑不了」。
 */

import fs from 'node:fs/promises'
import path from 'node:path'

import { writeGrokAuth } from './control-client.mjs'

/** 令牌到期前多久就视为不可用（留出任务执行时间，避免跑到一半过期）。 */
export const TOKEN_SKEW_MS = 5 * 60_000

/** 解析灰度名单。`all` = 全量；空/未设 = 全关。 */
export function parseSubscriptionLoginUids(raw) {
  const s = String(raw || '').trim()
  if (!s) return { mode: 'off', uids: new Set() }
  if (s === 'all') return { mode: 'all', uids: new Set() }
  const uids = new Set(
    s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  )
  return { mode: uids.size ? 'list' : 'off', uids }
}

/** uid 是否命中灰度。 */
export function isSubscriptionLoginUid(uid, gate) {
  if (!gate || gate.mode === 'off') return false
  if (gate.mode === 'all') return Boolean(uid)
  return gate.uids.has(String(uid || ''))
}

/**
 * 令牌是否还能用。
 * ⚠️ 解析不出 expires_at 时返回 **false**（保守）——「不知道有没有过期」和
 * 「没过期」是两回事，赌错的代价是任务整条挂掉。
 */
export function isTokenUsable(creds, { now = Date.now(), skewMs = TOKEN_SKEW_MS } = {}) {
  if (!creds?.xaiApiKey) return false
  const t = Date.parse(String(creds.xaiExpiresAt || ''))
  if (!Number.isFinite(t)) return false
  return t - skewMs > now
}

/**
 * 这份凭据是不是「订阅（device）」型。
 * 端点模式（用户自填网关 + API key）不能走 session —— 那个 key 不是 OIDC 令牌。
 */
export function isDeviceModeCreds(creds) {
  return String(creds?.xaiMode || '') === 'device'
}

/** 撤销：删掉租户 auth.json（灰度摘除 / 令牌不可用时回到 API key 路径）。 */
export async function clearTenantAuth(grokHomeHost) {
  try {
    await fs.unlink(path.join(grokHomeHost, 'auth.json'))
    return true
  } catch {
    return false
  }
}

/**
 * 编排：为命中灰度的租户装配订阅登录。
 *
 * **全程 fail-safe**：任何一步不成立都返回 `{applied:false, reason}`，调用方
 * 据此保持原有的 API key 注入路径不变。
 *
 * @param {object} spec sandbox spec（要 uid / grokHomeHost）
 * @param {object} deps
 * @param {object} deps.creds syncCredentials 的返回（xaiApiKey/xaiMode/xaiExpiresAt/xaiEmail/xaiUserId）
 * @param {object} [deps.gate] parseSubscriptionLoginUids 的产物
 * @param {Function} [deps.log]
 * @param {number} [deps.now]
 * @returns {Promise<{applied:boolean, reason?:string, expiresAt?:string}>}
 */
export async function applySubscriptionLogin(spec, deps = {}) {
  const log = deps.log || (() => {})
  const uid = spec?.uid || ''
  const home = spec?.grokHomeHost
  const creds = deps.creds || null
  if (!home) return { applied: false, reason: 'no-grok-home' }
  if (!isSubscriptionLoginUid(uid, deps.gate)) return { applied: false, reason: 'not-in-gate' }
  if (!isDeviceModeCreds(creds)) {
    // 端点模式的 key 不是 OIDC 令牌，写进 auth.json 只会 401。
    log('grok sub-login skip', `uid=${uid}`, `mode=${creds?.xaiMode || '?'} 非 device —— 保持 API key 路径`)
    return { applied: false, reason: 'not-device-mode' }
  }
  if (!isTokenUsable(creds, { now: deps.now || Date.now() })) {
    // 令牌过期/无法判断：**必须清掉租户那份**，否则会拿着过期 session 一路 401。
    await clearTenantAuth(home)
    log('grok sub-login skip', `uid=${uid}`, `令牌不可用(expires_at=${creds?.xaiExpiresAt || '?'}) —— 回退 API key`)
    return { applied: false, reason: 'token-unusable' }
  }
  try {
    // 复用 control-client 的 writeGrokAuth（v1.68.0 补上 create_time 后启用），
    // 不另造一份写入器——两个写入方迟早写出两种格式。
    await writeGrokAuth(home, {
      access: creds.xaiApiKey,
      user_id: creds.xaiUserId,
      email: creds.xaiEmail,
      expires_at: creds.xaiExpiresAt,
    })
  } catch (err) {
    log('grok sub-login write fail', `uid=${uid}`, String(err?.message || err).slice(0, 120))
    return { applied: false, reason: 'write-failed' }
  }
  return { applied: true, expiresAt: creds.xaiExpiresAt }
}
