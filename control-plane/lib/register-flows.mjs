/**
 * H 平台 · 在途注册流（控制面）。start → begin 拿 qrUrl → 后台轮询 poll →
 * approved 则 verify 验活 + 存 bot-store。一次一个活跃 flow per register-token。
 */
import crypto from 'node:crypto'
import { registerBegin, registerPoll, registerVerify } from './feishu-register.mjs'

export function createRegisterFlows({ botStore, log = () => {} }) {
  const flows = new Map() // id -> flow

  function sweep() {
    const cutoff = Date.now() - 30 * 60 * 1000
    for (const [id, f] of flows) if (f.createdAt < cutoff) flows.delete(id)
  }

  async function start(brand = 'feishu') {
    sweep()
    const begin = await registerBegin(brand)
    const flow = {
      id: crypto.randomBytes(12).toString('base64url'),
      brand,
      status: 'pending',
      error: '',
      qrUrl: begin.qrUrl,
      appId: '',
      openId: '',
      createdAt: Date.now(),
      deadline: Date.now() + begin.expiresInSec * 1000,
    }
    flows.set(flow.id, flow)
    void pollLoop(flow, begin.deviceCode)
    log('register flow start', `flow=${flow.id}`, `brand=${brand}`)
    return flow
  }

  async function pollLoop(flow, deviceCode) {
    let waitMs = 5000
    while (Date.now() < flow.deadline) {
      await new Promise((r) => setTimeout(r, waitMs))
      if (flow.status !== 'pending') return
      let tick
      try {
        tick = await registerPoll(deviceCode, flow.brand)
      } catch (err) {
        flow.status = 'error'
        flow.error = String(err.message || err).slice(0, 200)
        log('register flow error', flow.id, flow.error)
        return
      }
      if (tick.state === 'slow_down') {
        waitMs += 5000
        continue
      }
      if (tick.state === 'pending') continue
      if (tick.state === 'expired') {
        flow.status = 'expired'
        return
      }
      if (tick.state === 'denied') {
        flow.status = 'denied'
        return
      }
      if (tick.state === 'approved') {
        const c = tick.credential
        try {
          const ok = await registerVerify(c.appId, c.appSecret, c.brand)
          if (!ok) {
            flow.status = 'error'
            flow.error = '凭据验活失败（tenant_token code≠0）'
            return
          }
          await botStore.save(c)
          flow.appId = c.appId
          flow.openId = c.openId || ''
          flow.status = 'done'
          log('register flow done', flow.id, `appId=${c.appId}`)
        } catch (err) {
          flow.status = 'error'
          flow.error = `store: ${String(err.message || err).slice(0, 160)}`
          log('register flow store error', flow.error)
        }
        return
      }
    }
    if (flow.status === 'pending') flow.status = 'expired'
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
