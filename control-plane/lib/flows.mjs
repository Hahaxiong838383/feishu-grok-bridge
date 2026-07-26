/**
 * h-control · in-flight device-authorization flows.
 * One flow per (uid, provider) at a time; a background loop polls the vendor
 * token endpoint until done/expired/denied and lands tokens into the vault.
 */
import crypto from 'node:crypto'
import {
  kimiDevicePoll,
  kimiDeviceStart,
  newKimiDeviceId,
  xaiDevicePoll,
  xaiDeviceStart,
} from './oauth.mjs'
import { landSubState, vaultKeyFor } from './person-subs.mjs'

export function createFlows({ vault, store, log = () => {} }) {
  const flows = new Map() // id -> flow

  function sweep() {
    const cutoff = Date.now() - 30 * 60 * 1000
    for (const [id, f] of flows) {
      if (f.createdAt < cutoff) flows.delete(id)
    }
  }

  function findActive(uid, provider) {
    for (const f of flows.values()) {
      if (f.uid === uid && f.provider === provider && f.status === 'pending') return f
    }
    return null
  }

  async function start(uid, provider) {
    sweep()
    const existing = findActive(uid, provider)
    if (existing) return existing

    let device
    let deviceId = ''
    if (provider === 'xai') {
      device = await xaiDeviceStart()
    } else if (provider === 'kimi') {
      // Phase C1：凭据在 person 条目（有 personId 时），device_id 也在那
      const cred = await vault.read(vaultKeyFor(store.get(uid)) || uid)
      deviceId = cred?.kimi?.device_id || newKimiDeviceId()
      device = await kimiDeviceStart(deviceId)
    } else {
      throw new Error(`unknown provider ${provider}`)
    }

    const flow = {
      id: crypto.randomBytes(12).toString('base64url'),
      uid,
      provider,
      status: 'pending',
      error: '',
      userCode: device.userCode,
      verificationUri: device.verificationUri,
      verificationUriComplete: device.verificationUriComplete,
      createdAt: Date.now(),
      deadline: Date.now() + device.expiresInSec * 1000,
    }
    flows.set(flow.id, flow)
    void pollLoop(flow, device, deviceId)
    log('oauth flow start', provider, `uid=${uid}`, `flow=${flow.id}`)
    return flow
  }

  async function pollLoop(flow, device, deviceId) {
    let waitMs = device.intervalSec * 1000
    while (Date.now() < flow.deadline) {
      await new Promise((r) => setTimeout(r, waitMs))
      if (flow.status !== 'pending') return
      let tick
      try {
        tick =
          flow.provider === 'xai'
            ? await xaiDevicePoll(device.deviceCode)
            : await kimiDevicePoll(device.deviceCode, deviceId)
      } catch (err) {
        flow.status =
          String(err.message) === 'expired'
            ? 'expired'
            : String(err.message) === 'denied'
              ? 'denied'
              : 'error'
        flow.error = String(err.message || err).slice(0, 200)
        log('oauth flow end', flow.provider, `uid=${flow.uid}`, flow.status)
        return
      }
      if (tick.state === 'slow_down') {
        waitMs += 5000
        continue
      }
      if (tick.state === 'pending') continue
      if (tick.state === 'done') {
        try {
          // Phase C1：凭据落 person 条目、状态落 person.subs（孤账号回退 uid）
          // ——绑一次，同一个人的所有助手共用；同订阅永远只存一份 refresh。
          const vkey = vaultKeyFor(store.get(flow.uid)) || flow.uid
          if (flow.provider === 'xai') {
            await vault.merge(vkey, { xai: tick.tokens })
            await landSubState({ store }, flow.uid, 'xai', {
              bound: true,
              email: tick.tokens.email || '',
              boundAt: new Date().toISOString(),
              needRebind: false,
            })
          } else {
            await vault.merge(vkey, { kimi: tick.tokens })
            await landSubState({ store }, flow.uid, 'kimi', {
              bound: true,
              boundAt: new Date().toISOString(),
              needRebind: false,
            })
          }
          flow.status = 'done'
          log('oauth flow done', flow.provider, `uid=${flow.uid}`)
        } catch (err) {
          flow.status = 'error'
          flow.error = `store: ${String(err.message || err).slice(0, 160)}`
          log('oauth flow store error', flow.error)
        }
        return
      }
    }
    if (flow.status === 'pending') {
      flow.status = 'expired'
      log('oauth flow expired', flow.provider, `uid=${flow.uid}`)
    }
  }

  function get(id) {
    return flows.get(id) || null
  }

  function stats() {
    sweep()
    let pending = 0
    for (const f of flows.values()) if (f.status === 'pending') pending += 1
    return { total: flows.size, pending }
  }

  return { start, get, stats }
}
