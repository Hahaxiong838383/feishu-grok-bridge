import crypto from 'node:crypto'
import fs from 'node:fs/promises'

import { atomicWriteJson, withFileMutationQueue } from './file-mutation-queue.mjs'

const DEFAULT_TTL_MS = 60_000
const MIN_TTL_MS = 15_000
const MAX_TTL_MS = 5 * 60_000

function clean(value) {
  return String(value || '').trim()
}

function validSite(site) {
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(site)
}

function boundedTtl(value) {
  const ttl = Number(value || DEFAULT_TTL_MS)
  return Math.max(MIN_TTL_MS, Math.min(MAX_TTL_MS, Number.isFinite(ttl) ? ttl : DEFAULT_TTL_MS))
}

export function createAppPlacementStore(file, { now = () => Date.now(), log = () => {} } = {}) {
  let state = { v: 1, leases: {} }

  async function load() {
    return withFileMutationQueue(file, async () => {
      try {
        const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
        state = {
          v: 1,
          leases: parsed?.leases && typeof parsed.leases === 'object' ? parsed.leases : {},
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      if (purgeExpiredUnlocked()) await saveUnlocked()
      return snapshot()
    })
  }

  async function saveUnlocked() {
    try {
      await atomicWriteJson(file, state, { mode: 0o600 })
      await fs.chmod(file, 0o600)
    } catch (error) {
      log('app placement save error', String(error?.message || error))
      throw error
    }
  }

  function normalize(input = {}) {
    const appId = clean(input.appId)
    const site = clean(input.site)
    const instanceId = clean(input.instanceId)
    if (!appId) throw new Error('appId required')
    if (!validSite(site)) throw new Error('invalid site')
    if (!instanceId || instanceId.length > 160) throw new Error('invalid instanceId')
    return { appId, site, instanceId }
  }

  function purgeExpiredUnlocked() {
    const t = now()
    let changed = false
    for (const [appId, lease] of Object.entries(state.leases)) {
      if (!lease?.expiresAt || Date.parse(lease.expiresAt) <= t) {
        delete state.leases[appId]
        changed = true
      }
    }
    return changed
  }

  async function purgeExpired() {
    return withFileMutationQueue(file, async () => {
      const changed = purgeExpiredUnlocked()
      if (changed) await saveUnlocked()
      return changed
    })
  }

  async function claim(input = {}) {
    const { appId, site, instanceId } = normalize(input)
    return withFileMutationQueue(file, async () => {
      purgeExpiredUnlocked()
      const current = state.leases[appId]
      if (current) {
        if (current.site !== site || current.instanceId !== instanceId) {
          return { ok: false, conflict: true, lease: { ...current } }
        }
        current.expiresAt = new Date(now() + boundedTtl(input.ttlMs)).toISOString()
        current.renewedAt = new Date(now()).toISOString()
        await saveUnlocked()
        return { ok: true, lease: { ...current }, reused: true }
      }
      const at = new Date(now()).toISOString()
      const lease = {
        leaseId: crypto.randomUUID(),
        appId,
        site,
        instanceId,
        acquiredAt: at,
        renewedAt: at,
        expiresAt: new Date(now() + boundedTtl(input.ttlMs)).toISOString(),
      }
      state.leases[appId] = lease
      await saveUnlocked()
      return { ok: true, lease: { ...lease }, reused: false }
    })
  }

  async function renew(input = {}) {
    const { appId, site, instanceId } = normalize(input)
    const leaseId = clean(input.leaseId)
    if (!leaseId) throw new Error('leaseId required')
    return withFileMutationQueue(file, async () => {
      purgeExpiredUnlocked()
      const current = state.leases[appId]
      if (
        !current ||
        current.leaseId !== leaseId ||
        current.site !== site ||
        current.instanceId !== instanceId
      ) {
        return { ok: false, lost: true }
      }
      current.renewedAt = new Date(now()).toISOString()
      current.expiresAt = new Date(now() + boundedTtl(input.ttlMs)).toISOString()
      await saveUnlocked()
      return { ok: true, lease: { ...current } }
    })
  }

  async function release({ appId, leaseId } = {}) {
    const id = clean(appId)
    const token = clean(leaseId)
    if (!id || !token) return { ok: false, released: false }
    return withFileMutationQueue(file, async () => {
      const current = state.leases[id]
      if (!current || current.leaseId !== token) return { ok: true, released: false }
      delete state.leases[id]
      await saveUnlocked()
      return { ok: true, released: true }
    })
  }

  function get(appId) {
    const lease = state.leases[clean(appId)]
    if (!lease || Date.parse(lease.expiresAt) <= now()) return null
    return { ...lease }
  }

  function snapshot() {
    return {
      v: 1,
      leases: Object.values(state.leases)
        .filter((lease) => Date.parse(lease.expiresAt) > now())
        .map((lease) => ({ ...lease })),
    }
  }

  return { load, claim, renew, release, get, snapshot, purgeExpired }
}
