import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import path from 'node:path'
import { validAgyTenantId } from './antigravity-tenant-id.mjs'

const root = '/etc/h-platform/antigravity/catalog'
const validId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value)
const validLabel = value => typeof value === 'string' && /^[\p{L}\p{N} ()._+&/-]{1,100}$/u.test(value)

// The report contains only the fields returned by the seat's fixed models and usage commands.
// It can describe a previous readback. It never grants execution or changes an engine.
export function catalogFor(record, user, seat, now = Date.now()) {
  const owner = user?.personId ? 'person:' + user.personId : 'agent:' + user?.uid + ':' + user?.appId
  if (!validAgyTenantId(seat) || !user?.active || record?.schema !== 1 || record.site !== 'dev198' ||
      record.seat !== seat || record.owner !== owner || record.accountStatus !== 'SUCCESS' ||
      !Number.isSafeInteger(record.checkedAt) || record.checkedAt <= 0 || record.checkedAt > now ||
      !Array.isArray(record.models) || !record.models.length || record.models.length > 200 ||
      !record.models.every(model => validId(model?.id) && validLabel(model.label)) ||
      new Set(record.models.map(m => m.id)).size !== record.models.length ||
      !Array.isArray(record.quota) || !record.quota.length || record.quota.length > 20) return null

  for (const g of record.quota) {
    if (!validLabel(g?.label) || !Array.isArray(g.buckets) || !g.buckets.length || g.buckets.length > 16) return null
    if (!g.buckets.every(b => validLabel(b?.label) && Number.isFinite(b.remaining) && b.remaining >= 0 &&
      b.remaining <= 1 && (b.resetAt === null || (Number.isSafeInteger(b.resetAt) && b.resetAt > 0)))) return null
  }
  return { checkedAt:record.checkedAt, stale:now - record.checkedAt >= 86400000,
    models:record.models.map(({id,label}) => ({id,label})),
    quota:record.quota.map(({label,buckets}) => ({label,buckets:buckets.map(({label,remaining,resetAt}) => ({label,remaining,resetAt}))})) }
}

export async function readSeatCatalog(user, seat) {
  if (!validAgyTenantId(seat)) return null
  try {
    for (let dir = root; dir !== '/'; dir = path.dirname(dir)) {
      const info = await lstat(dir)
      if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022) return null
    }
    const file = await open(path.join(root, seat + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || info.mode & 0o022 || info.size > 60000) return null
      return catalogFor(JSON.parse(await file.readFile('utf8')),user,seat)
    } finally { await file.close() }
  } catch { return null }
}
