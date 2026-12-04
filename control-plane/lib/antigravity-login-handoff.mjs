import { open, lstat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { createPublicKey, verify } from 'node:crypto'
import path from 'node:path'
import { validAgyTenantId } from './antigravity-tenant-id.mjs'

export const handoffAudience = 'h:antigravity:direct-native-login:v1'
const receiptRoot = '/etc/h-platform/antigravity/direct-login'
const maxAgeMs = 300_000
const entryPaths = ['/login', '/settings/agents?agent=antigravity']

export async function readHandoffReceipt(seat) {
  if (!validAgyTenantId(seat)) return null
  for (let dir = receiptRoot; dir !== '/'; dir = path.dirname(dir)) {
    const info = await lstat(dir)
    if (!info.isDirectory() || info.uid !== 0 || (info.mode & 0o022)) return null
  }
  const handle = await open(path.join(receiptRoot, seat + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.uid !== 0 || info.mode & 0o022 || info.size > 4096) return null
    return JSON.parse(await handle.readFile('utf8'))
  } finally { await handle.close() }
}

export function createLoginHandoff(registrations, controlOrigin, readReceipt = readHandoffReceipt, now = Date.now) {
  const seats = new Map()
  const hosts = new Set()
  const keyIds = new Set()
  try {
    const controlHost = new URL(controlOrigin).hostname
    const rows = JSON.parse(registrations || '[]')
    if (!Array.isArray(rows)) throw new Error()
    for (const row of rows) {
      const { seat, url, publicKey } = row
      const target = new URL(url)
      const host = target.hostname
      const authority = target.port === '8443' ? host + ':8443' : host
      const key = createPublicKey(publicKey)
      const keyId = key.export({ format: 'der', type: 'spki' }).toString('base64')
      if (!validAgyTenantId(seat) || seats.has(seat) || hosts.has(host) || keyIds.has(keyId) ||
          key.asymmetricKeyType !== 'ed25519' || !publicKey.startsWith('-----BEGIN PUBLIC KEY-----') ||
          host === controlHost || host.endsWith('.' + controlHost) || controlHost.endsWith('.' + host) ||
          !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
          /\.(?:localhost|local|internal)$/.test(host) || !entryPaths.some(entry => url === 'https://' + authority + entry)) throw new Error()
      seats.set(seat, { url, key })
      hosts.add(host)
      keyIds.add(keyId)
    }
  } catch { return async () => null }
  return async (user, seat) => {
    const registration = seats.get(seat)
    if (!user || !registration) return null
    const owner = user.personId ? 'person:' + user.personId : 'agent:' + user.uid + ':' + user.appId
    try {
      const { payload, signature } = await readReceipt(seat)
      if (typeof payload !== 'string' || Buffer.byteLength(payload) > 2048 || typeof signature !== 'string' ||
          !/^[a-zA-Z0-9_-]{86}$/.test(signature) ||
          !verify(null, Buffer.from(payload), registration.key, Buffer.from(signature, 'base64url'))) return null
      const proof = JSON.parse(payload)
      const time = now()
      if (proof.aud !== handoffAudience || proof.site !== 'dev198' || proof.seat !== seat || proof.owner !== owner ||
          proof.url !== registration.url || !Number.isSafeInteger(proof.checkedAt) || proof.checkedAt > time ||
          time - proof.checkedAt >= maxAgeMs || proof.ownerStatus !== 200 ||
          ![401, 403].includes(proof.anonymousStatus) || ![401, 403].includes(proof.foreignStatus)) return null
      return registration.url
    } catch { return null }
  }
}
