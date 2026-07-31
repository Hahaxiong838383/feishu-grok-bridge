import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { stableJson } from './stable-json.mjs'

function encode(value) {
  return Buffer.from(typeof value === 'string' ? value : stableJson(value)).toString('base64url')
}

function decode(value) {
  return JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'))
}

function audienceMatches(actual, expected) {
  const values = Array.isArray(actual) ? actual : [actual]
  return values.includes(expected)
}

export class TokenValidationError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'TokenValidationError'
    this.code = code
  }
}

export function signToken(payload, { privateKey, keyId, type = 'JWT' } = {}) {
  if (!privateKey) throw new Error('private key required')
  const header = { alg: 'EdDSA', kid: keyId || 'default', typ: type }
  const encodedHeader = encode(header)
  const encodedPayload = encode(payload)
  const signingInput = `${encodedHeader}.${encodedPayload}`
  const signature = crypto.sign(null, Buffer.from(signingInput), privateKey).toString('base64url')
  return `${signingInput}.${signature}`
}

export function verifyToken(token, {
  publicKey,
  audience,
  issuer,
  type,
  now = () => Date.now(),
  clockSkewSec = 5,
} = {}) {
  const parts = String(token || '').split('.')
  if (parts.length !== 3) throw new TokenValidationError('token_shape', 'token must contain three segments')
  const [encodedHeader, encodedPayload, encodedSignature] = parts
  let header
  let payload
  try {
    header = decode(encodedHeader)
    payload = decode(encodedPayload)
  } catch {
    throw new TokenValidationError('token_json', 'token contains invalid JSON')
  }
  if (header.alg !== 'EdDSA') throw new TokenValidationError('token_alg', 'unsupported token algorithm')
  if (type && header.typ !== type) throw new TokenValidationError('token_type', 'unexpected token type')
  const ok = crypto.verify(
    null,
    Buffer.from(`${encodedHeader}.${encodedPayload}`),
    publicKey,
    Buffer.from(encodedSignature, 'base64url'),
  )
  if (!ok) throw new TokenValidationError('token_signature', 'invalid token signature')
  const current = Math.floor(now() / 1000)
  if (issuer && payload.iss !== issuer) throw new TokenValidationError('token_issuer', 'unexpected token issuer')
  if (audience && !audienceMatches(payload.aud, audience)) {
    throw new TokenValidationError('token_audience', 'unexpected token audience')
  }
  if (Number(payload.nbf || 0) > current + clockSkewSec) throw new TokenValidationError('token_not_before', 'token not active')
  if (!Number(payload.exp) || Number(payload.exp) < current - clockSkewSec) {
    throw new TokenValidationError('token_expired', 'token expired')
  }
  if (!payload.jti || !payload.taskId || !payload.sessionId || !payload.tenantId) {
    throw new TokenValidationError('token_claims', 'required token claims missing')
  }
  return { header, payload }
}

export async function ensureSigningKeyPair(root, name) {
  const keyRoot = path.join(root, 'keys')
  const privateFile = path.join(keyRoot, `${name}-private.pem`)
  const publicFile = path.join(keyRoot, `${name}-public.pem`)
  await fs.mkdir(keyRoot, { recursive: true, mode: 0o700 })
  try {
    await Promise.all([fs.access(privateFile), fs.access(publicFile)])
  } catch {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
    await fs.writeFile(privateFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
    await fs.writeFile(publicFile, publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o644 })
  }
  await fs.chmod(privateFile, 0o600)
  return { privateFile, publicFile }
}

export async function loadPrivateKey(file) {
  return crypto.createPrivateKey(await fs.readFile(file))
}

export async function loadPublicKey(file) {
  return crypto.createPublicKey(await fs.readFile(file))
}
