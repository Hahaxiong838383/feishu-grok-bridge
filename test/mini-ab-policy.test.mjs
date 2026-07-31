import test from 'node:test'
import assert from 'node:assert/strict'
import { BOT_BEHAVIOR_CONTRACT_VERSION } from '../lib/bot-behavior-contract.mjs'
import { buildRuleManifest } from '../poc/mini-ab/lib/rule-manifest.mjs'
import { assignVariant } from '../poc/mini-ab/lib/experiment-router.mjs'
import { isolationForPlan } from '../poc/mini-ab/lib/cell-manager.mjs'

test('owner 与租户使用同一行为契约、规则清单和一致性哈希', () => {
  const owner = buildRuleManifest({ allowedTools: ['lark.calendar', 'lark.contact'] })
  const tenant = buildRuleManifest({ allowedTools: ['lark.contact', 'lark.calendar'] })
  assert.equal(owner.behaviorContractVersion, BOT_BEHAVIOR_CONTRACT_VERSION)
  assert.equal(owner.ruleManifestHash, tenant.ruleManifestHash)
  assert.equal(owner.ownerParityHash, tenant.ownerParityHash)
  assert.deepEqual(owner.requiredRules, tenant.requiredRules)
})

test('实验按 session 粘性分流，不能按单条消息漂移', () => {
  const values = Array.from({ length: 20 }, () => assignVariant({ sessionId: 'same-session', canaryPercent: 50 }))
  assert.equal(new Set(values).size, 1)
  assert.equal(assignVariant({ sessionId: 'x', forceVariant: 'A', canaryPercent: 100 }), 'A')
  assert.equal(assignVariant({ sessionId: 'x', forceVariant: 'B', canaryPercent: 0 }), 'B')
})

test('资源不足禁止降低隔离等级，只能排队或拒绝', () => {
  const shell = isolationForPlan({ steps: [{ capability: 'shell', risk: 'high' }] })
  const code = isolationForPlan({ steps: [{ capability: 'untrusted_code', risk: 'high' }] })
  assert.deepEqual(shell, { level: 'rootless_gvisor', reason: 'shell_or_user_skill', availableOnNativeMini: false })
  assert.deepEqual(code, { level: 'microvm', reason: 'untrusted_code', availableOnNativeMini: false })
})
