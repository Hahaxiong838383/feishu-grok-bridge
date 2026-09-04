/**
 * grok 订阅登录（OIDC session）灰度 —— v1.68.0，2026-09-04。
 *
 * ## 解决什么
 *
 * 平台此前给租户注入 `XAI_API_KEY`，grok 据此走 **API key 通道**
 * （`api.x.ai/v1`）。而 SuperGrok 订阅额度与 xAI Console 的 API credits 是
 * **两个独立计费池**：注入 key 跑出来的量记在 API credits 上，订阅额度根本没被用上。
 *
 * 订阅登录改走 grok 自己的 OIDC session（`~/.grok/auth.json`），请求落在
 * **`cli-chat-proxy.grok.com/v1`**——2026-09-04 真机实测确认（见下方"实测依据"）。
 *
 * ## 实测依据（都用「真发一次推理请求」做判据，不看自述）
 *
 * ⚠️ 先记一条教训：最初我用 `grok models` 的自述行
 * （`You are logged in with grok.com.`）当判据，**把 key 改坏它照样说已登录**——
 * 那行只反映本地 auth.json 解析、根本不打服务器，模型列表也是读本地缓存。
 * 判据换成真实 `grok -p` 请求后负锚才正确翻红（401）。**结论必须建立在会失败的判据上。**
 *
 * 在此判据下测得：
 * - 完整 16 字段 auth.json（无 `XAI_API_KEY`）→ 真实回复，通道 `cli-chat-proxy`
 * - **`refresh_token` 可以为空** → 仍然可用。这推翻了 control-client.mjs 里
 *   「grok 校验 refresh_token 非空」的旧论断，也顺带避开了 rotation war：
 *   平台不持有 refresh，就不会和用户本机的 grok CLI 抢着刷新同一个 token。
 * - **`create_time` 必需**：7 个 profile 字段逐个加回，只有它让鉴权转绿；
 *   缺它则报 `Not signed in`。而它**可以用当下时间自造**（实测通过）。
 * - `email` + `user_id` 至少其一必需（未细分到底哪个，两个平台都拿得到）。
 * - 其余 profile 字段（first_name/last_name/team_id/principal_id/
 *   profile_image_asset_id/coding_data_retention_opt_out）全部不需要。
 *
 * ## ⚠️ 必须与「不注入 XAI_API_KEY」成套使用
 *
 * grok 的每请求鉴权序是 **per-model api_key/env_key > session(auth.json)**。
 * 真机实测：同一份有效 auth.json，注入一个**无效**的 `XAI_API_KEY` 后
 * 立刻 401（`auth_kind=bearer`）——session 被架空。所以调用方在启用订阅登录时
 * 必须把 `xaiApiKey` / `xaiBaseUrl` 一起清空，让 config.toml 里的 per-model
 * 覆盖块也被剜掉（那个剜除逻辑在 grok-runner 的订阅模式分支里）。
 *
 * ## 灰度与急停
 *
 * `H_GROK_SUBSCRIPTION_LOGIN_UIDS`：逗号分隔 uid，或 `all`。空 = 全关。
 * 出问题把 uid 摘掉即可——**本模块任何一步失败都回退到原有的 API key 路径**
 * （fail-safe），绝不让"订阅登录不可用"升级成"这个 bot 跑不了"。
 */

import fs from 'node:fs/promises'
import path from 'node:path'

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
export function isTokenUsable(record, { now = Date.now(), skewMs = TOKEN_SKEW_MS } = {}) {
  if (!record?.key) return false
  const t = Date.parse(String(record.expires_at || ''))
  if (!Number.isFinite(t)) return false
  return t - skewMs > now
}

/**
 * 从 owner 那份 auth.json 派生出租户可用的最小记录。
 *
 * @param {object} entry owner auth.json 里那一条（issuer::client_id 的值）
 * @param {{now?: Date}} [opts]
 * @returns {object|null}
 */
