import { larkPermissionFields } from './tenant-lark-permission.mjs'
/**
 * 飞书权限错误 → 可点击的授权卡片。
 *
 * ── 为什么是「解析错误报文」而不是「硬编码授权 URL」（2026-07-25 实证）──
 * 权限不足时飞书**自己**在 msg 里给出带具体 scope 参数的官方申请链接：
 *
 *   {"code":99991672,"msg":"Access denied. One of the following scopes is
 *    required: [application:application, admin:app.category:update].应用尚未
 *    开通所需的应用身份权限：[...]，点击链接申请并开通任一权限即可：
 *    https://open.feishu.cn/app/cli_xxx/auth?q=application:application,
 *    admin:app.category:update&op_from=openapi&token_type=tenant"}
 *
 * 这是权威来源。反过来自己拼这个 URL 是猜：实测把**真 appId 和假 appId**打过去
 * 都返回同一个 9248 字节的 SPA 壳（title 都是「飞书开放平台」），服务端根本不
 * 校验，所以「能打开」证明不了「链接对」。只在飞书没给链接时才兜底自拼。
 */
const TRUSTED_AUTH_HOSTS = new Set(['open.feishu.cn', 'open.larksuite.com'])

/** 明确属于「缺权限」的飞书错误码。 */
const SCOPE_CODE = 99991672
const DEPT_SCOPE_CODE = 40004

/**
 * @returns {{kind:'scope'|'dept_scope'|'none', code:number, applyUrl:string,
 *            scopes:string[], identity:'user'|'bot'|'unknown', message:string}}
 */
export function classifyFeishuError(payload) {
  const code = Number(payload?.code)
  const msg = String(payload?.msg || payload?.message || '')
  const out = {
    kind: 'none',
    code: Number.isFinite(code) ? code : 0,
    applyUrl: '',
    scopes: [],
    identity: 'unknown',
    message: msg,
  }
  if (!code && !/scope-apply|Access denied|缺少.*scope|缺.*权限/i.test(msg)) return out
  if (code === DEPT_SCOPE_CODE) {
    out.kind = 'dept_scope'
    out.identity = 'user'
    return out
  }
  if (/应用身份|tenant_access_token|bot identity|app identity/i.test(msg)) out.identity = 'bot'
  else if (/用户身份|user_access_token|user identity|--as\s+user/i.test(msg)) out.identity = 'user'
  const m = msg.match(/https:\/\/[^\s"'）)]+\/(?:app\/[^\s"'）)]+|page\/scope-apply\?[^\s"'）)]+)/)
  if (m) {
    try {
      const u = new URL(m[0])
      if (TRUSTED_AUTH_HOSTS.has(u.hostname)) {
        out.applyUrl = u.toString()
        const tokenType = String(u.searchParams.get('token_type') || '').toLowerCase()
        if (tokenType === 'tenant') out.identity = 'bot'
        if (tokenType === 'user') out.identity = 'user'
        out.scopes = (u.searchParams.get('q') || u.searchParams.get('scopes') || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
        out.kind = 'scope'
        return out
      }
    } catch {
      /* 解析失败当作没链接 */
    }
  }
  if (code === SCOPE_CODE || /scope-apply|Access denied|缺少.*scope|缺.*权限/i.test(msg)) {
    out.kind = 'scope'
    const b = msg.match(/\[([^\]]+)\]/) || msg.match(/(?:缺少|需要|missing|required)[^\n]{0,80}?([a-z][a-z0-9_]*:[a-z0-9_:.-]+)/i)
    if (b) out.scopes = b[1].split(',').map((s) => s.trim()).filter(Boolean)
  }
  return out
}

/** 从任意抛出物里找飞书报文（SDK 有时把 body 挂在 err.response.data）。 */
export function classifyThrown(err) {
  const {larkPermission} = larkPermissionFields(err)
  if (larkPermission) return {...larkPermission, code:larkPermission.kind==='dept_scope'?40004:99991672, applyUrl:'', message:''}
  if (!err) return { kind: 'none', code: 0, applyUrl: '', scopes: [], identity: 'unknown', message: '' }
  const candidates = [err, err.response?.data, err.data, err.body]
  for (const c of candidates) {
    if (c && typeof c === 'object' && (c.code || c.msg)) {
      const r = classifyFeishuError(c)
      if (r.kind !== 'none') return r
    }
  }
  // 兜底：SDK 常把整段 JSON 塞进 message 字符串
  const text = [err.message, err.partialOutput, err.stdout, err.stderr]
    .filter(Boolean)
    .join('\n') || String(err)
  const m = text.match(/\{[\s\S]*\}/)
  if (m) {
    try {
      return classifyFeishuError(JSON.parse(m[0]))
    } catch {
      /* 不是 JSON */
    }
  }
  const codeM = text.match(/\b(99991672|40004)\b/)
  if (codeM || /scope-apply|Access denied|缺少.*scope|缺.*权限/i.test(text)) {
    return classifyFeishuError({ code: Number(codeM?.[1] || SCOPE_CODE), msg: text })
  }
  return { kind: 'none', code: 0, applyUrl: '', scopes: [], identity: 'unknown', message: text.slice(0, 200) }
}

