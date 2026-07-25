/**
 * H 平台 · 在途注册流（控制面）。start → begin 拿 qrUrl → 后台轮询 poll →
 * approved 则 verify 验活 + 存 bot-store。一次一个活跃 flow per register-token。
 */
import crypto from 'node:crypto'
import { fetchBotProfile, registerBegin, registerPoll, registerVerify } from './feishu-register.mjs'

/**
 * @param {object} o
 * @param {Function} [o.onProvision] 注册成功且 token 带开通意图时调用：
 *   ({uid, engine, org, appId, openId}) => Promise<{ok, error?}>
 *   —— 建号 + 关联 Bot + 激活一步到位，管理员零手工。
 */
export function createRegisterFlows({ botStore, onProvision = null, log = () => {} }) {
  const flows = new Map() // id -> flow

  function sweep() {
    const cutoff = Date.now() - 30 * 60 * 1000
    for (const [id, f] of flows) if (f.createdAt < cutoff) flows.delete(id)
  }

  async function start(brand = 'feishu', intent = null) {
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
      // 开通意图（来自注册链接 token）：有 uid 就自动建号+关联+激活
      intent: intent ? { ...intent } : null,
      uid: '', // 开通成功后由 onProvision 回填（通用链接时才知道最终账号名）
      botName: '',
      provisioned: false,
      provisionError: '',
      createdAt: Date.now(),
      deadline: Date.now() + begin.expiresInSec * 1000,
    }
    flows.set(flow.id, flow)
    void pollLoop(flow, begin.deviceCode)
    log('register flow start', `flow=${flow.id}`, `brand=${brand}`, `uid=${flow.intent?.uid || '-'}`)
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
          // 用户建 Bot 时起的名字 = 控制台显示名（免管理员手填）。拿不到不阻断。
          const prof = await fetchBotProfile(c.appId, c.appSecret, c.brand)
          flow.botName = prof.ok ? prof.name : ''
          if (prof.ok) log('bot profile', c.appId, prof.name)
          // 自动开通：建号 + 关联 Bot + 激活（失败不影响 Bot 已建成的事实，
          // 降级到「待关联 Bot」列表，页面会提示联系管理员）
          if (onProvision) {
            try {
              const r = await onProvision({
                // 通用链接没有预分配 uid → 交给 onProvision 按飞书身份派生
                uid: flow.intent?.uid || '',
                name: flow.botName || '',
                engine: flow.intent?.engine || 'grok',
                org: flow.intent?.org || '',
                appId: c.appId,
                openId: c.openId || '',
              })
              flow.provisioned = Boolean(r?.ok)
              if (r?.uid) flow.uid = r.uid
              if (!r?.ok) flow.provisionError = String(r?.error || '自动开通失败')
            } catch (err) {
              flow.provisionError = String(err.message || err).slice(0, 160)
              log('register provision error', flow.id, flow.provisionError)
            }
          }
          flow.status = 'done'
          log(
            'register flow done',
            flow.id,
            `appId=${c.appId}`,
            `provisioned=${flow.provisioned}`,
            flow.provisionError || '',
          )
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
