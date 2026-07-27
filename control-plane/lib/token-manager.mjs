/**
 * h-control · P1.5 token-manager: keep every BYOS credential warm so the
 * execution plane always receives an access token with generous remaining
 * lifetime and sandboxed engines never trigger their own on-use refresh
 * (xAI rotation war prevention: the control plane is the ONLY refresher).
 *
 * Owner credentials are NOT in this vault and are never touched here.
 */
import { kimiRefresh, xaiRefresh } from './oauth.mjs'
import { markNeedRebind, vaultKeyFor } from './person-subs.mjs'

const XAI_MARGIN_MS = 4 * 60 * 60 * 1000 // refresh when <4h left (~6h lifetime)
const KIMI_ON_DEMAND_MAX_AGE_MS = 2 * 60 * 1000

export function createTokenManager({
  vault,
  store,
  log = () => {},
  kimiRefreshFn = kimiRefresh,
}) {
  const status = {
    lastSweepAt: null,
    lastSweep: { checked: 0, refreshed: 0, errors: 0, revoked: 0 },
  }
  let running = false
  const kimiRefreshJobs = new Map()

  function xaiMsLeft(cred) {
    const t = Date.parse(cred?.expires_at || '')
    return Number.isFinite(t) ? t - Date.now() : -1
  }

  function kimiMsLeft(cred) {
    const t = Number(cred?.expires_at || 0) * 1000
    return t ? t - Date.now() : -1
  }

  function kimiMarginMs(cred) {
    const lifeMs = Number(cred?.expires_in || 0) * 1000
    return Math.max(30 * 60 * 1000, lifeMs / 2)
  }

  function kimiAgeMs(cred) {
    const t = Date.parse(cred?.obtained_at || '')
    return Number.isFinite(t) ? Date.now() - t : Infinity
  }

  async function refreshKimi(vaultKey, { force = false, reason = 'sweep' } = {}) {
    if (kimiRefreshJobs.has(vaultKey)) return kimiRefreshJobs.get(vaultKey)
    const job = (async () => {
      const cred = await vault.read(vaultKey)
      if (!cred?.kimi?.refresh_token) return { checked: false, refreshed: false }
      const shouldRefresh =
        force ||
        kimiMsLeft(cred.kimi) < kimiMarginMs(cred.kimi) ||
        kimiAgeMs(cred.kimi) >= KIMI_ON_DEMAND_MAX_AGE_MS
      if (!shouldRefresh) return { checked: true, refreshed: false }
      try {
        const next = await kimiRefreshFn(cred.kimi.refresh_token, cred.kimi.device_id)
        await vault.merge(vaultKey, { kimi: { ...cred.kimi, ...next } })
        log('token-manager kimi refreshed', vaultKey, reason)
        return { checked: true, refreshed: true }
      } catch (err) {
        if (err.revoked) {
          await markNeedRebind({ store, log }, vaultKey, 'kimi')
          log('token-manager kimi revoked -> needRebind', vaultKey)
          return { checked: true, refreshed: false, revoked: true, error: err }
        }
        log('token-manager kimi error', vaultKey, String(err.message || err).slice(0, 160))
        return { checked: true, refreshed: false, error: err }
      }
    })().finally(() => {
      kimiRefreshJobs.delete(vaultKey)
    })
    kimiRefreshJobs.set(vaultKey, job)
    return job
  }

  async function ensureFreshKimi(user) {
    const vaultKey = vaultKeyFor(user)
    const cred = await vault.read(vaultKey)
    if (!cred?.kimi?.refresh_token) return { checked: false, refreshed: false }
    const force =
      kimiAgeMs(cred.kimi) >= KIMI_ON_DEMAND_MAX_AGE_MS ||
      kimiMsLeft(cred.kimi) <= 0
    if (!force) return { checked: true, refreshed: false }
    return refreshKimi(vaultKey, { force: true, reason: 'on-demand' })
  }

  async function sweep() {
    if (running) return status.lastSweep
    running = true
    const s = { checked: 0, refreshed: 0, errors: 0, revoked: 0 }
    try {
      for (const uid of await vault.list()) {
        let cred
        try {
          cred = await vault.read(uid)
        } catch (err) {
          s.errors += 1
          log('token-manager read error', uid, String(err.message || err).slice(0, 120))
          continue
        }
        if (!cred) continue

        if (cred.xai?.refresh) {
          s.checked += 1
          if (xaiMsLeft(cred.xai) < XAI_MARGIN_MS) {
            try {
              const next = await xaiRefresh(cred.xai.refresh)
              await vault.merge(uid, {
                xai: { ...cred.xai, ...next, email: next.email || cred.xai.email, user_id: next.user_id || cred.xai.user_id },
              })
              s.refreshed += 1
              log('token-manager xai refreshed', uid)
            } catch (err) {
              if (err.revoked) {
                s.revoked += 1
                // Phase C1：vault.list() 的键可能是 personId——直接 upsert 会
                // 造出 uid=personId 的幽灵用户，走分派函数落对地方。
                await markNeedRebind({ store, log }, uid, 'xai')
                log('token-manager xai revoked -> needRebind', uid)
              } else {
                s.errors += 1
                log('token-manager xai error', uid, String(err.message || err).slice(0, 160))
              }
            }
          }
        }

        if (cred.kimi?.refresh_token) {
          s.checked += 1
          if (kimiMsLeft(cred.kimi) < kimiMarginMs(cred.kimi)) {
            const result = await refreshKimi(uid)
            if (result.refreshed) s.refreshed += 1
            else if (result.revoked) s.revoked += 1
            else if (result.error) s.errors += 1
          }
        }
      }
    } finally {
      running = false
      status.lastSweepAt = new Date().toISOString()
      status.lastSweep = s
    }
    return s
  }

  function startLoop({ intervalMs = 20 * 60 * 1000, initialDelayMs = 30_000 } = {}) {
    setTimeout(() => {
      void sweep()
    }, initialDelayMs).unref?.()
    const timer = setInterval(() => {
      void sweep()
    }, intervalMs)
    timer.unref?.()
    return timer
  }

  return { ensureFreshKimi, sweep, startLoop, status }
}