/** 兜底自拼（仅当飞书没给链接时用；格式取自飞书真实报文）。 */
export function buildApplyUrl(appId, scopes, brand = 'feishu') {
  const list = (Array.isArray(scopes) ? scopes : [scopes]).filter(Boolean)
  if (!appId || !list.length) return ''
  const base = brand === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn'
  return `${base}/app/${encodeURIComponent(appId)}/auth?q=${encodeURIComponent(list.join(','))}&op_from=openapi&token_type=tenant`
}

export function buildPermissionConsoleUrl(appId, brand = 'feishu') {
  if (!appId) return ''
  const base = brand === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn'
  return `${base}/app/${encodeURIComponent(appId)}/auth`
}

export function authorizationPlanForPermission(cls) {
  if (!cls || cls.kind === 'none') return null
  if (cls.kind === 'dept_scope') {
    return { domains: ['contact'], scopes: [], recommend: false }
  }
  if (cls.kind !== 'scope' || cls.identity === 'bot') return null
  const scopes = [...new Set((cls.scopes || []).map(String).filter(Boolean))].sort()
  const domains = !scopes.length && cls.domain ? [cls.domain] : []
  return { domains, scopes, recommend: !scopes.length && !domains.length }
}

const SCOPE_LABELS = {
  'contact:user.base:readonly': '读取你的姓名与部门',
  'contact:department.base:readonly': '读取部门信息',
  'application:application': '管理应用自身配置',
  'im:resource': '收发图片与文件',
  'im:chat:read': '查看群信息',
}

function describeScopes(scopes) {
  const named = scopes.map((s) => SCOPE_LABELS[s]).filter(Boolean)
  return named.length ? named.join('、') : ''
}

/**
 * 组装授权卡片内容。返回 null 表示这不是权限问题（调用方就别发卡片）。
 * @returns {{title, body, template, buttons}|null}
 */
export function buildPermissionCard(
  cls,
  { appId, brand = 'feishu', dashboardUrl = '', userAuthUrl = '' } = {},
) {
  if (!cls || cls.kind === 'none') return null
  const buttons = []
  if (cls.kind === 'dept_scope') {
    const applyUrl = cls.applyUrl || buildPermissionConsoleUrl(appId, brand)
    const body = [
      '机器人想读取**通讯录信息**（用来自动识别你的部门），但当前应用的**通讯录数据范围**还没开通。',
      '',
      userAuthUrl
        ? '请按顺序完成：先配置通讯录范围，再授权当前机器人。完成后原任务会自动续跑，不用重新发送。'
        : '请在飞书开发者后台完成「权限管理 → 数据权限 → 通讯录范围」配置。',
    ].join('\n')
    if (applyUrl) buttons.push({ text: '1. 配置通讯录范围', url: applyUrl, primary: true })
    if (userAuthUrl) buttons.push({ text: applyUrl ? '2. 授权当前机器人' : '授权当前机器人', url: userAuthUrl, primary: !applyUrl })
    if (dashboardUrl) buttons.push({ text: '打开我的后台', url: dashboardUrl })
    return { title: '需要通讯录范围授权', body, template: 'orange', buttons }
  }
  const what = describeScopes(cls.scopes)
  const applyUrl = cls.userGrantOnly && userAuthUrl ? '' : cls.applyUrl || buildApplyUrl(appId, cls.scopes, brand)
  const body = [
    `机器人刚才有个动作因为**缺少飞书权限**没做成${what ? `（需要：${what}）` : ''}。`,
    '',
    cls.scopes.length ? `涉及权限：\`${cls.scopes.join('  ')}\`` : '',
    '',
    applyUrl && userAuthUrl
      ? '请按顺序完成：先开通应用权限，再授权给你的用户身份。完成后任务会自动续跑，不用重新发送。'
      : applyUrl
        ? '点下面的按钮，在飞书里一键开通即可（你是这个机器人的创建者，有权限授予）。'
        : userAuthUrl
          ? '已锁定当前机器人。点击下面按钮只会授权当前机器人，不会进入选择已有机器人或创建新机器人的页面。完成后任务会自动续跑，不用重新发送。'
      : '请到飞书开发者后台为该应用开通对应权限。',
  ]
    .filter(Boolean)
    .join('\n')
  if (applyUrl) buttons.push({ text: '1. 开通应用权限', url: applyUrl, primary: true })
  if (userAuthUrl) buttons.push({ text: applyUrl ? '2. 授权当前机器人' : '授权当前机器人', url: userAuthUrl, primary: !applyUrl })
  if (dashboardUrl) buttons.push({ text: '打开我的后台', url: dashboardUrl })
  return { title: '需要你授权一下', body, template: 'orange', buttons }
}
