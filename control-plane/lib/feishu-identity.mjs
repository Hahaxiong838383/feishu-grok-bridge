/**
 * H 平台 · 飞书身份读取（姓名 / 部门）与权限错误解析。
 *
 * ── 2026-07-25 真机探测结论（决定了本文件的形状，别凭印象改）──────────
 *
 * PersonalAgent（用户扫码自建的 Bot）的权限清单里：
 *   contact:contact.base:readonly   token=user,tenant  ← Bot 自己的 token 只有这条
 *   contact:user.base:readonly      token=**user**     ← 姓名/部门在这条里
 *   contact:user.basic_profile:readonly  token=**user**
 *
 * 所以用 tenant_access_token 调 contact/v3/users/{open_id}：
 *   HTTP 200 code=0，但 data.user 里**只有 open_id + union_id**——姓名、
 *   department_ids 这些字段被飞书直接省略（无权限字段不报错、只是不给）。
 * 部门相关接口（find_by_department / departments/children）则明确回
 *   40004 "no dept authority error" = 应用的**通讯录数据范围**没开。
 *
 * 结论：读部门有且只有两条路，本文件都实现，按可用性降级：
 *   路 A（tenant）：等用户授予 contact:user.base:readonly 的 tenant 档 +
 *                   通讯录范围放开 → Bot 自己就能读。零用户交互，最优。
 *   路 B（user）  ：OAuth 授权码流拿 user_access_token 再读。需要该 App 配了
 *                   回调地址白名单（redirect_urls），否则飞书在授权页就拒
 *                   （实测空白名单时报「redirect_uri 请求不合法」）。
 * 两条都不通 → 返回 needAuth + 官方授权链接，交给上层发权限卡片。
 */
import crypto from 'node:crypto'

const ACCOUNTS_BASE = {
  feishu: 'https://accounts.feishu.cn',
  lark: 'https://accounts.larksuite.com',
}
const OPEN_API_BASE = {
  feishu: 'https://open.feishu.cn',
  lark: 'https://open.larksuite.com',
}
const TIMEOUT_MS = 15_000

/** 授权链接只认飞书自家域名——防伪造错误报文把用户导去钓鱼站。 */
const TRUSTED_AUTH_HOSTS = new Set(['open.feishu.cn', 'open.larksuite.com'])

function apiBase(brand) {
  return OPEN_API_BASE[brand] || OPEN_API_BASE.feishu
}

/**
 * 从飞书错误报文里提取官方授权链接。
 *
 * 权限不足时飞书**自己**在 msg 里给出带具体 scope 参数的申请链接，例如：
 *   {"code":99991672,"msg":"Access denied. One of the following scopes is
 *    required: [application:application, ...].应用尚未开通所需的应用身份权限：
 *    [...]，点击链接申请并开通任一权限即可：
 *    https://open.feishu.cn/app/cli_xxx/auth?q=application:application&op_from=
 *    openapi&token_type=tenant"}
 * 这是权威来源——不要自己拼这个 URL 的格式（真假 appId 打过去都返回同一个
 * SPA 壳，客户端才路由，服务端验不出来，硬编码等于猜）。
 *
 * @returns {{kind:'scope'|'dept_scope'|'none', code:number, applyUrl:string,
 *            scopes:string[], message:string}}
 */
