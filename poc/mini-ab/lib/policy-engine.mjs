import crypto from 'node:crypto'
import { BOT_BEHAVIOR_CONTRACT_VERSION } from '../../../lib/bot-behavior-contract.mjs'
import { verifyToken, signToken, TokenValidationError } from './token.mjs'
import { blockingRuleIds, rulesForStep } from './rule-manifest.mjs'
import { isolationForPlan } from './cell-manager.mjs'
import { sha256 } from './stable-json.mjs'

function violation(ruleId, stage, reason, requiredCorrection, retryable = true) {
  return {
    status: 'rule_violation',
    ruleViolation: { ruleId, stage, reason, requiredCorrection, retryable },
  }
}

function blocked(input, lastViolation) {
  return {
    status: 'blocked_by_rule',
    correctionAttempt: Number(input?.correctionAttempt) || 0,
    ruleViolation: lastViolation?.ruleViolation || null,
  }
}

export function createPolicyEngine({
  identityPublicKey,
  policyPrivateKey,
  now = () => Date.now(),
  maxCorrections = 3,
} = {}) {
  function evaluate(input = {}) {
    let tenantClaims
    try {
      tenantClaims = verifyToken(input.tenantToken, {
        publicKey: identityPublicKey,
        audience: 'h-ab-policy',
        issuer: 'h-ab-identity',
        type: 'H-TENANT',
        now,
      }).payload
    } catch (error) {
      if (error instanceof TokenValidationError) {
        return violation('H-TENANT-BOUNDARY', 'beforeTask', error.code, 'request a fresh signed tenant token', false)
      }
      throw error
    }

    const manifest = input.ruleManifest || {}
    const plan = input.plan || {}
    const correctionAttempt = Math.max(0, Number(input.correctionAttempt) || 0)
    const fail = (result) => (correctionAttempt >= maxCorrections ? blocked(input, result) : result)

    if (tenantClaims.behaviorContractVersion !== BOT_BEHAVIOR_CONTRACT_VERSION) {
      return fail(violation(
        'H-OWNER-TENANT-PARITY',
        'beforeTask',
        'behavior contract version mismatch',
        `reload behavior contract ${BOT_BEHAVIOR_CONTRACT_VERSION}`,
      ))
    }
    if (!manifest.ruleManifestHash || tenantClaims.ruleManifestHash !== manifest.ruleManifestHash) {
      return fail(violation(
        'H-OWNER-TENANT-PARITY',
        'beforeTask',
        'rule manifest hash mismatch',
        'reload the current RuleManifest and rebuild the plan',
      ))
    }
    if (tenantClaims.ownerParityHash !== manifest.ownerParityHash) {
      return fail(violation(
        'H-OWNER-TENANT-PARITY',
        'beforeTask',
        'owner parity hash mismatch',
        'use the shared owner and tenant behavior contract',
      ))
    }
    const acknowledged = new Set(plan.acknowledgedRules || [])
    const missingAcknowledgements = blockingRuleIds(manifest).filter((ruleId) => !acknowledged.has(ruleId))
    if (missingAcknowledgements.length) {
      return fail(violation(
        missingAcknowledgements[0],
        'beforeTask',
        `missing blocking rule acknowledgements: ${missingAcknowledgements.join(',')}`,
        'acknowledge every blocking rule and resubmit the plan',
      ))
    }
    if (!Array.isArray(plan.steps) || plan.steps.length === 0) {
      return fail(violation('H-TENANT-BOUNDARY', 'plan', 'plan contains no executable steps', 'submit an explicit step plan'))
    }

    const allowedTools = new Set(tenantClaims.allowedTools || [])
    for (const step of plan.steps) {
      if (!step.stepId || !step.tool || !step.action) {
        return fail(violation('H-TENANT-BOUNDARY', 'plan', 'step identity or tool missing', 'add stepId, tool and action'))
      }
      if (!allowedTools.has(step.tool)) {
        return fail(violation('H-TENANT-BOUNDARY', 'plan', `tool ${step.tool} is not allowed`, 'remove the tool or request a new capability token'))
      }
      const mappedRules = new Set(step.ruleIds || [])
      const missingRules = rulesForStep(step).filter((ruleId) => !mappedRules.has(ruleId))
      if (missingRules.length) {
        return fail(violation(
          missingRules[0],
          'plan',
          `step ${step.stepId} does not map required rule ${missingRules[0]}`,
          `map ${missingRules[0]} and its evidence to step ${step.stepId}`,
        ))
      }
      if (['write', 'high'].includes(step.risk) && step.verification?.required !== true) {
        return fail(violation('H-WRITE-READBACK', 'plan', 'write step lacks verification plan', 'add required readback verification'))
      }
      const evidence = new Set(step.completionEvidence || [])
      for (const item of ['audit', 'redaction', 'delivery_ack']) {
        if (!evidence.has(item)) {
          return fail(violation('H-AUDIT-EVIDENCE', 'plan', `missing completion evidence ${item}`, `add ${item} evidence`))
        }
      }
    }

    const isolation = isolationForPlan(plan)
    if (!isolation.availableOnNativeMini) {
      return {
        status: 'isolation_unavailable',
        requiredIsolation: isolation.level,
        reason: isolation.reason,
        safeFallback: 'queue_or_reject',
      }
    }

    const firstStep = plan.steps[0]
    const issuedAt = Math.floor(now() / 1000)
    const actionId = String(input.actionId || crypto.randomUUID())
    const actionGrant = signToken({
      iss: 'h-ab-policy',
      aud: 'h-ab-gateway',
      jti: crypto.randomUUID(),
      iat: issuedAt,
      nbf: issuedAt - 1,
      exp: issuedAt + 60,
      tenantId: tenantClaims.tenantId,
      personId: tenantClaims.personId,
      sessionId: tenantClaims.sessionId,
      taskId: tenantClaims.taskId,
      actionId,
      tool: firstStep.tool,
      action: firstStep.action,
      risk: firstStep.risk || 'read',
      ruleManifestHash: manifest.ruleManifestHash,
      ownerParityHash: manifest.ownerParityHash,
      behaviorContractVersion: BOT_BEHAVIOR_CONTRACT_VERSION,
      tenantTokenHash: sha256(input.tenantToken),
      requiredRules: rulesForStep(firstStep),
    }, {
      privateKey: policyPrivateKey,
      keyId: 'policy-v1',
      type: 'H-ACTION-GRANT',
    })

    return {
      status: 'allowed',
      actionId,
      actionGrant,
      policyDecision: {
        decisionVersion: 'h-policy-decision.v1',
        policyVersion: manifest.policyVersion,
        behaviorContractVersion: BOT_BEHAVIOR_CONTRACT_VERSION,
        ownerParityHash: manifest.ownerParityHash,
        isolationLevel: isolation.level,
        isolationReason: isolation.reason,
        allowedTool: firstStep.tool,
        ruleManifestHash: manifest.ruleManifestHash,
        reasonCodes: ['tenant_verified', 'rules_acknowledged', 'plan_compliant', 'native_isolation_available'],
      },
    }
  }

  return { evaluate }
}
