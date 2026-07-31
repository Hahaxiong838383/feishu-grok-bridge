import crypto from 'node:crypto'

export function assignVariant({ sessionId, canaryPercent = 0, forceVariant = '' } = {}) {
  if (forceVariant === 'A' || forceVariant === 'B') return forceVariant
  const percent = Math.max(0, Math.min(100, Number(canaryPercent) || 0))
  const digest = crypto.createHash('sha256').update(String(sessionId || '')).digest()
  const bucket = digest.readUInt32BE(0) % 100
  return bucket < percent ? 'B' : 'A'
}
