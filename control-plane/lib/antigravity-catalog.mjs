import { createPublicKey, verify } from 'node:crypto'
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
  return { checkedAt:record.checkedAt, modelsAt:record.checkedAt, quotaAt:record.checkedAt, stale:now - record.checkedAt >= 86400000,
    models:record.models.map(({id,label}) => ({id,label})),
    quota:record.quota.map(({label,buckets}) => ({label,buckets:buckets.map(({label,remaining,resetAt}) => ({label,remaining,resetAt}))})) }
}

async function readRootRecord(seat) {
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
      return JSON.parse(await file.readFile('utf8'))
    } finally { await file.close() }
  } catch { return null }
}

// Independent key and audience for display metadata. These observations are never accepted by
// the sign-in or engine qualification paths. Each approved seat has its own operator-pinned key.
export function verifyCatalogReadback(record, user, seat, message, now = Date.now()) {
  const base = catalogFor(record,user,seat,now)
  if (!base || !message || typeof message.body !== 'string' || typeof message.signature !== 'string' ||
      !/^[A-Za-z0-9_-]{1,40000}$/.test(message.body) || !/^[A-Za-z0-9_-]{86}$/.test(message.signature)) return null
  try {
    const bytes = Buffer.from(message.body,'base64url')
    const key = createPublicKey(record.readbackKey)
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null,bytes,key,Buffer.from(message.signature,'base64url'))) return null
    const data = JSON.parse(bytes.toString())
    if (data.aud !== 'h-seat-catalog-v1' || data.seat !== seat || !['usage','models'].includes(data.op) ||
        !Number.isSafeInteger(data.at) || data.at < record.checkedAt || data.at > now) return null
    const field = data.op === 'usage' ? 'quota' : 'models'
    const clean = catalogFor({...record,checkedAt:data.at,[field]:data.result},user,seat,now)
    return clean && {field,at:data.at,rows:clean[field]}
  } catch { return null }
}

function reportField(field) {
  return field === 'models' ? 'antigravityModelsObservation' : 'antigravityUsageObservation'
}

export async function readSeatCatalog(user, seat, load = readRootRecord) {
  const record = await load(seat)
  const result = catalogFor(record,user,seat)
  if (!result) return null
  for (const field of ['models','quota']) {
    const update = verifyCatalogReadback(record,user,seat,user[reportField(field)])
    if (update?.field === field) {
      result[field] = update.rows
      result[field+'At'] = update.at
      result.checkedAt = Math.max(result.checkedAt,update.at)
    }
  }
  result.stale = Date.now()-result.modelsAt >= 86400000
  return result
}

export async function acceptCatalogReadback(store,user,seat,body,load = readRootRecord) {
  const record = await load(seat)
  const latestUser = store.get(user.uid)
  const now = Date.now()
  const update = verifyCatalogReadback(record,latestUser,seat,body,now)
  if (!update || now-update.at > 300_000) return false
  const field = reportField(update.field)
  const previous = verifyCatalogReadback(record,latestUser,seat,latestUser[field],now)
  if (previous && previous.at > update.at) return false
  if (!previous || previous.at !== update.at || latestUser[field].signature !== body.signature) {
    await store.upsert(user.uid,{[field]:{body:body.body,signature:body.signature}})
  }
  return true
}
