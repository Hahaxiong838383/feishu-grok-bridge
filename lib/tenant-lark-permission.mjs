import { inferLarkAuthorization, LARK_DOMAINS } from './interactive-wait.mjs'

export const LARK_PERMISSION_REQUIRED = 'H_LARK_PERMISSION_REQUIRED'
const userScopes = new Set(['missing_scope','token_scope_insufficient','user_unauthorized'])
const loginErrors = new Set(['token_missing','token_expired','refresh_token_expired','refresh_token_revoked'])
const validScope = s => typeof s === 'string' && s.length <= 150 && /^[a-z][a-z0-9_.-]*:[a-zA-Z0-9_.:-]+$/.test(s)

export function larkPermissionFields(error) {
  const p = error?.larkPermission
  if (error?.code !== LARK_PERMISSION_REQUIRED || !p || !['scope','dept_scope'].includes(p.kind) ||
      !['user','bot'].includes(p.identity) || !Array.isArray(p.scopes)) return {}
  return {larkPermission:{kind:p.kind, identity:p.identity, scopes:[...new Set(p.scopes.filter(validScope))].sort(),
    userGrantOnly:p.userGrantOnly===true,domain:LARK_DOMAINS.has(p.domain) && p.domain !== 'all' ? p.domain : ''}}
}

// Only inspect an unsuccessful response from the registered CLI, never a document, prompt or model reply.
export function tenantLarkPermission(doc, argv) {
  if (doc?.ok !== false || !doc.error || typeof doc.error !== 'object') return null
  const e = doc.error
  const code = Number(e.code)
  const permission = e.type === 'authorization' || e.type === 'permission'
  const user = permission && userScopes.has(e.subtype) || e.type === 'authentication' && loginErrors.has(e.subtype)
  const application = permission && e.subtype === 'app_scope_not_applied'
  if (!user && !application && code !== 99991672 && code !== 40004) return null
  const hint = inferLarkAuthorization(typeof e.hint === 'string' ? e.hint : '')
  let scopes = Array.isArray(e.missing_scopes) ? e.missing_scopes.filter(validScope) : []
  if (!scopes.length) scopes = hint.scopes
  const namespace = argv[0] === 'api' ? String(argv[2]).split('/')[2] : argv[0]
  const domain = ({bitable:'base', docx:'docs', docs_ai:'docs', sheet_ai:'sheets', board:'whiteboard'})[namespace] || namespace
  const identity = e.identity === 'bot' || e.identity === 'tenant' ? 'bot' : 'user'
  const error = new Error('飞书开放平台权限待补齐')
  error.code = LARK_PERMISSION_REQUIRED
  error.larkPermission = {kind:code===40004?'dept_scope':'scope',identity,scopes,domain,userGrantOnly:user && identity==='user'}
  return Object.assign(error,larkPermissionFields(error))
}

