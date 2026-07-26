/**
 * h-control · P1.5 token-manager: keep every BYOS credential warm so the
 * execution plane always receives an access token with generous remaining
 * lifetime and sandboxed engines never trigger their own on-use refresh
 * (xAI rotation war prevention: the control plane is the ONLY refresher).
 *
 * Owner credentials are NOT in this vault and are never touched here.
 */
import { kimiRefresh, xaiRefresh } from './oauth.mjs'
import { markNeedRebind } from './person-subs.mjs'

const XAI_MARGIN_MS = 4 * 60 * 60 * 1000 // refresh when <4h left (~6h lifetime)

export function createTokenManager({ vault, store, log = () => {} }) {
  const status = {
    lastSweepAt: null,
    lastSweep: { checked: 0, refreshed: 0, errors: 0, revoked: 0 },
  }
  let running = false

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
            try {
              const next = await kimiRefresh(cred.kimi.refresh_token, cred.kimi.device_id)
              await vault.merge(uid, { kimi: { ...cred.kimi, ...next } })
              s.refreshed += 1
              log('token-manager kimi refreshed', uid)
            } catch (err) {
              if (err.revoked) {
                s.revoked += 1
                await markNeedRebind({ store, log }, uid, 'kimi')
                log('token-manager kimi revoked -> needRebind', uid)
              } else {
                s.errors += 1
                log('token-manager kimi error', uid, String(err.message || err).slice(0, 160))
              }
            }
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

  return { sweep, startLoop, status }
}
