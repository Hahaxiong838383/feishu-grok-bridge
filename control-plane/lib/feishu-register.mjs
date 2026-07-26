/**
 * H 平台 · 飞书 PersonalAgent 注册（device-flow 变体），移植自
 * feishu-qr-login-module/src/client.ts。控制面（aliyun-hk）直连
 * accounts.feishu.cn（2026-07-24 实测香港可达 302/<130ms），公网自助注册。
 *
 * 流程：init（确认支持 client_secret）→ begin（拿 device_code + qrUrl）→
 * poll（轮询到 approved 拿 appId/appSecret/openId）→ verify（tenant_token 验活）。
 *
 * ── 2026-07-25 · 与官方 SDK 对齐（H-P5）────────────────────────────────────
 * 扒了 @larksuiteoapi/node-sdk@1.71.1 的 `registerApp` 源码，确认我们这套手搓
 * 流程与它**逐字一致**（同端点、同 archetype=PersonalAgent 四参数）。差别只在
 * 官方多支持四个能力，而且**全部是拼在二维码 URL 上的 query 参数、不进 POST
 * body** —— 所以零依赖控制面直接补 query 即可，不必引 SDK：
 *
 *   createOnly=true   落地页隐藏「选择已有应用」，防止用户误选自己别的 App
 *                     导致其配置被本流程覆盖（我们此前没有这道防护）
 *   clientID=cli_xxx  改为「给已有 App 增量授权」模式：用户重扫一次即可加权限
 *                     /事件，不用逐个进开发者后台发版
 *   addons=<blob>     预填权限/事件/回调，编码固定为
 *                     JSON → gzip → base64 → URL-safe(+→- /→_) → 去掉 = 补位
 *   avatar/name/desc  预设 Bot 头像、名称、描述（name/desc 支持 {user} 占位符）
 *
 * from/tp/source 三个标识也一并带上：官方链接形如
 * `?user_code=…&from=sdk&source=node-sdk&tp=sdk`，落地页按它决定渲染哪套模板，
 * 缺了 addons/createOnly 有可能不被识别，故与官方保持一致。
 */
import crypto from 'node:crypto'
import zlib from 'node:zlib'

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

/**
 * H 平台要给用户 Bot 预置的事件订阅。
 *
 * ⚠️ 这里**只列我们比平台默认模板多要的**（addons 是增量叠加，不能删减基础项）。
 * `bot_p2p_chat_entered_v1` 用于「用户一打开与 Bot 的会话就推开场白」——它不在
 * 一键创建的默认清单里（默认只有 im.message.receive_v1 等 6 个），不显式声明就
 * 收不到。改这里等于改新用户的 App 配置，存量用户要靠 clientID 重扫模式补。
 */
export const H_ADDON_EVENTS = ['im.chat.access_event.bot_p2p_chat_entered_v1']

/**
 * 扫码时就一并申请的**权限**（此前 addons 只有 events，一个权限都不要）。
 *
 * 不要就得事后补：新 App 默认读不到通讯录，于是开通那刻拿不到用户姓名与部门，
 * 只能先用 Bot 名占位，再等执行面目录机器人回填（真机实测约 16 分钟），中间
 * 那段用户在后台看到的是错的。放进 addons 后，用户扫码确认那一下就把权限给了。
 *
 * ⚠️ 只放**已被飞书官方报文验证过**的 scope 串。`contact:user.base:readonly`
 * 是飞书自己在权限错误里给出的（见 feishu-identity.mjs 的 buildApplyUrl），
 * 姓名与部门字段都在这条里。没验证过的串不要往里加 —— 落地页若拒掉整个
 * addons blob，坏的是整条开通流程，代价远大于少要一个权限。
 *
 * ⚠️ 部门还需要「**通讯录数据范围**」（数据权限，不是 API scope，改的是应用能
 * 看见哪些部门），那个不在 addons 覆盖范围内，仍可能要去开发者后台放开。
 * 见 feishu-identity.mjs 文件头 2026-07-25 的真机探测结论。
 */
export const H_ADDON_SCOPES = ['contact:user.base:readonly']

export const H_ADDONS = {
  scopes: { tenant: H_ADDON_SCOPES, user: H_ADDON_SCOPES },
  events: { items: { tenant: H_ADDON_EVENTS } },
}

/**
 * addons 指纹。用户授权时把当时的指纹存进他的记录；与当前不一致 = **需要补授权**。
 *
 * 为什么用内容哈希而不是手工版本号：手工的一定会忘记升——那种失败是静默的
 * （新事件订阅不到就是"事件永远不来"，不报错、不告警），比多推一张卡片糟得多。
 * H_ADDONS 是字面量，键序稳定，JSON.stringify 可直接当指纹输入。
 *
 * `null` 表示这一次刻意没带 addons（存量 Bot 的手工流程），单独给个值以示区分。
 */
export function addonsRev(addons) {
  if (!addons) return 'none'
  return crypto.createHash('sha256').update(JSON.stringify(addons)).digest('hex').slice(0, 12)
}

/** 当前平台要求的 addons 指纹（用户记录里的 addonsRev 与它比对）。 */
export const H_ADDONS_REV = addonsRev(H_ADDONS)

/**
 * addons 编码（编码管线由平台固定，顺序不能换）：
 * JSON → gzip → base64 → URL-safe（`+`→`-`，`/`→`_`）→ 去掉 `=` 补位。
 * 结果只含 `A-Z a-z 0-9 - _`，不需要再转义。
 */
