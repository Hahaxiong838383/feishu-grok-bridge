import crypto from 'node:crypto'
import { BOT_BEHAVIOR_CONTRACT_VERSION } from '../../../lib/bot-behavior-contract.mjs'
import { buildRuleManifest } from './rule-manifest.mjs'
import { signToken } from './token.mjs'
import { sha256 } from './stable-json.mjs'
import { postJson } from './http.mjs'

function safeId(value, fallback) {
  return String(value || fallback || crypto.randomUUID()).slice(0, 128)
}

export function createRouterCore({
  identityPrivateKey,
  policyUrl,
  gatewayUrl,
  cellManager,
  now = () => Date.now(),
} = {}) {
  async function execute(input = {}) {
    const tenant = input.tenant || {}
    const task = input.task || {}
    const tenantId = safeId(tenant.tenantId, 'tenant-test')
    const personId = safeId(tenant.personId, 'person-test')
    const sessionId = safeId(tenant.sessionId, 'session-test')
    const taskId = safeId(task.taskId, crypto.randomUUID())
    const kind = tenant.kind === 'owner' ? 'owner' : 'user'
    const allowedTools = [...new Set((input.allowedTools || []).map(String).filter(Boolean))].sort()
    const ruleManifest = buildRuleManifest({ allowedTools })
    const issuedAt = Math.floor(now() / 1000)
    const tenantToken = signToken({
      iss: 'h-ab-identity',
      aud: ['h-ab-policy', 'h-ab-gateway'],
      jti: crypto.randomUUID(),
      iat: issuedAt,
      nbf: issuedAt - 1,
      exp: issuedAt + 120,
      tenantId,
      personId,
      sessionId,
      taskId,
      kind,
      variant: 'B',
      riskLevel: String(task.riskLevel || 'read'),
      allowedTools,
      capabilitySetHash: sha256(allowedTools),
      policyVersion: ruleManifest.policyVersion,
      ruleManifestHash: ruleManifest.ruleManifestHash,
      ownerParityHash: ruleManifest.ownerParityHash,
      behaviorContractVersion: BOT_BEHAVIOR_CONTRACT_VERSION,
    }, { privateKey: identityPrivateKey, keyId: 'identity-v1', type: 'H-TENANT' })

    const policyResult = await postJson(`${policyUrl}/v1/plan/evaluate`, {
      tenantToken,
      ruleManifest,
      plan: input.plan,
      correctionAttempt: input.correctionAttempt,
      actionId: input.action?.actionId,
    })
    if (policyResult.status !== 'allowed') {
      return {
        variant: 'B',
        tenantKind: kind,
        behaviorContractVersion: BOT_BEHAVIOR_CONTRACT_VERSION,
        ownerParityHash: ruleManifest.ownerParityHash,
        ruleManifestHash: ruleManifest.ruleManifestHash,
        policy: policyResult,
      }
    }

    const leaseResult = cellManager.acquire({
      tenantId,
      taskId,
      sessionId,
      isolation: {
        level: policyResult.policyDecision.isolationLevel,
        reason: policyResult.policyDecision.isolationReason,
        availableOnNativeMini: true,
      },
    })
    if (leaseResult.status !== 'acquired') {
      return { variant: 'B', policy: policyResult, execution: leaseResult }
    }

    try {
      const step = input.plan.steps[0]
      const action = input.action || {}
      const gatewayResult = await postJson(`${gatewayUrl}/v1/actions/execute`, {
        tenantToken,
        actionGrant: policyResult.actionGrant,
        policyDecision: policyResult.policyDecision,
        correctionAttempt: input.correctionAttempt,
        intent: {
          actionId: policyResult.actionId,
          tool: step.tool,
          action: step.action,
          arguments: action.arguments || {},
          idempotencyKey: action.idempotencyKey || `${taskId}:${step.stepId}`,
          permissionGranted: action.permissionGranted !== false,
          confirmed: action.confirmed === true,
          simulateMismatch: action.simulateMismatch === true,
        },
        completionEvidence: input.completionEvidence || {},
      })
      return {
        variant: 'B',
        tenantKind: kind,
        taskId,
        sessionId,
        behaviorContractVersion: BOT_BEHAVIOR_CONTRACT_VERSION,
        ownerParityHash: ruleManifest.ownerParityHash,
        ruleManifestHash: ruleManifest.ruleManifestHash,
        policyDecision: policyResult.policyDecision,
        executionLease: {
          leaseId: leaseResult.lease.leaseId,
          isolationLevel: leaseResult.lease.isolationLevel,
        },
        gateway: gatewayResult,
      }
    } finally {
      cellManager.release(leaseResult.lease.leaseId)
    }
  }

  return { execute }
}