export function buildTenantAuthRecord(entry, { now = new Date() } = {}) {
  if (!entry?.key) return null
  return {
    key: entry.key,
    auth_mode: 'oidc',
    user_id: entry.user_id || '',
    email: entry.email || '',
    // 平台不持有 refresh —— 实测置空可用，且避免与用户本机 CLI 抢着刷新。
    refresh_token: '',
    expires_at: entry.expires_at,
    oidc_issuer: entry.oidc_issuer,
    oidc_client_id: entry.oidc_client_id,
    principal_type: entry.principal_type || 'User',
    // 必需字段。可自造：实测用当下时间戳同样通过鉴权。
    create_time: entry.create_time || now.toISOString(),
  }
}

/**
 * 读 owner 本机 auth.json（唯一的订阅令牌来源）。
 * 该文件由用户自己 `grok login` 产生、并由 grok CLI 用 refresh_token 自动续期，
 * 所以这里**只读不写**——写进去就是第二个写入方，会和 CLI 打架。
 *
 * @returns {{issuerKey: string, entry: object}|null} 读不到/格式不对一律 null
 */
export async function readOwnerAuth(ownerGrokHome) {
  try {
    const raw = await fs.readFile(path.join(ownerGrokHome, 'auth.json'), 'utf8')
    const doc = JSON.parse(raw)
    const issuerKey = Object.keys(doc || {})[0]
    if (!issuerKey) return null
    const entry = doc[issuerKey]
    if (!entry?.key) return null
    return { issuerKey, entry }
  } catch {
    return null
  }
}

/**
 * 把订阅令牌落到租户沙箱的 grok home。
 * 原子写（tmp + rename），0600。
 */
export async function writeTenantAuth(grokHomeHost, issuerKey, record) {
  await fs.mkdir(grokHomeHost, { recursive: true })
  const file = path.join(grokHomeHost, 'auth.json')
  const tmp = `${file}.tmp.${process.pid}`
  await fs.writeFile(tmp, `${JSON.stringify({ [issuerKey]: record }, null, 2)}\n`, { mode: 0o600 })
  await fs.rename(tmp, file)
  return file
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
 * @param {string} deps.ownerGrokHome owner 的 grok home（令牌来源）
 * @param {object} [deps.gate] parseSubscriptionLoginUids 的产物
 * @param {Function} [deps.log]
 * @param {number} [deps.now]
 * @returns {Promise<{applied:boolean, reason?:string, expiresAt?:string}>}
 */
export async function applySubscriptionLogin(spec, deps = {}) {
  const log = deps.log || (() => {})
  const uid = spec?.uid || ''
  const home = spec?.grokHomeHost
  if (!home) return { applied: false, reason: 'no-grok-home' }
  if (!isSubscriptionLoginUid(uid, deps.gate)) return { applied: false, reason: 'not-in-gate' }

  const owner = await readOwnerAuth(deps.ownerGrokHome)
  if (!owner) {
    log('grok sub-login skip', `uid=${uid}`, '读不到 owner auth.json —— 保持 API key 路径')
    return { applied: false, reason: 'no-owner-auth' }
  }
  const record = buildTenantAuthRecord(owner.entry, { now: new Date(deps.now || Date.now()) })
  if (!isTokenUsable(record, { now: deps.now || Date.now() })) {
    // 令牌过期/无法判断：**必须清掉租户那份**，否则会拿着过期 session 一路 401。
    await clearTenantAuth(home)
    log('grok sub-login skip', `uid=${uid}`, `令牌不可用(expires_at=${record?.expires_at || '?'}) —— 回退 API key`)
    return { applied: false, reason: 'token-unusable' }
  }
  try {
    await writeTenantAuth(home, owner.issuerKey, record)
  } catch (err) {
    log('grok sub-login write fail', `uid=${uid}`, String(err?.message || err).slice(0, 120))
    return { applied: false, reason: 'write-failed' }
  }
  return { applied: true, expiresAt: record.expires_at }
}