export function classifyFeishuError(payload) {
  const code = Number(payload?.code)
  const msg = String(payload?.msg || payload?.message || '')
  const out = { kind: 'none', code: Number.isFinite(code) ? code : 0, applyUrl: '', scopes: [], message: msg }
  if (!code || code === 0) return out

  // 通讯录数据范围未开（40004）——飞书不给申请链接，只能引导去后台配范围
  if (code === 40004) {
    out.kind = 'dept_scope'
    return out
  }

  const m = msg.match(/https:\/\/[^\s"'）)]+\/app\/[^\s"'）)]+/)
  if (m) {
    try {
      const u = new URL(m[0])
      if (TRUSTED_AUTH_HOSTS.has(u.hostname)) {
        out.applyUrl = u.toString()
        const q = u.searchParams.get('q') || ''
        out.scopes = q.split(',').map((s) => s.trim()).filter(Boolean)
        out.kind = 'scope'
        return out
      }
    } catch {
      /* 解析不出来就当没有链接，走下面的兜底 */
    }
  }
  // 99991672 = scope 不足；即便没抓到链接也归为 scope 类，让上层给文字指引
  if (code === 99991672) {
    out.kind = 'scope'
    const b = msg.match(/\[([^\]]+)\]/)
    if (b) out.scopes = b[1].split(',').map((s) => s.trim()).filter(Boolean)
  }
  return out
}

/** 自己拼一个权限申请链接（仅在飞书没给时兜底；格式取自飞书真实报文）。 */
export function buildApplyUrl(appId, scopes, brand = 'feishu') {
  const list = (Array.isArray(scopes) ? scopes : [scopes]).filter(Boolean)
  if (!appId || !list.length) return ''
  const base = apiBase(brand)
  return `${base}/app/${encodeURIComponent(appId)}/auth?q=${encodeURIComponent(list.join(','))}&op_from=openapi&token_type=tenant`
}

async function tenantToken(appId, appSecret, brand) {
  const r = await fetch(`${apiBase(brand)}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!r.ok) return ''
  const b = await r.json()
  return b.code === 0 ? String(b.tenant_access_token || '') : ''
}

async function getJson(url, token) {
  const r = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  try {
    return await r.json()
  } catch {
    return { code: -1, msg: `non-JSON HTTP ${r.status}` }
  }
}

/** 部门 id → 部门名。拿不到返回 ''（不抛，部门只是锦上添花）。 */
async function resolveDeptName(base, token, deptId) {
  if (!deptId || deptId === '0') return ''
  const b = await getJson(
    `${base}/open-apis/contact/v3/departments/${encodeURIComponent(deptId)}?department_id_type=open_department_id`,
    token,
  )
  if (b.code !== 0) return ''
  return String(b.data?.department?.name || '').slice(0, 64)
}

/**
 * 用 Bot 自己的 tenant token 尝试读扫码人的姓名 + 部门（路 A）。
 *
 * @returns {{ok:boolean, name:string, deptName:string, deptId:string,
 *            needAuth:boolean, applyUrl:string, reason:string}}
 *   reason: 'ok' | 'no_field'(接口通但字段被省略=缺 tenant 档权限)
 *         | 'no_dept'(有权限但用户没部门) | 'scope'(明确权限错误) | 'error'
 */
export async function readIdentityViaTenant({ appId, appSecret, brand = 'feishu', openId }) {
  const empty = { ok: false, name: '', deptName: '', deptId: '', needAuth: false, applyUrl: '', reason: 'error' }
  if (!appId || !appSecret || !openId) return empty
  const base = apiBase(brand)
  try {
    const token = await tenantToken(appId, appSecret, brand)
    if (!token) return { ...empty, reason: 'error' }
    const b = await getJson(
      `${base}/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id&department_id_type=open_department_id`,
      token,
    )
    if (b.code !== 0) {
      const cls = classifyFeishuError(b)
      return {
        ...empty,
        needAuth: cls.kind !== 'none',
        applyUrl: cls.applyUrl || buildApplyUrl(appId, ['contact:user.base:readonly'], brand),
        reason: cls.kind === 'none' ? 'error' : cls.kind,
      }
    }
    const user = b.data?.user || {}
    const name = String(user.name || '').slice(0, 64)
    const deptIds = Array.isArray(user.department_ids) ? user.department_ids : []
    // 接口通但姓名和部门都没有 = 字段级无权限（实测 PersonalAgent 的现状）
    if (!name && !deptIds.length) {
      return {
        ...empty,
        needAuth: true,
        applyUrl: buildApplyUrl(appId, ['contact:user.base:readonly'], brand),
        reason: 'no_field',
      }
    }
    const deptId = deptIds.find((d) => d && d !== '0') || ''
    const deptName = deptId ? await resolveDeptName(base, token, deptId) : ''
    return {
      ok: true,
      name,
      deptName,
      deptId,
      needAuth: false,
      applyUrl: '',
      reason: deptName ? 'ok' : 'no_dept',
    }
  } catch (err) {
    return { ...empty, reason: 'error', message: String(err?.message || err).slice(0, 120) }
  }
}

/**
 * 路 C（**主力**）：union_id 接力 —— 用户自己的 Bot 只负责把 open_id 换成
 * union_id，真正读资料交给权限更全的目录 Bot（执行面的 owner Bot）。
 *
 * 为什么必须接力（2026-07-25 实证）：
 *   open_id 是**按 App 隔离**的。拿用户 Bot 发的 open_id 去问 owner Bot，直接
 *   报 `99992361 open_id cross app`。而 union_id 在同一开发者下**跨 App 通用**
 *  （2026-07-26 现网复核：两条用户记录 appId 不同、union_id 相同 —— 那是同一个
 *   人开了两个 App，正好是这条性质的实证）。
 *   ⚠️ 这里原先写着"仅凭 contact:contact.base:readonly 就能拿到"，但开通时
 *   预置的 addons 给的是 `contact:user.base:readonly`（`feishu-register.mjs`
 *   的 H_ADDON_SCOPES），两个串对不上，必有一个不准。**可确证的是结果**：
 *   走现行开通流程的用户，union_id 都拿到了（2/2）。真要断言依赖哪个 scope，
 *   得拿一个只授予其中之一的 App 实测 —— 没做之前不写死。
 * 好处：只有目录 Bot 那一个需要通讯录权限，**新用户零配置**——这正是相对
 * OAuth 路的决定性优势（OAuth 要给每个用户的 Bot 单独配回调白名单）。
 *
 * @returns {string} union_id，拿不到返回 ''
 */
export async function readUnionId({ appId, appSecret, brand = 'feishu', openId }) {
  if (!appId || !appSecret || !openId) return ''
  try {
    const token = await tenantToken(appId, appSecret, brand)
    if (!token) return ''
    const b = await getJson(
      `${apiBase(brand)}/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id`,
      token,
    )
    if (b.code !== 0) return ''
    return String(b.data?.user?.union_id || '')
  } catch {
    return ''
  }
}

// ── 路 B：OAuth 授权码流（需该 App 已配 redirect_urls 白名单）───────────

/** 用户点这个链接完成授权。scope 用空格分隔（飞书 v1 authorize 规范）。 */
export function buildAuthorizeUrl({ appId, redirectUri, scopes = [], state, brand = 'feishu' }) {
  const base = ACCOUNTS_BASE[brand] || ACCOUNTS_BASE.feishu
  const p = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    state: String(state || ''),
  })
  if (scopes.length) p.set('scope', scopes.join(' '))
  return `${base}/open-apis/authen/v1/authorize?${p.toString()}`
}

/**
 * code 换 user_access_token。端点实测存在（假 code 返标准 OAuth
 * invalid_grant/20003），走 v2 是因为它按 OAuth 标准返回，错误可判。
 */
export async function exchangeCode({ appId, appSecret, code, redirectUri, brand = 'feishu' }) {
  try {
    const r = await fetch(`${apiBase(brand)}/open-apis/authen/v2/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: appId,
        client_secret: appSecret,
        code,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const b = await r.json()
    const token = String(b.access_token || '')
    if (!token) {
      return { ok: false, error: String(b.error_description || b.error || b.msg || 'token 交换失败').slice(0, 160) }
    }
    return { ok: true, accessToken: token }
  } catch (err) {
    return { ok: false, error: String(err?.message || err).slice(0, 160) }
  }
}

/**
 * 用 user_access_token 读身份（路 B）。
 * /authen/v1/user_info 明确返回 name；部门要再查 contact/v3/users，
 * **department_ids 能不能拿到取决于该 App 的通讯录范围**，拿不到不算失败。
 */
export async function readIdentityViaUserToken({ accessToken, brand = 'feishu' }) {
  const base = apiBase(brand)
  const out = { ok: false, name: '', openId: '', deptName: '', deptId: '', reason: 'error' }
  try {
    const info = await getJson(`${base}/open-apis/authen/v1/user_info`, accessToken)
    if (info.code !== 0) return { ...out, reason: 'error', message: String(info.msg || '').slice(0, 120) }
    out.name = String(info.data?.name || '').slice(0, 64)
    out.openId = String(info.data?.open_id || '')
    out.ok = true
    out.reason = 'no_dept'
    if (!out.openId) return out
    const b = await getJson(
      `${base}/open-apis/contact/v3/users/${encodeURIComponent(out.openId)}?user_id_type=open_id&department_id_type=open_department_id`,
      accessToken,
    )
    if (b.code === 0) {
      const ids = Array.isArray(b.data?.user?.department_ids) ? b.data.user.department_ids : []
      const deptId = ids.find((d) => d && d !== '0') || ''
      if (deptId) {
        out.deptId = deptId
        out.deptName = await resolveDeptName(base, accessToken, deptId)
        if (out.deptName) out.reason = 'ok'
      }
    }
    return out
  } catch (err) {
    return { ...out, reason: 'error', message: String(err?.message || err).slice(0, 120) }
  }
}

/**
 * 部门名（多半是中文）→ 平台 org slug。
 *
 * org 同时是 skills 的层名 `org:<slug>`，受 /^[a-z0-9][a-z0-9-]{0,39}$/ 约束，
 * 中文进不去。所以：能转 ASCII 就转，中文走**稳定短哈希**——同一部门名永远
 * 得到同一 slug，不同用户才能归进同一个公司部门层。中文原名另存 orgLabel 供
 * 界面显示，别拿 slug 当展示名。
 */
export function deptNameToOrgSlug(name) {
  const s = String(name || '').trim()
  if (!s) return ''
  const ascii = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  if (ascii && /^[a-z0-9]/.test(ascii)) return ascii
  const h = crypto.createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 6)
  return `d-${h}`
}
