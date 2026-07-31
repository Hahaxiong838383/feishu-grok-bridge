import crypto from 'node:crypto'
import { postJson } from './http.mjs'
import { signToken, verifyToken, TokenValidationError } from './token.mjs'
import { redactValue } from './redaction.mjs'
import { sha256, stableJson } from './stable-json.mjs'

function ruleViolation(ruleId, stage, reason, requiredCorrection, retryable = true) {
  return {
    status: 'rule_violation',
    ruleViolation: { ruleId, stage, reason, requiredCorrection, retryable },
  }
}

function comparable(value) {
  return stableJson(value ?? null)
}

export function createActionGateway({
  identityPublicKey,
  policyPublicKey,
  gatewayPrivateKey,
  toolsUrl,
  auditUrl,
  now = () => Date.now(),
  maxCorrections = 3,
} = {}) {
  const consumedGrants = new Set()

  async function audit(claims, event) {
    const issuedAt = Math.floor(now() / 1000)
    const auditToken = signToken({
      iss: 'h-ab-gateway',
      aud: 'h-ab-audit',
      jti: crypto.randomUUID(),
      iat: issuedAt,
      nbf: issuedAt - 1,
      exp: issuedAt + 30,
      tenantId: claims.tenantId,
      personId: claims.personId,
      sessionId: claims.sessionId,
      taskId: claims.taskId,
      actionId: claims.actionId,
      policyVersion: event.policyVersion || null,
      behaviorContractVersion: claims.behaviorContractVersion,
      ownerParityHash: claims.ownerParityHash,
      ruleManifestHash: claims.ruleManifestHash,
    }, { privateKey: gatewayPrivateKey, keyId: 'gateway-v1', type: 'H-AUDIT-GRANT' })
    return postJson(`${auditUrl}/v1/audit`, { auditToken, event })
  }

  async function execute(input = {}) {
    const correctionAttempt = Math.max(0, Number(input.correctionAttempt) || 0)
    const fail = (result) => correctionAttempt >= maxCorrections
      ? { status: 'blocked_by_rule', correctionAttempt, ruleViolation: result.ruleViolation }
      : result

    let tenantClaims
    let grantClaims
    try {
      tenantClaims = verifyToken(input.tenantToken, {
        publicKey: identityPublicKey,
        audience: 'h-ab-gateway',
        issuer: 'h-ab-identity',
        type: 'H-TENANT',
        now,
      }).payload
      grantClaims = verifyToken(input.actionGrant, {
        publicKey: policyPublicKey,
        audience: 'h-ab-gateway',
        issuer: 'h-ab-policy',
        type: 'H-ACTION-GRANT',
        now,
      }).payload
    } catch (error) {
      if (error instanceof TokenValidationError) {
        return fail(ruleViolation('H-TENANT-BOUNDARY', 'beforeAction', error.code, 'request fresh signed grants', false))
      }
      throw error
    }

    const intent = input.intent || {}
    for (const key of ['tenantId', 'sessionId', 'taskId']) {
      if (tenantClaims[key] !== grantClaims[key]) {
        return fail(ruleViolation('H-TENANT-BOUNDARY', 'beforeAction', `${key} grant mismatch`, 'rebuild the action grant'))
      }
    }
    if (grantClaims.tenantTokenHash !== sha256(input.tenantToken)) {
      return fail(ruleViolation('H-TENANT-BOUNDARY', 'beforeAction', 'tenant token binding mismatch', 'rebuild the action grant'))
    }
    if (intent.actionId !== grantClaims.actionId || intent.tool !== grantClaims.tool || intent.action !== grantClaims.action) {
      return fail(ruleViolation('H-TENANT-BOUNDARY', 'beforeAction', 'action intent does not match grant', 'submit the granted action unchanged'))
    }
    if (consumedGrants.has(grantClaims.jti)) {
      return fail(ruleViolation('H-TENANT-BOUNDARY', 'beforeAction', 'action grant replayed', 'request a new action grant', false))
    }
    if (intent.permissionGranted === false) {
      return {
        status: 'user_action_required',
        ruleId: 'H-PERMISSION-CARD',
        requiredAction: 'send_scope_specific_permission_card',
        resumeBinding: `${tenantClaims.taskId}:${grantClaims.actionId}`,
      }
    }
    if (grantClaims.risk === 'high' && intent.confirmed !== true) {
      return {
        status: 'confirmation_required',
        ruleId: 'H-HIGH-RISK-CONFIRMATION',
        actionId: grantClaims.actionId,
      }
    }

    consumedGrants.add(grantClaims.jti)
    await audit(grantClaims, {
      type: 'action_started',
      status: 'running',
      policyVersion: input.policyDecision?.policyVersion,
      correctionAttempt,
      safeDetail: { tool: grantClaims.tool, action: grantClaims.action },
    })

    const issuedAt = Math.floor(now() / 1000)
    const toolGrant = signToken({
      iss: 'h-ab-gateway',
      aud: 'h-ab-fake-tools',
      jti: crypto.randomUUID(),
      iat: issuedAt,
      nbf: issuedAt - 1,
      exp: issuedAt + 30,
      tenantId: grantClaims.tenantId,
      personId: tenantClaims.personId,
      sessionId: grantClaims.sessionId,
      taskId: grantClaims.taskId,
      actionId: grantClaims.actionId,
      tool: grantClaims.tool,
      action: grantClaims.action,
      kind: tenantClaims.kind,
    }, { privateKey: gatewayPrivateKey, keyId: 'gateway-v1', type: 'H-TOOL-GRANT' })

    const toolOutput = await postJson(`${toolsUrl}/v1/execute`, { toolGrant, intent })
    const verificationRequired = ['write', 'high'].includes(grantClaims.risk)
    const verified = !verificationRequired || comparable(toolOutput.result) === comparable(toolOutput.readback)
    if (!verified) {
      await audit(grantClaims, {
        type: 'verification_failed',
        status: 'unverified',
        correctionAttempt,
        evidenceHash: sha256({ result: toolOutput.result, readback: toolOutput.readback }),
      })
      return fail(ruleViolation(
        'H-WRITE-READBACK',
        'verification',
        'readback mismatch',
        'fetch the resource and compare the expected state',
      ))
    }

    const safeResult = redactValue(toolOutput.result)
    const evidenceHash = sha256({ safeResult, readback: toolOutput.readback })
    const auditResult = await audit(grantClaims, {
      type: 'action_verified',
      status: 'verified',
      correctionAttempt,
      evidenceHash,
      safeDetail: { deduped: toolOutput.deduped, sideEffectCount: toolOutput.sideEffectCount },
    })
    if (!auditResult?.ok) {
      return fail(ruleViolation('H-AUDIT-EVIDENCE', 'completion', 'audit evidence missing', 'persist audit evidence'))
    }
    if (input.completionEvidence?.deliveryAck !== true) {
      return fail(ruleViolation('H-DELIVERY-ACK', 'completion', 'delivery ACK missing', 'enqueue and ACK the result delivery'))
    }

    await audit(grantClaims, {
      type: 'task_completed',
      status: 'completed',
      correctionAttempt,
      evidenceHash,
      safeDetail: { deliveryAck: true },
    })
    return {
      status: 'completed',
      actionId: grantClaims.actionId,
      result: safeResult,
      verification: { status: 'verified', evidenceHash },
      audit: { status: 'recorded' },
      delivery: { status: 'acked', mode: 'poc_simulated' },
      deduped: Boolean(toolOutput.deduped),
      sideEffectCount: Number(toolOutput.sideEffectCount) || 0,
      behaviorContractVersion: grantClaims.behaviorContractVersion,
      ownerParityHash: grantClaims.ownerParityHash,
      ruleManifestHash: grantClaims.ruleManifestHash,
    }
  }

  return { execute, snapshot: () => ({ consumedActionGrants: consumedGrants.size }) }
}
