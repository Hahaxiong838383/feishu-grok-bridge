/**
 * H-P1.1/P1.2 · Multi-App registry — credentials + user model + ctx resolution.
 *
 * - loadAllCredentials(env): decrypt ALL accounts in the AES store
 *   (multi-account version of the legacy single loadCredential), newest savedAt first.
 * - loadUserRegistry(filePath): read /srv/h-platform/users.json.
 *   Absent → null (legacy pure-owner mode). Malformed → null + loud warn
 *   (owner service must survive a bad registry file; never crash-loop on it).
 * - resolveUserCtx(appId, registry): EXPLICIT OWNER ANCHORING —
 *     appId === registry.ownerAppId       → owner ctx (existing behavior)
 *     appId matches users[].appId (非空)   → user ctx
 *     neither                             → null（跳过不启动：新扫码的账号
 *                                           绝不隐式上线，必须先登记进 users.json）
 * - selectApps(creds, registry): apply the above across all credentials,
 *   owner first; no registry → savedAt-newest single account as owner (legacy).
 */
import { createHash, createDecipheriv } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { sanitizeEngine } from './sandbox.mjs'

export const DEFAULT_USERS_FILE = '/srv/h-platform/users.json'
export const DEFAULT_USERS_ROOT = '/srv/h-platform/users'

export function usersFilePath(env = process.env) {
  return env.H_USERS_FILE || DEFAULT_USERS_FILE
}

export function usersRootPath(env = process.env) {
  return env.H_USERS_ROOT || DEFAULT_USERS_ROOT
}

/** AES-256-GCM decrypt（与 feishu-qr-login-module 存储格式一致）。 */
export function decryptSecret(secretKey, value) {
  const key = createHash('sha256').update(secretKey, 'utf8').digest()
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(value.iv, 'base64'),
  )
  decipher.setAuthTag(Buffer.from(value.tag, 'base64'))
  return Buffer.concat([
    decipher.update(Buffer.from(value.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8')
}

/**
 * Load + decrypt every account in the store. Sorted savedAt DESC（新→旧），
 * 与旧 loadCredential 的排序一致：无 registry 时 [0] 即旧行为选中的账号。
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<Array<{appId:string, appSecret:string, brand:string, openId:string, savedAt:string}>>}
 */
export async function loadAllCredentials(env = process.env, onlyFor = null) {
  const secret = env.FEISHU_CREDENTIAL_SECRET
  const filePath = env.FEISHU_ACCOUNTS_FILE
  if (!secret || secret.length < 32) {
    throw new Error('FEISHU_CREDENTIAL_SECRET missing/too short')
  }
  if (!filePath) throw new Error('FEISHU_ACCOUNTS_FILE missing')
  const raw = JSON.parse(await fs.readFile(filePath, 'utf8'))
  const accounts = Object.values(raw.accounts || {}).filter(account => !onlyFor || (account.appId === onlyFor.appId && account.openId === onlyFor.openId))
  if (!accounts.length) throw new Error('no accounts in store — scan QR first')
  accounts.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)))
  return accounts.map((acc) => ({
    appId: acc.appId,
    appSecret: decryptSecret(secret, acc.appSecret),
    brand: acc.brand || 'feishu',
    openId: acc.openId || '',
    savedAt: acc.savedAt,
  }))
}

/**
 * Read users.json（P1 文件级用户模型）。
 * @param {string} [filePath]
 * @param {{ log?: (...a:any[])=>void }} [opts]
 * @returns {Promise<{ ownerAppId: string, users: Array<object> } | null>}
 *   null = 无注册表（legacy 纯 owner 模式）或注册表不可用（已 warn）。
 */
