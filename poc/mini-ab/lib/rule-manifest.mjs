import {
  BOT_BEHAVIOR_CONTRACT_VERSION,
  SHARED_BOT_MECHANISMS,
  SHARED_FIX_POLICY,
} from '../../../lib/bot-behavior-contract.mjs'
import { sha256 } from './stable-json.mjs'

export const MINI_AB_POLICY_VERSION = '2026-07-31.1'

const REQUIRED_RULES = Object.freeze([
  Object.freeze({
    ruleId: 'H-OWNER-TENANT-PARITY',
    stage: 'beforeTask',
    severity: 'blocking',
    evaluator: 'policy',
    description: 'owner 与所有租户 Bot 共用同一用户可见行为契约',
  }),
  Object.freeze({
    ruleId: 'H-TENANT-BOUNDARY',
    stage: 'beforeAction',
    severity: 'blocking',
    evaluator: 'gateway',
    description: '动作必须绑定签名 tenant/session/task 上下文',
  }),
  Object.freeze({
    ruleId: 'H-PERMISSION-CARD',
    stage: 'beforeAction',
    severity: 'blocking',
    evaluator: 'gateway',
    description: '权限不足时返回结构化权限动作，不允许伪装成功',
  }),
  Object.freeze({
    ruleId: 'H-HIGH-RISK-CONFIRMATION',
    stage: 'beforeAction',
    severity: 'blocking',
    evaluator: 'gateway',
    appliesWhen: 'risk=high',
    description: '高风险动作必须具有受信确认凭据',
  }),
  Object.freeze({
    ruleId: 'H-WRITE-READBACK',
    stage: 'verification',
    severity: 'blocking',
    evaluator: 'gateway',
    appliesWhen: 'risk=write|high',
    description: '写操作必须回读并形成验证证据',
  }),
  Object.freeze({
    ruleId: 'H-OUTPUT-REDACTION',
    stage: 'completion',
    severity: 'blocking',
    evaluator: 'gateway',
    description: '输出必须完成敏感标识和凭据脱敏',
  }),
  Object.freeze({
    ruleId: 'H-AUDIT-EVIDENCE',
    stage: 'completion',
    severity: 'blocking',
    evaluator: 'gateway',
    description: '完成前必须产生版本化审计证据',
  }),
  Object.freeze({
    ruleId: 'H-DELIVERY-ACK',
    stage: 'completion',
    severity: 'blocking',
    evaluator: 'gateway',
    description: '未获得送达 ACK 不得写 completed 终态',
  }),
])

export function rulesForStep(step = {}) {
  const risk = String(step.risk || 'read')
  const rules = [
    'H-OWNER-TENANT-PARITY',
    'H-TENANT-BOUNDARY',
    'H-PERMISSION-CARD',
    'H-OUTPUT-REDACTION',
    'H-AUDIT-EVIDENCE',
    'H-DELIVERY-ACK',
  ]
  if (risk === 'write' || risk === 'high') rules.push('H-WRITE-READBACK')
  if (risk === 'high') rules.push('H-HIGH-RISK-CONFIRMATION')
  return rules
}

export function buildRuleManifest({ allowedTools = [] } = {}) {
  const base = {
    policyVersion: MINI_AB_POLICY_VERSION,
    behaviorContractVersion: BOT_BEHAVIOR_CONTRACT_VERSION,
    sharedMechanisms: [...SHARED_BOT_MECHANISMS],
    sharedFixScope: SHARED_FIX_POLICY.scope,
    allowedTools: [...new Set(allowedTools.map((tool) => String(tool)).filter(Boolean))].sort(),
    requiredRules: REQUIRED_RULES.map((rule) => ({ ...rule })),
  }
  const ruleManifestHash = sha256(base)
  const ownerParityHash = sha256({
    behaviorContractVersion: base.behaviorContractVersion,
    sharedMechanisms: base.sharedMechanisms,
    sharedFixScope: base.sharedFixScope,
    requiredRules: base.requiredRules,
  })
  return { ...base, ruleManifestHash, ownerParityHash }
}

export function blockingRuleIds(manifest) {
  return (manifest?.requiredRules || [])
    .filter((rule) => rule.severity === 'blocking')
    .map((rule) => rule.ruleId)
}
