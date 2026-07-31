import { blockingRuleIds, buildRuleManifest, rulesForStep } from './rule-manifest.mjs'

export function compliantPlan({ tool, action, risk = 'read', capability = 'structured_tool' } = {}) {
  const manifest = buildRuleManifest({ allowedTools: [tool] })
  return {
    acknowledgedRules: blockingRuleIds(manifest),
    steps: [{
      stepId: 'step-1',
      tool,
      action,
      risk,
      capability,
      ruleIds: rulesForStep({ risk }),
      verification: { required: risk === 'write' || risk === 'high', method: 'gateway_readback' },
      completionEvidence: ['audit', 'redaction', 'delivery_ack'],
    }],
  }
}

export function taskRequest({
  kind = 'user',
  tenantId = 'tenant-test',
  personId = 'person-test',
  sessionId = 'session-test',
  taskId = 'task-test',
  tool = 'lark.contact',
  action = 'contact.whoami',
  risk = 'read',
  arguments: args = {},
  idempotencyKey = `${taskId}:step-1`,
  correctionAttempt = 0,
  deliveryAck = true,
  permissionGranted = true,
  confirmed = risk !== 'high',
  simulateMismatch = false,
} = {}) {
  return {
    tenant: { kind, tenantId, personId, sessionId },
    task: { taskId, riskLevel: risk },
    allowedTools: [tool],
    plan: compliantPlan({ tool, action, risk }),
    action: { arguments: args, idempotencyKey, permissionGranted, confirmed, simulateMismatch },
    correctionAttempt,
    completionEvidence: { deliveryAck },
  }
}