export async function loadUserRegistry(filePath, opts = {}) {
  const log = opts.log || (() => {})
  const p = filePath || usersFilePath()
  let text
  try {
    text = await fs.readFile(p, 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') return null
    throw err
  }
  let data
  try {
    data = JSON.parse(text)
  } catch (err) {
    log(
      'user registry INVALID JSON — falling back to owner-only',
      p,
      String(err.message || err).slice(0, 120),
    )
    return null
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    log('user registry INVALID shape — falling back to owner-only', p)
    return null
  }
  const ownerAppId =
    typeof data.ownerAppId === 'string' ? data.ownerAppId.trim() : ''
  if (!ownerAppId) {
    log(
      'user registry missing ownerAppId — falling back to owner-only',
      p,
    )
    return null
  }
  const rawUsers = Array.isArray(data.users) ? data.users : []
  const users = []
  for (const u of rawUsers) {
    if (!u || typeof u !== 'object') continue
    const uid = String(u.uid || '').trim()
    if (!uid) {
      log('user registry: entry without uid ignored')
      continue
    }
    users.push({
      uid,
      name: String(u.name || uid),
      feishuOpenId: String(u.feishuOpenId || '').trim(),
      // appId 为空字符串 = 未激活（还没扫码建 App），resolveUserCtx 会忽略
      appId: String(u.appId || '').trim(),
      // 规范化必须走 sanitizeEngine 单点（三元硬编码吞过 minimax，测试钉着）
      engine: sanitizeEngine(u.engine),
      // D1: org 归属（L1 组织层 skills/KB）。空 = 无 org，只挂 L2+L0。
      org: typeof u.org === 'string' && u.org.trim() ? u.org.trim() : null,
      orgLabel: String(u.orgLabel || '').trim(),
      botName: String(u.botName || '').trim(),
      role: String(u.role || 'member').trim() || 'member',
      executionSite: String(u.executionSite || 'dev198').trim() || 'dev198',
      // P0b：用户在平台自选的 grok 模型（空 = 平台默认；由控制面下发）
      grokModel: String(u.grokModel || '').trim(),
      // v1.50.2：自定义端点模式下用户选的模型（与 grokModel 是两个字段，
      // 端点模式下 grokModel 恒空）。endpointHost 只用于「什么模型」卡片显示
      // 真实通道——端点模式下再说「xAI 通道」就是在骗人。
      grokEndpointModel: String(u.grokEndpointModel || '').trim(),
      endpointMode: Boolean(u.endpointMode),
      endpointHost: String(u.endpointHost || '').trim(),
      endpointContextWindow: Number(u.endpointContextWindow) || 0,
      subscription:
        u.subscription && typeof u.subscription === 'object'
          ? u.subscription
          : null,
      createdAt: u.createdAt || null,
    })
  }
  return { ownerAppId, users }
}

/** owner ctx：川哥现有 Bot，一切派生值保持现状（由 bridge 传入现值）。 */
export function ownerCtx(ownerDefaults = {}) {
  return {
    kind: 'owner',
    uid: null,
    name: 'owner',
    cwd: ownerDefaults.cwd,
    allowExtra: [...(ownerDefaults.allowExtra || [])],
    roleEnabled: true,
    sessionMapPath: ownerDefaults.sessionMapPath,
    // null → 保持 env GROK_ALLOWED_ROOTS 驱动（现有行为，零变化）
    allowedRoots: null,
    engine: 'grok',
    executionSite: ownerDefaults.executionSite || 'dev198',
  }
}

/** user ctx：内测用户，session/cwd/白名单全部圈进 /srv/h-platform/users/<uid>/。 */
export function userCtx(user, opts = {}) {
  const usersRoot = opts.usersRoot || DEFAULT_USERS_ROOT
  const root = path.join(usersRoot, user.uid)
  return {
    kind: 'user',
    uid: user.uid,
    name: user.name || user.uid,
    cwd: path.join(root, 'workspace'),
    allowExtra: user.feishuOpenId ? [user.feishuOpenId] : [],
    roleEnabled: false,
    sessionMapPath: path.join(root, '.session-map.json'),
    allowedRoots: [root],
    engine: sanitizeEngine(user.engine),
    org: user.org || null,
    orgLabel: user.orgLabel || '',
    botName: user.botName || '',
    role: user.role || 'member',
    executionSite: user.executionSite || 'dev198',
    // P0b：ensureGrokModelPin 的 desired 输入（空 → 平台默认 grok-4.5）
    grokModel: user.grokModel || '',
    // v1.50.4：端点四字段。**这是本条链上第四个逐字段白名单**
    // （控制面 /internal/users → mergeControlUsers 两个分支 → loadUserRegistry
    // 归一化 → 这里）。前三个补齐了、漏掉这里，users.json 里字段明明在，
    // ctx 拿到的仍是空——「什么模型」卡片照旧显示「xAI 通道 / 平台默认」，
    // 全程零报错。加字段时四处必须一起改，测试用全链断言而不是单跳断言。
    grokEndpointModel: user.grokEndpointModel || '',
    endpointMode: Boolean(user.endpointMode),
    endpointHost: user.endpointHost || '',
    endpointContextWindow: Number(user.endpointContextWindow) || 0,
  }
}

/**
 * 显式 owner 锚定解析。
 * @param {string} appId
 * @param {{ ownerAppId: string, users: Array<object> } | null} registry
 * @param {{ ownerDefaults?: object, usersRoot?: string }} [opts]
 * @returns {object | null} ctx；null = 未登记，调用方必须跳过该账号不启动。
 */
export function resolveUserCtx(appId, registry, opts = {}) {
  if (!registry) return ownerCtx(opts.ownerDefaults)
  const id = String(appId || '').trim()
  if (id && id === registry.ownerAppId) return ownerCtx(opts.ownerDefaults)
  const user = (registry.users || []).find((u) => u.appId && u.appId === id)
  if (user) return userCtx(user, { usersRoot: opts.usersRoot })
  return null
}

/**
 * 把全部凭据映射为可启动 app 列表（owner 优先，user 按 uid 排序）。
 * - 无 registry：legacy 模式 → 只取 savedAt 最新单账号当 owner（= 旧行为）。
 * - 有 registry：未登记账号一律跳过（warn），防止新扫码账号意外上线。
 * @returns {{ apps: Array<{cred: object, ctx: object}>, skipped: Array<{appId:string, reason:string}> }}
 */
export function selectApps(creds, registry, opts = {}) {
  const log = opts.log || (() => {})
  const ownerDefaults = opts.ownerDefaults
  const usersRoot = opts.usersRoot
  const executionSite = String(opts.executionSite || '').trim()

  if (!registry) {
    const cred = creds[0]
    const skipped = creds.slice(1).map((c) => ({
      appId: c.appId,
      reason: 'no user registry — legacy single-account mode keeps newest only',
    }))
    for (const s of skipped) {
      log('app skipped (legacy single-account)', `appId=${s.appId}`)
    }
    return { apps: [{ cred, ctx: ownerCtx(ownerDefaults) }], skipped }
  }

  const apps = []
  const skipped = []
  for (const cred of creds) {
    const ctx = resolveUserCtx(cred.appId, registry, {
      ownerDefaults,
      usersRoot,
    })
    if (!ctx) {
      skipped.push({
        appId: cred.appId,
        reason: 'not ownerAppId and not in users[] — refusing to start',
      })
      log(
        'app skipped (unregistered)',
        `appId=${cred.appId}`,
        'not ownerAppId / not in users[] — will NOT start; register it in users.json first',
      )
      continue
    }
    if (executionSite && ctx.executionSite !== executionSite) {
      skipped.push({
        appId: cred.appId,
        reason: `assigned to ${ctx.executionSite}; current site is ${executionSite}`,
      })
      log(
        'app skipped (execution site)',
        `appId=${cred.appId}`,
        `assigned=${ctx.executionSite}`,
        `current=${executionSite}`,
      )
      continue
    }
    apps.push({ cred, ctx })
  }
  apps.sort((a, b) => {
    if (a.ctx.kind !== b.ctx.kind) return a.ctx.kind === 'owner' ? -1 : 1
    return String(a.ctx.uid || '').localeCompare(String(b.ctx.uid || ''))
  })
  if (!apps.length && !opts.allowEmpty) {
    throw new Error(
      'no runnable app: no credential matches ownerAppId or users[] in users.json',
    )
  }
  if (!apps.some((a) => a.ctx.kind === 'owner')) {
    log(
      'WARN owner app missing',
      `ownerAppId=${registry.ownerAppId} 不在凭据库中 — owner Bot 不会启动，请核对 users.json / accounts.json`,
    )
  }
  return { apps, skipped }
}

/** 白名单集合：extra 列表 + 凭据 openId（与旧 parseAllowList 语义一致）。 */
export function buildAllowSet(extraList, credentialOpenId) {
  const set = new Set(
    (extraList || []).map((s) => String(s).trim()).filter(Boolean),
  )
  if (credentialOpenId) set.add(credentialOpenId)
  return set
}

/**
 * 「易变字段」：用户在后台随手就会改的那几个（模型、端点绑定、上下文窗口）。
 *
 * 它们与 engine/org/botName 的区别在于**改动频率**和**消费方式**：
 * 消费它们的地方（「什么模型」卡片、ensureGrokModelPin）全都是**用时才读**
 * `ctx.xxx`，没有人在启动时把值抄走。所以这类字段变了**不需要重启 App**
 * ——原地改写 ctx 就立刻生效，还不用掉 WS 连接、重建记忆骨架。
 *
 * 2026-08-08 真实事故：川哥在后台把模型从 grok-4.5 换成 gpt-5.6-luna，
 * users.json 5 秒后就同步好了，但运行中的 App 没有任何机制去更新自己的 ctx
 * （热加载只认 engine/org/元数据）。于是 runner 每任务向控制面拉凭据、跑的是
 * 新模型（对的），而卡片和 config.toml 钉定读启动时的 ctx、报的是旧模型。
 * **执行是对的、自述是错的**——这种不一致比整个功能坏掉更难发现。
 */
export const VOLATILE_CTX_FIELDS = [
  'grokModel',
  'grokEndpointModel',
  'endpointMode',
  'endpointHost',
  'endpointContextWindow',
]

/** 两个 ctx 的易变字段有没有差异（用于决定要不要原地补丁）。 */
export function ctxVolatileChanged(a = {}, b = {}) {
  return VOLATILE_CTX_FIELDS.some((k) => (a?.[k] ?? '') !== (b?.[k] ?? ''))
}

/** 把 target 的易变字段原地写进 live ctx（不新建对象——持有引用的地方要立刻看到）。 */
export function patchVolatileCtx(liveCtx, targetCtx) {
  const changed = []
  for (const k of VOLATILE_CTX_FIELDS) {
    if ((liveCtx?.[k] ?? '') !== (targetCtx?.[k] ?? '')) {
      changed.push(`${k}:${liveCtx?.[k] ?? ''}→${targetCtx?.[k] ?? ''}`)
      liveCtx[k] = targetCtx[k]
    }
  }
  return changed
}

export function mergeControlUsers(localUsers = [], remoteUsers = []) {
  const remoteByUid = new Map(remoteUsers.map((user) => [user.uid, user]))
  const remoteAppIds = new Set(
    remoteUsers
      .filter((user) => user.active && user.appId)
      .map((user) => user.appId),
  )
  const merged = []
  const seen = new Set()
  for (const localUser of localUsers) {
    const remoteUser = remoteByUid.get(localUser.uid)
    if (remoteUser) {
      merged.push({
        uid: localUser.uid,
        name: remoteUser.name || localUser.name || localUser.uid,
        feishuOpenId: remoteUser.openId || localUser.feishuOpenId || '',
        appId: remoteUser.active ? remoteUser.appId : '',
        engine: remoteUser.engine,
        ...(remoteUser.engine === 'antigravity' ? { active: remoteUser.active === true } : {}),
        org: remoteUser.org || localUser.org || null,
        orgLabel: remoteUser.orgLabel || localUser.orgLabel || '',
        botName: remoteUser.botName || localUser.botName || '',
        role: remoteUser.role || localUser.role || 'member',
        executionSite: remoteUser.executionSite || localUser.executionSite || 'dev198',
        grokModel: remoteUser.grokModel || localUser.grokModel || '',
        ...(remoteUser.antigravityModelPreference ? { antigravityModelPreference: remoteUser.antigravityModelPreference } : {}),
        // v1.50.3：端点绑定四字段。**这里是逐字段白名单**——在控制面加了字段、
        // 在 userCtx 加了字段，但漏掉这一跳，字段就永远进不了 users.json，
        // 表现是「控制面查得到、执行面永远是空」，而且不报任何错。
        // 端点态以控制面为准（本地不该有自己的答案），所以不做 `|| localUser`。
        grokEndpointModel: remoteUser.grokEndpointModel || '',
        endpointMode: Boolean(remoteUser.endpointMode),
        endpointHost: remoteUser.endpointHost || '',
        endpointContextWindow: Number(remoteUser.endpointContextWindow) || 0,
      })
      seen.add(localUser.uid)
      continue
    }
    if (localUser.appId && remoteAppIds.has(localUser.appId)) continue
    merged.push(localUser)
    seen.add(localUser.uid)
  }
  for (const remoteUser of remoteUsers) {
    if (seen.has(remoteUser.uid)) continue
    merged.push({
      uid: remoteUser.uid,
      name: remoteUser.name || remoteUser.uid,
      feishuOpenId: remoteUser.openId || '',
      appId: remoteUser.active ? remoteUser.appId : '',
      engine: remoteUser.engine,
      ...(remoteUser.engine === 'antigravity' ? { active: remoteUser.active === true } : {}),
      org: remoteUser.org || null,
      orgLabel: remoteUser.orgLabel || '',
      botName: remoteUser.botName || '',
      role: remoteUser.role || 'member',
      executionSite: remoteUser.executionSite || 'dev198',
      grokModel: remoteUser.grokModel || '',
      ...(remoteUser.antigravityModelPreference ? { antigravityModelPreference: remoteUser.antigravityModelPreference } : {}),
      // v1.50.3：与上面那个分支必须**同字段**。两处漏一处，就会出现
      // 「老用户有、新用户没有」这种按注册时间分裂的诡异行为。
      grokEndpointModel: remoteUser.grokEndpointModel || '',
      endpointMode: Boolean(remoteUser.endpointMode),
      endpointHost: remoteUser.endpointHost || '',
      endpointContextWindow: Number(remoteUser.endpointContextWindow) || 0,
    })
  }
  return merged
}

export function filterUsersForExecutionSite(users = [], executionSite = '') {
  const site = String(executionSite || '').trim()
  if (!site) return [...users]
  return users.filter((user) => String(user?.executionSite || 'dev198') === site)
}
