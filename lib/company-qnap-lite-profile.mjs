export const COMPANY_QNAP_LITE_PROFILE = 'company-qnap-lite'
export const COMPANY_QNAP_LITE_PROFILE_VERSION = 1

const LOCKED_ENV = Object.freeze({
  H_DEPLOYMENT_PROFILE: COMPANY_QNAP_LITE_PROFILE,
  H_EXECUTION_SITE: 'qnap',
  H_DURABLE_STORE: 'sqlite-required',
  H_FEISHU_SUBSCRIPTION_ENABLED: '0',
  H_BASE_INTAKE: '0',
  H_RELEASE_ANNOUNCEMENTS: '0',
  H_SKILL_PROPOSALS: '0',
  H_PROACTIVE_ACCEPTANCE: '0',
  H_EVOLVE_CARD_ACCEPTANCE: '0',
  H_RUNTIME_REPORT: '0',
  H_UPGRADE_PUSH: '0',
  H_REBIND_PUSH: '0',
})

const ALLOWED_RUNTIME_MODES = new Set(['shadow', 'standby', 'active'])

export function buildCompanyQnapLiteEnv(overrides = {}) {
  const runtimeMode = String(overrides.H_COMPANY_RUNTIME_MODE || 'shadow').trim().toLowerCase()
  if (!ALLOWED_RUNTIME_MODES.has(runtimeMode)) {
    throw new Error(`unsupported company qnap runtime mode: ${runtimeMode}`)
  }

  const env = {
    ...overrides,
    ...LOCKED_ENV,
    H_COMPANY_RUNTIME_MODE: runtimeMode,
    H_AGENT_CORE_ENABLED: '1',
    H_AGENT_CORE_ALLOW_ACTIONS: '0',
  }

  if (runtimeMode === 'active') env.H_FEISHU_SUBSCRIPTION_ENABLED = '1'
  return env
}
export function assertCompanyQnapLiteEnv(env = {}) {
  const normalized = buildCompanyQnapLiteEnv(env)
  if (!String(normalized.H_AGENT_CORE_URL || '').trim()) {
    throw new Error('company-qnap-lite requires H_AGENT_CORE_URL')
  }
  if (String(normalized.H_AGENT_CORE_SECRET || '').length < 32) {
    throw new Error('company-qnap-lite requires H_AGENT_CORE_SECRET with at least 32 characters')
  }
  if (normalized.H_AGENT_CORE_ALLOW_ACTIONS !== '0') {
    throw new Error('company-qnap-lite cannot enable direct business actions')
  }
  return normalized
}

export function applyCompanyQnapLiteProfile(target = process.env, overrides = {}) {
  const env = assertCompanyQnapLiteEnv({ ...target, ...overrides })
  Object.assign(target, env)
  return env
}
