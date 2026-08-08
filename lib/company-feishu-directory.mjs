const DEFAULT_BASE_URL = 'https://open.feishu.cn'
const DEFAULT_TIMEOUT_MS = 15_000

function required(value, name, minLength = 1) {
  const text = String(value || '').trim()
  if (text.length < minLength) throw new Error(`${name} is required`)
  return text
}

function limit(value, fallback, maximum) {
  return Math.max(1, Math.min(maximum, Number(value) || fallback))
}

export function createCompanyFeishuDirectory({
  appId,
  appSecret,
  fetchImpl = globalThis.fetch,
  baseUrl = DEFAULT_BASE_URL,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => Date.now(),
} = {}) {
  const resolvedAppId = required(appId, 'FEISHU_APP_ID')
  const resolvedAppSecret = required(appSecret, 'FEISHU_APP_SECRET', 16)
  const base = new URL(baseUrl)
  let cachedToken = { value: '', expiresAt: 0 }

  async function request(pathname, token = '') {
    const response = await fetchImpl(new URL(pathname, base), {
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok || Number(body.code) !== 0) {
      const error = new Error(`Feishu directory request failed: code=${Number(body.code || response.status)}`)
      error.code = Number(body.code || response.status)
      throw error
    }
    return body.data || {}
  }

  async function token() {
    if (cachedToken.value && now() < cachedToken.expiresAt) return cachedToken.value
    const response = await fetchImpl(new URL('/open-apis/auth/v3/tenant_access_token/internal', base), {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: resolvedAppId, app_secret: resolvedAppSecret }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok || Number(body.code) !== 0 || !body.tenant_access_token) {
      throw new Error(`Feishu directory token failed: code=${Number(body.code || response.status)}`)
    }
    cachedToken = {
      value: String(body.tenant_access_token),
      expiresAt: now() + Math.max(60, Number(body.expire || 7200) - 300) * 1000,
    }
    return cachedToken.value
  }

  async function collectPages(pathname, itemKey, maximum) {
    const accessToken = await token()
    const items = []
    let pageToken = ''
    do {
      const separator = pathname.includes('?') ? '&' : '?'
      const data = await request(
        `${pathname}${separator}page_size=50${pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ''}`,
        accessToken,
      )
      const pageItems = Array.isArray(data[itemKey]) ? data[itemKey] : []
      items.push(...pageItems.slice(0, maximum - items.length))
      pageToken = data.has_more && data.page_token && items.length < maximum ? String(data.page_token) : ''
    } while (pageToken)
    return items
  }

  async function listPeople({ maxDepartments = 1000, maxPeople = 1000 } = {}) {
    const departmentLimit = limit(maxDepartments, 1000, 5000)
    const peopleLimit = limit(maxPeople, 1000, 5000)
    const accessToken = await token()
    const scope = await request(
      '/open-apis/contact/v3/scopes?user_id_type=open_id&department_id_type=open_department_id',
      accessToken,
    )
    const scopeDepartments = Array.isArray(scope.department_ids) ? scope.department_ids.map(String).filter(Boolean) : []
    const departmentIds = new Set(scopeDepartments)

    for (const departmentId of scopeDepartments) {
      if (departmentIds.size >= departmentLimit) break
      const descendants = await collectPages(
        `/open-apis/contact/v3/departments/${encodeURIComponent(departmentId)}/children?department_id_type=open_department_id&fetch_child=true`,
        'items',
        departmentLimit - departmentIds.size,
      )
      for (const department of descendants) {
        const childId = String(department?.open_department_id || department?.department_id || '').trim()
        if (childId) departmentIds.add(childId)
        if (departmentIds.size >= departmentLimit) break
      }
    }

    const people = new Map()
    for (const departmentId of departmentIds) {
      if (people.size >= peopleLimit) break
      const users = await collectPages(
        `/open-apis/contact/v3/users/find_by_department?department_id=${encodeURIComponent(departmentId)}&department_id_type=open_department_id&user_id_type=open_id`,
        'items',
        peopleLimit - people.size,
      )
      for (const user of users) {
        const openId = String(user?.open_id || '').trim()
        const displayName = String(user?.name || '').trim().slice(0, 128)
        if (!openId || !displayName) continue
        const userDepartments = Array.isArray(user.department_ids)
          ? user.department_ids.map(String).filter(Boolean).slice(0, 32)
          : [departmentId]
        people.set(openId, {
          personId: `feishu:${openId}`,
          displayName,
          departmentKey: userDepartments[0] || departmentId || null,
          attributes: {
            source: 'feishu-directory',
            departmentIds: userDepartments,
          },
        })
        if (people.size >= peopleLimit) break
      }
    }

    return {
      scopeDepartmentCount: scopeDepartments.length,
      departmentCount: departmentIds.size,
      people: [...people.values()],
    }
  }

  return { listPeople }
}