export function encodeAddons(addons) {
  return zlib
    .gzipSync(Buffer.from(JSON.stringify(addons), 'utf8'))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** 反解，仅供自测/排障用（校验我们编出去的东西确实能还原）。 */
export function decodeAddons(blob) {
  const b64 = String(blob).replace(/-/g, '+').replace(/_/g, '/')
  const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
  return JSON.parse(zlib.gunzipSync(Buffer.from(pad, 'base64')).toString('utf8'))
}

/**
 * 往 begin 返回的二维码 URL 上拼参数。**纯函数**，便于单测。
 * @param {string} baseUrl verification_uri_complete（已带 user_code）
 * @param {{addons?:object, appPreset?:{avatar?:string|string[],name?:string,desc?:string},
 *          createOnly?:boolean, appId?:string, source?:string}} opts
 */
export function buildQrUrl(baseUrl, opts = {}) {
  const u = new URL(baseUrl)
  u.searchParams.set('from', 'sdk')
  u.searchParams.set('source', opts.source ? `node-sdk/${opts.source}` : 'node-sdk')
  u.searchParams.set('tp', 'sdk')
  if (opts.addons) u.searchParams.set('addons', encodeAddons(opts.addons))
  const p = opts.appPreset || {}
  if (p.avatar !== undefined) {
    const list = Array.isArray(p.avatar) ? p.avatar : [p.avatar]
    if (list.length > 6) throw new Error('appPreset.avatar 最多 6 个')
    for (const a of list) {
      if (typeof a !== 'string' || !a) throw new Error('appPreset.avatar 必须是非空字符串')
      u.searchParams.append('avatar', a)
    }
  }
  if (p.name !== undefined) u.searchParams.set('name', p.name)
  if (p.desc !== undefined) u.searchParams.set('desc', p.desc)
  // createOnly 与 clientID 同时给时落地页以 createOnly 优先并忽略 clientID
  // —— 语义互斥（一个只准新建、一个是改已有），这里直接拦住，别指望落地页兜。
  if (opts.createOnly && opts.appId) {
    throw new Error('createOnly 与 appId 互斥：要么只建新的，要么改已有的')
  }
  if (opts.createOnly === true) u.searchParams.set('createOnly', 'true')
  if (opts.appId) u.searchParams.set('clientID', opts.appId)
  return u.toString()
}

/**
 * 开始注册，返回 { deviceCode, qrUrl, expiresInSec, intervalSec, brand }。
 *
 * @param {string} brand
 * @param {{createOnly?:boolean, appId?:string, addons?:object|null,
 *          appPreset?:object, source?:string}} [opts]
 *   appId 非空 = **增量授权模式**（给已有 App 加权限/事件，用户重扫确认 diff）。
 *   注意此模式下 poll 拿回的仍是该 App 的凭据，不会新建 App。
 */
export async function registerBegin(brand = 'feishu', opts = {}) {
  await registerInit(brand)
  const data = await postRegistration(brand, {
    action: 'begin',
    archetype: 'PersonalAgent',
    auth_method: 'client_secret',
    request_user_info: 'open_id',
  })
  const deviceCode = typeof data.device_code === 'string' ? data.device_code : ''
  const rawQrUrl =
    typeof data.verification_uri_complete === 'string' ? data.verification_uri_complete : ''
  if (!deviceCode || !rawQrUrl) {
    throw new Error('feishu begin 缺 device_code / verification URL')
  }
  // 默认：新建流程一律 createOnly（防误选已有 App 被覆盖）+ 预置我们要的事件。
  // 增量授权模式（带 appId）下 createOnly 必须关掉，两者互斥。
  const wantAppId = String(opts.appId || '')
  const sentAddons = opts.addons === null ? null : opts.addons || H_ADDONS
  const qrUrl = buildQrUrl(rawQrUrl, {
    addons: sentAddons,
    appPreset: opts.appPreset,
    createOnly: wantAppId ? false : opts.createOnly !== false,
    appId: wantAppId,
    source: opts.source || 'h-platform',
  })
  return {
    deviceCode,
    qrUrl,
    rawQrUrl,
    expiresInSec: typeof data.expires_in === 'number' ? data.expires_in : 600,
    intervalSec: Math.max(1, typeof data.interval === 'number' ? data.interval : 5),
    brand,
    mode: wantAppId ? 'update' : 'create',
    // 本次实际请求的 addons 指纹 —— 授权成功后写进用户记录，作为"他已经授过哪一版"的依据
    addonsRev: addonsRev(sentAddons),
  }
}

/**
 * 轮询一次。返回 {state:'pending'|'slow_down'|'expired'|'denied'|'approved', credential?}。
 *
 * @param {{allowMissingSecret?:boolean}} [opts]
 *   增量授权模式（clientID）下平台是否仍下发 client_secret **未经实测**（需要真人
 *   扫码才能走到这一步）。置 true 时缺 secret 不报错，credential.appSecret 为空，
 *   由调用方沿用已存的密文 —— 宁可保守，也别让一次未知格式把整条流打成 error。
 */
export async function registerPoll(deviceCode, brand = 'feishu', opts = {}) {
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
  if (!appId) throw new Error('feishu approval 缺 App ID')
  if (!appSecret && !opts.allowMissingSecret) {
    throw new Error('feishu approval 缺 App Secret')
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
