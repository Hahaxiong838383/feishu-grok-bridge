export function shouldUseAppPlacement(ctx, appPlacement) {
  return Boolean(ctx?.kind === 'user' && appPlacement?.enabled)
}

/**
 * App 级站点租约客户端。
 *
 * 不变量（整个多站点方案的地基）：**同一个 appId 任意时刻只有一个站点持有飞书长连接。**
 * 保证方式是「先拿到租约才连 WS，租约一丢立刻断 WS」，而租约的互斥在控制面做
 * （文件级串行 + leaseId/site/instanceId 三元校验，冲突返 409）。
 *
 * 重新申领（2026-07-31 事故驱动）：
 * 原实现里 `lose()` 会把 `stopped` 置 true 并清掉续约定时器，**之后再无任何动作** ——
 * 于是一次瞬时网络抖动（真机实录 12:32，出站几秒不通）就让 4 个 Bot 永久离线，
 * 网络恢复后也不会自己回来，只能人工重启 bridge。症状还很隐蔽：healthz 的 ok 变
 * false，但没有告警，Bot 就那么静静躺着。
 *
 * 现在 `lose()` 之后进入指数退避的重新申领循环，claim 成功才回调 `onRegained`
 * 让上层把 WS 拉起来。**安全性质不变**：claim 失败（含别的站点持有 → 控制面 409）
 * 就继续退避，绝不在没有租约的情况下连接。
 */
export function createAppPlacementLease({
  controlClient,
  appId,
  site,
  instanceId,
  ttlMs = 60_000,
  renewMs = 20_000,
  reclaimBaseMs = 5_000,
  reclaimMaxMs = 60_000,
  onLost = () => {},
  onLease = () => {},
  onRegained = () => {},
  log = () => {},
} = {}) {
  let lease = null
  let timer = null
  let reclaimTimer = null
  let stopped = false
  let renewing = false
  let reclaiming = false
  let lostSince = null

  function startRenewTimer() {
    if (timer) clearInterval(timer)
    timer = setInterval(() => void renew(), Math.max(5_000, Number(renewMs) || 20_000))
    timer.unref?.()
  }

  function clearReclaim() {
    if (reclaimTimer) clearTimeout(reclaimTimer)
    reclaimTimer = null
    reclaiming = false
  }

  /**
   * 退避重新申领。**只有 claim 成功才把 WS 交还给上层**，
   * 所以别的站点持有租约期间这里只会一直失败重试，不会造成双连接。
   */
  function scheduleReclaim() {
    if (stopped || reclaiming) return
    reclaiming = true
    let attempt = 0

    const tick = async () => {
      reclaimTimer = null
      if (stopped) return
      attempt += 1
      try {
        const result = await controlClient.claimAppPlacement({ appId, site, instanceId, ttlMs })
        if (result?.lease?.leaseId) {
          lease = result.lease
          const downMs = lostSince ? Date.now() - lostSince : 0
          lostSince = null
          reclaiming = false
          onLease({ ...lease })
          startRenewTimer()
          log('app placement lease reacquired', `site=${site}`, `attempts=${attempt}`, `down=${downMs}ms`)
          await onRegained({ ...lease })
          return
        }
      } catch (error) {
        // 409 = 别的站点持有（正常，等它释放）；其余多为网络问题。都只退避重试。
        const msg = String(error?.message || error).slice(0, 120)
        // 前几次每次都记，之后每 10 次记一次，避免刷屏又不至于彻底静默
        if (attempt <= 3 || attempt % 10 === 0) {
          log('app placement reclaim failed', `site=${site}`, `attempt=${attempt}`, msg)
        }
      }
      if (stopped) return
      const delay = Math.min(
        Math.max(1_000, Number(reclaimBaseMs) || 5_000) * 2 ** Math.min(attempt - 1, 6),
        Math.max(5_000, Number(reclaimMaxMs) || 60_000),
      )
      reclaimTimer = setTimeout(() => void tick(), delay)
      reclaimTimer.unref?.()
    }

    reclaimTimer = setTimeout(() => void tick(), Math.max(1_000, Number(reclaimBaseMs) || 5_000))
    reclaimTimer.unref?.()
  }

  async function lose(reason) {
    if (stopped || reclaiming) return
    if (timer) clearInterval(timer)
    timer = null
    lease = null
    lostSince = Date.now()
    log('app placement lease lost', `site=${site}`, String(reason || 'unknown').slice(0, 160))
    await onLost(reason)
    scheduleReclaim()
  }

  async function renew() {
    if (stopped || !lease || renewing) return false
    renewing = true
    try {
      const result = await controlClient.renewAppPlacement({
        appId,
        site,
        instanceId,
        leaseId: lease.leaseId,
        ttlMs,
      })
      if (!result?.lease?.leaseId) {
        await lose('renew rejected')
        return false
      }
      lease = result.lease
      onLease({ ...lease })
      return true
    } catch (error) {
      await lose(error?.message || error)
      return false
    } finally {
      renewing = false
    }
  }

  async function start() {
    if (!controlClient?.enabled) throw new Error('app placement requires control client')
    const result = await controlClient.claimAppPlacement({ appId, site, instanceId, ttlMs })
    if (!result?.lease?.leaseId) throw new Error('app placement claim returned no lease')
    lease = result.lease
    stopped = false
    clearReclaim()
    onLease({ ...lease })
    startRenewTimer()
    return { ...lease }
  }

  async function stop() {
    stopped = true
    if (timer) clearInterval(timer)
    timer = null
    clearReclaim()
    const current = lease
    lease = null
    lostSince = null
    if (!current?.leaseId) return
    await controlClient
      .releaseAppPlacement({ appId, leaseId: current.leaseId })
      .catch(() => {})
  }

  function snapshot() {
    return lease ? { ...lease, stopped } : null
  }

  /** 供健康页/巡检看：是否正在等待重新申领，以及已经掉线多久。 */
  function status() {
    return {
      hasLease: Boolean(lease),
      stopped,
      reclaiming,
      lostSinceMs: lostSince ? Date.now() - lostSince : 0,
    }
  }

  return { start, renew, stop, snapshot, status }
}
