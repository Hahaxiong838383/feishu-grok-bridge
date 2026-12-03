import { validAgyTenantId } from './antigravity-tenant-id.mjs'

function buildLoginSeats(store, config, allowlist) {
  const seats = new Map()
  const ids = new Set()
  const allowed = allowlist === undefined ? null : new Set(allowlist.split(',').map(value => value.trim()).filter(Boolean))
  let registrations
  try { registrations = config ? JSON.parse(config) : [] } catch { registrations = null }
  if (!Array.isArray(registrations)) throw new Error('invalid Antigravity login seat registry')
  for (const record of registrations) {
    if (!record || record.site !== 'dev198' || !validAgyTenantId(record.seat) ||
        typeof record.owner !== 'string' || ids.has(record.seat) || seats.has(record.owner))
      throw new Error('invalid or duplicate Antigravity login seat')
    const personal = /^person:p-[0-9a-f]{12}$/.test(record.owner)
    const isolated = record.owner.startsWith('agent:') && validAgyTenantId(record.owner.slice(6))
    if (!(personal && Object.keys(record).sort().join(',') === 'owner,seat,site' ||
          isolated && Object.keys(record).sort().join(',') === 'appId,owner,seat,site' && typeof record.appId === 'string' && /^cli_[a-zA-Z0-9]+$/.test(record.appId)))
      throw new Error('invalid Antigravity login seat owner')
    ids.add(record.seat)
    seats.set(record.owner, record)
  }
  return user => {
    if (!validAgyTenantId(user?.uid) || user.active !== true || !user.appId ||
        (user.executionSite || 'dev198') !== 'dev198' || (allowed && !allowed.has(user.uid))) return null
    if (user.personId) {
      const person = store.personOf(user.uid)
      if (!person || person.personId !== user.personId) return null
      return seats.get('person:' + person.personId)?.seat || null
    }
    const record = seats.get('agent:' + user.uid)
    return record && record.appId === user.appId ? record.seat : null
  }
}

export function createAgyLoginSeats(store, config = '', allowlist, log = () => {}) {
  try { return buildLoginSeats(store, config, allowlist) } catch {
    log('Antigravity login disabled: invalid or conflicting seat registrations')
    return () => null
  }
}
