import test from 'node:test'
import assert from 'node:assert/strict'

import {
  assertCompanyQnapLiteEnv,
  buildCompanyQnapLiteEnv,
} from '../lib/company-qnap-lite-profile.mjs'

test('company-qnap-lite shadow profile 强制关闭飞书订阅和非必要能力', () => {
  const env = buildCompanyQnapLiteEnv({
    H_FEISHU_SUBSCRIPTION_ENABLED: '1',
    H_BASE_INTAKE: '1',
    H_RELEASE_ANNOUNCEMENTS: '1',
    H_SKILL_PROPOSALS: '1',
  })
  assert.equal(env.H_DEPLOYMENT_PROFILE, 'company-qnap-lite')
  assert.equal(env.H_EXECUTION_SITE, 'qnap')
  assert.equal(env.H_DURABLE_STORE, 'sqlite-required')
  assert.equal(env.H_FEISHU_SUBSCRIPTION_ENABLED, '0')
  assert.equal(env.H_BASE_INTAKE, '0')
  assert.equal(env.H_RELEASE_ANNOUNCEMENTS, '0')
  assert.equal(env.H_SKILL_PROPOSALS, '0')
  assert.equal(env.H_AGENT_CORE_ALLOW_ACTIONS, '0')
})
test('company-qnap-lite active profile 只显式打开飞书订阅', () => {
  const env = buildCompanyQnapLiteEnv({ H_COMPANY_RUNTIME_MODE: 'active' })
  assert.equal(env.H_FEISHU_SUBSCRIPTION_ENABLED, '1')
  assert.equal(env.H_BASE_INTAKE, '0')
  assert.equal(env.H_AGENT_CORE_ALLOW_ACTIONS, '0')
})

test('company-qnap-lite 必须配置内部 Agent Core 与强 secret', () => {
  assert.throws(() => assertCompanyQnapLiteEnv(), /H_AGENT_CORE_URL/)
  assert.throws(
    () => assertCompanyQnapLiteEnv({ H_AGENT_CORE_URL: 'http://agent-core:8080', H_AGENT_CORE_SECRET: 'short' }),
    /at least 32/,
  )
  const env = assertCompanyQnapLiteEnv({
    H_AGENT_CORE_URL: 'http://agent-core:8080',
    H_AGENT_CORE_SECRET: 'x'.repeat(32),
  })
  assert.equal(env.H_COMPANY_RUNTIME_MODE, 'shadow')
})
