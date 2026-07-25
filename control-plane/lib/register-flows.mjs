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
 * @param {Function} [o.onGranted] 授权成功后调用（**新建与增量授权两种模式都调**）：
 *   ({appId, mode, addonsRev}) => Promise<void>
 *   —— 记下"这个 Bot 已经授过哪一版 addons"，补授权判定全靠它。放在 onProvision
 *   之后调，保证新建模式下用户记录已经存在。
 */
export function createRegisterFlows({
  botStore,
  onProvision = null,
  onGranted = null,
  log = () => {},
}) {
  const flows = new Map() // id -> flow

  function sweep() {
    const cutoff = Date.now() - 30 * 60 * 1000
    for (const [id, f] of flows) if (f.createdAt < cutoff) flows.delete(id)
  }

  /**
   * @param {{appId?:string, addons?:object|null, appPreset?:object}} [opts]
   *   带 appId = **增量授权模式**：不新建 App，只给已有 App 加权限/事件，用户
   *   重扫确认 diff 即可（省掉「逐个进开发者后台发版审核」）。该模式下不跑
   *   onProvision —— 账号早就存在，再跑一遍等于重复开通。
   */
  async function start(brand = 'feishu', intent = null, opts = {}) {
    sweep()
    const begin = await registerBegin(brand, opts)
    const flow = {
      id: crypto.randomBytes(12).toString('base64url'),
      brand,
      mode: begin.mode, // 'create' | 'update'
      addonsRev: begin.addonsRev, // 本次实际请求的 addons 指纹
      targetAppId: String(opts.appId || ''),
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
    log(
      'register flow start',
      `flow=${flow.id}`,
      `brand=${brand}`,
      `mode=${flow.mode}`,
      `uid=${flow.intent?.uid || '-'}`,
      flow.targetAppId ? `target=${flow.targetAppId}` : '',
    )
    return flow
  }

  async function pollLoop(flow, deviceCode) {
    let waitMs = 5000
    while (Date.now() < flow.deadline) {
      await new Promise((r) => setTimeout(r, waitMs))
      if (flow.status !== 'pending') return
      let tick
      try {
        tick = await registerPoll(deviceCode, flow.brand, {
          allowMissingSecret: flow.mode === 'update',
        })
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
          // 增量授权模式：目标 App 必须与请求的一致，否则说明用户在落地页选错了
          // App —— 那就不是"加权限"而是"改了别人的配置"，必须拦住并让人看见。
          if (flow.mode === 'update' && flow.targetAppId && c.appId !== flow.targetAppId) {
            flow.status = 'error'
            flow.error = `扫码选中的 App(${c.appId}) 与待升级 App(${flow.targetAppId}) 不一致，已放弃`
            log('register upgrade mismatch', flow.id, flow.error)
            return
          }
          // 升级模式下平台可能不再下发 secret（未实测）→ 沿用已存的那份，
          // 不能把空 secret 覆盖进 store（那等于把用户的 Bot 弄哑）。
          let cred = c
          if (flow.mode === 'update' && !c.appSecret) {
            const existing = await botStore.getDecrypted(c.appId).catch(() => null)
            if (!existing?.appSecret) {
              flow.status = 'error'
              flow.error = '升级模式未下发 App Secret，且本地无已存凭据可用'
              return
            }
            cred = { ...c, appSecret: existing.appSecret }
            log('register upgrade reuse stored secret', c.appId)
          }
          const ok = await registerVerify(cred.appId, cred.appSecret, cred.brand)
          if (!ok) {
            flow.status = 'error'
            flow.error = '凭据验活失败（tenant_token code≠0）'
            return
          }
          await botStore.save(cred)
          flow.appId = cred.appId
          flow.openId = cred.openId || ''
          // 用户建 Bot 时起的名字 = 控制台显示名（免管理员手填）。拿不到不阻断。
          const prof = await fetchBotProfile(cred.appId, cred.appSecret, cred.brand)
          flow.botName = prof.ok ? prof.name : ''
          if (prof.ok) log('bot profile', cred.appId, prof.name)
          // 自动开通：建号 + 关联 Bot + 激活（失败不影响 Bot 已建成的事实，
          // 降级到「待关联 Bot」列表，页面会提示联系管理员）
          // 升级模式跳过：账号早就存在，再跑一遍等于重复开通。
          if (onProvision && flow.mode !== 'update') {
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
          // 记账"这个 Bot 已授过哪一版 addons"。放在 provision 之后：新建模式下
          // 用户记录是 onProvision 建的，早调会写到一个还不存在的账号上。
          // 失败不影响授权本身已经成功的事实 —— 最坏是下次多推一张补授权卡片。
          if (onGranted) {
            try {
              await onGranted({ appId: c.appId, mode: flow.mode, addonsRev: flow.addonsRev })
            } catch (err) {
              log('register onGranted error', flow.id, String(err.message || err).slice(0, 160))
            }
          }
          flow.status = 'done'
          log(
            'register flow done',
            flow.id,
            `appId=${c.appId}`,
            `rev=${flow.addonsRev}`,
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
