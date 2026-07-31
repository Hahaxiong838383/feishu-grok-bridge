import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { signToken, verifyToken, TokenValidationError } from '../poc/mini-ab/lib/token.mjs'

function keys() {
  return crypto.generateKeyPairSync('ed25519')
}

function claims(nowSec = 1000) {
  return {
    iss: 'h-ab-identity',
    aud: ['h-ab-policy', 'h-ab-gateway'],
    jti: 'jti-1',
    iat: nowSec,
    nbf: nowSec - 1,
    exp: nowSec + 60,
    tenantId: 'tenant-a',
    personId: 'person-a',
    sessionId: 'session-a',
    taskId: 'task-a',
  }
}

test('Mini AB Tenant Token 可签名并由不同 audience 独立验证', () => {
  const { privateKey, publicKey } = keys()
  const token = signToken(claims(), { privateKey, type: 'H-TENANT' })
  for (const audience of ['h-ab-policy', 'h-ab-gateway']) {
    const result = verifyToken(token, {
      publicKey,
      audience,
      issuer: 'h-ab-identity',
      type: 'H-TENANT',
      now: () => 1000 * 1000,
    })
    assert.equal(result.payload.tenantId, 'tenant-a')
  }
})

test('Mini AB Tenant Token 篡改、错误 audience 与过期均 fail closed', () => {
  const { privateKey, publicKey } = keys()
  const token = signToken(claims(), { privateKey, type: 'H-TENANT' })
  const parts = token.split('.')
  const tamperedPayload = { ...claims(), tenantId: 'tenant-b' }
  const tampered = `${parts[0]}.${Buffer.from(JSON.stringify(tamperedPayload)).toString('base64url')}.${parts[2]}`
  assert.throws(
    () => verifyToken(tampered, { publicKey, audience: 'h-ab-policy', issuer: 'h-ab-identity', type: 'H-TENANT', now: () => 1000 * 1000 }),
    (error) => error instanceof TokenValidationError && error.code === 'token_signature',
  )
  assert.throws(
    () => verifyToken(token, { publicKey, audience: 'other-service', issuer: 'h-ab-identity', type: 'H-TENANT', now: () => 1000 * 1000 }),
    (error) => error.code === 'token_audience',
  )
  assert.throws(
    () => verifyToken(token, { publicKey, audience: 'h-ab-policy', issuer: 'h-ab-identity', type: 'H-TENANT', now: () => 2000 * 1000 }),
    (error) => error.code === 'token_expired',
  )
})
