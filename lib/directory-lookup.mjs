/**
 * 目录查询：用**权限更全的 owner Bot**（执行面本地凭据）按 union_id 读用户
 * 姓名与部门，回填给控制面。
 *
 * ── 为什么放在执行面而不是控制面（架构铁律）────────────────────────
 * 控制面的既有铁律是「owner 凭据不进 vault，本服务永不触碰」。owner Bot 是川哥
 * 的主力 Bot，权限面很大，它的 secret 不该复制到公网控制面。所以分工：
 *   控制面：拿用户自己的 Bot 换出 union_id（用户 Bot 权限很小，风险低）
 *   执行面：持 owner 凭据，按 union_id 查资料 → POST 回填
 *
 * ── 能读到什么（2026-08-07 owner Bot 复验，取代 07-25 的旧结论）──────
 *   ✅ name / en_name / avatar / open_id / union_id / user_id
 *   ✅ department_ids —— **权限已补齐**：tenant_access_token 可读通讯录，
 *      实测可见部门 50 个、全部带 leader_user_id，按部门查成员可同时拿到
 *      union_id 与 department_ids。本文件按「有就用、没有就空」写，无需改动。
 *
 *   ⚠️ 07-25 这里曾写「❌ department_ids，需补 tenant 档权限」。那条在 08-07 已失效，
 *      而我据它得出过「要去后台配四步」的错误建议。**「当前做不到 X」的注释腐烂得最快
 *      也最隐蔽——环境改善不会有人回来改注释**。用前现场复验一次，成本就是一次 API 调用。
 *
 *   ⚠️ 必须用 union_id，不能用 open_id：open_id 是**应用私有**的，
 *      users.json 里存的 feishuOpenId 来自各用户自己的 Bot，
 *      拿 owner 令牌去查会返回 99992361 `open_id cross app`。
 */
const OPEN_API_BASE = {
  feishu: 'https://open.feishu.cn',
  lark: 'https://open.larksuite.com',
}
const TIMEOUT_MS = 15_000

export function createDirectoryLookup({ appId, appSecret, brand = 'feishu', log = () => {} }) {
  const enabled = Boolean(appId && appSecret)
  const base = OPEN_API_BASE[brand] || OPEN_API_BASE.feishu
  let cached = { token: '', exp: 0 }

  async function token() {
    if (cached.token && Date.now() < cached.exp) return cached.token
    const r = await fetch(`${base}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const b = await r.json()
    if (b.code !== 0 || !b.tenant_access_token) throw new Error(`directory token ${b.code} ${b.msg}`)
    // 飞书给 expire 秒数；提前 5 分钟过期，避免边界失效
    cached = { token: b.tenant_access_token, exp: Date.now() + Math.max(60, (b.expire || 7200) - 300) * 1000 }
    return cached.token
  }

  async function get(url) {
    const t = await token()
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${t}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    try {
      return await r.json()
    } catch {
      return { code: -1, msg: `HTTP ${r.status}` }
    }
  }

  /**
   * @param {string} unionId
   * @returns {{ok:boolean, name:string, deptName:string, reason:string}}
   *   reason: 'ok'(名+部门) | 'name_only'(只有名，部门权限未开) | 'not_found' | 'error'
   */
  async function resolve(unionId) {
    const miss = { ok: false, name: '', deptName: '', reason: 'error' }
    if (!enabled || !unionId) return { ...miss, reason: 'disabled' }
    try {
      const b = await get(
        `${base}/open-apis/contact/v3/users/${encodeURIComponent(unionId)}?user_id_type=union_id&department_id_type=open_department_id`,
      )
      if (b.code !== 0) {
        log('directory resolve fail', unionId.slice(0, 12), `code=${b.code}`, String(b.msg || '').slice(0, 80))
        return { ...miss, reason: b.code === 99992361 ? 'not_found' : 'error' }
      }
      const u = b.data?.user || {}
      const name = String(u.name || '').slice(0, 64)
      const ids = Array.isArray(u.department_ids) ? u.department_ids : []
      const deptId = ids.find((d) => d && d !== '0') || ''
      let deptName = ''
      if (deptId) {
        const d = await get(
          `${base}/open-apis/contact/v3/departments/${encodeURIComponent(deptId)}?department_id_type=open_department_id`,
        )
        if (d.code === 0) deptName = String(d.data?.department?.name || '').slice(0, 64)
      }
      if (!name && !deptName) return { ...miss, reason: 'not_found' }
      return { ok: true, name, deptName, reason: deptName ? 'ok' : 'name_only' }
    } catch (err) {
      log('directory resolve error', String(err.message || err).slice(0, 120))
      return { ...miss, reason: 'error' }
    }
  }

  return { enabled, resolve }
}
