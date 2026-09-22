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
 *
 * 续租失败的分类（2026-08-07 事故驱动）：
 * 那天 dev198 到控制面的出站断了 213 秒，`renew()` 的 catch 把「网络不通」和
 * 「控制面说你没租约了」当成同一件事——第一次失败（T+20s）就 `lose()`，
 * 11 个租户的飞书长连接全被拆掉重建，用户侧看到「目标回调服务当前未在线」。
 * 可那时 TTL 还有 40 秒没走完，**而且别的站点同样够不到控制面、抢不走**。
 *
 * 现在只对「根本没连上」放宽限：**控制面答复过**（错误带 status，含 409/5xx）依旧
 * 立刻放弃——那是权威结论，继续持有会造成双连接，破坏上面那条地基不变量。
 * 宽限的边界就是租约自己的 TTL（减一点余量抗时钟/RTT 偏差）：TTL 一到，
 * 控制面就允许别人 claim，我们必须在那之前收手。这个 60 秒窗口本来就存在，
 * 以前只是没用上。
 *
 * 第三版（2026-09-22 事故驱动，川哥拍板「续期失败时保持服务，只有确认租约被别的
 * 站点拿走才断」）：
 * 那天公司出口到控制面 443 被挡了 9 分钟（22/80 端口和 ping 都通，只封 443），
 * 续租在宽限内一直失败，09:55:03 按 TTL 放弃、拆掉 17 个租户的长连接——**27 秒后**
 * 网络就恢复了。没有任何站点在那 9 分钟里拿走租约（Mini 早已下线），断开纯属自伤。
 * 上一版「TTL 一到必须收手」的前提是「别的站点可能已经 claim」，但对**连不上控制面**
 * 这种情况，把长连接拆掉并不能阻止别站连接（它连不连取决于它自己），只是让本站白白
 * 下线。所以：
 * - 传输层失败（没连上 / 超时 / 5xx 网关错）：**无限期保持服务**，每 renewMs 继续试。
 * - 控制面明确答复「别站持有 / 分配已变」（409 held / another site / assignment changed）：
 *   这才是别站接管的证据，立刻放弃 → 拆 WS → 退避重新申领（原机制不变）。
 * - 控制面答复「你的租约没了」（409 lease lost，或 renew rejected）但没说别人拿走：
 *   **先原地 claim**。claim 成功 = 换新租约、长连接一动不动；claim 被明确拒绝才放弃；
 *   claim 也连不上就继续保持、下一 tick 再来。
 * 5xx 归到「连不上」一类：那是控制面/网关自己的故障，不是「别人持有」的证据。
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
  // 宽限的安全余量：我们记的是「本地收到成功应答的时刻」，比控制面真正写下
  // 租约的时刻晚一点（RTT），所以本地算出来的到期会偏晚。留一截别踩线。
  renewGraceMarginMs = 5_000,
  now = () => Date.now(),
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
  // 最后一次**成功**拿到/续上租约的本地时刻。宽限从这里起算：
  // 关心的是「距上次成功过了多久」，这是本地时钟能准确测的量；
  // 拿控制面返回的绝对时刻反而会把两台机器的时钟偏差算进来。
  let lastRenewOkAt = 0
  let renewFailures = 0
  // 控制面连不上的起点（本地时钟）；连上一次就清零。给 healthz/巡检看「断了多久」。
  let unreachableSince = null

  function markRenewOk() {
    lastRenewOkAt = now()
    renewFailures = 0
    unreachableSince = null
  }

  /**
   * 续租/申领失败的分类（第三版策略的判据，见文件头）：
   *   unreachable     —— fetch 自己抛（没 status）或 5xx：控制面/链路故障，不是别站持有的证据
   *   held_elsewhere  —— 409 且文案说别站持有 / 分配已变：权威结论，必须放弃
   *   lease_lost      —— 409 'app lease lost' / 其他 4xx：我们的租约没了，但没说别人拿走 → 先原地 claim
   */
  function classifyFailure(error) {
    const status = Number(error?.status)
    if (!Number.isFinite(status) || status >= 500) return 'unreachable'
    const msg = String(error?.message || error || '')
    if (status === 409 && /another site|assignment changed|lease held/i.test(msg)) return 'held_elsewhere'
    return 'lease_lost'
  }

  /** 还能靠现有租约硬撑到什么时候。超过它就必须放弃。 */
  function graceDeadline() {
    if (!lastRenewOkAt) return 0
    return lastRenewOkAt + Math.max(0, Number(ttlMs) - Math.max(0, Number(renewGraceMarginMs)))
  }

  function graceRemainingMs() {
    if (!lease) return 0
    return Math.max(0, graceDeadline() - now())
  }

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
          markRenewOk()
          const downMs = lostSince ? now() - lostSince : 0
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
    lostSince = now()
    log('app placement lease lost', `site=${site}`, String(reason || 'unknown').slice(0, 160))
    await onLost(reason)
    scheduleReclaim()
  }

  /**
   * 原地重新申领（不拆长连接）。成功 → 换新租约；控制面明确拒绝（409 held / 404 等）→ 放弃；
   * 连不上 → 保持服务，下一 tick 由 renew 再来。
   */
  async function reclaimInPlace(reason) {
    try {
      const result = await controlClient.claimAppPlacement({ appId, site, instanceId, ttlMs })
      if (result?.lease?.leaseId) {
        lease = result.lease
        markRenewOk()
        onLease({ ...lease })
        log('app placement lease re-claimed in place — 长连接不动', `site=${site}`, String(reason || '').slice(0, 100))
        return true
      }
      await lose(`claim returned no lease after: ${String(reason || '').slice(0, 80)}`)
      return false
    } catch (error) {
      if (classifyFailure(error) === 'unreachable') {
        if (!unreachableSince) unreachableSince = now()
        log('app placement in-place claim unreachable — 保持服务', `site=${site}`, String(error?.message || error).slice(0, 100))
        return false
      }
      await lose(error?.message || error)
      return false
    }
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
        // 答复了但没给租约：租约没了，但没人说别站拿走 → 先原地 claim（第三版策略）
        return await reclaimInPlace('renew rejected')
      }
      lease = result.lease
      markRenewOk()
      onLease({ ...lease })
      return true
    } catch (error) {
      renewFailures += 1
      const kind = classifyFailure(error)
      if (kind === 'unreachable') {
        // 第三版策略：连不上控制面**不视为租约丢失**，无限期保持服务。
        // 2026-09-22 真机：按 TTL 断开 17 个 Bot 后 27 秒网络就恢复了，白白下线。
        if (!unreachableSince) unreachableSince = now()
        if (renewFailures <= 3 || renewFailures % 15 === 0) {
          log(
            'app placement renew unreachable — 保持服务（不按 TTL 断开）',
            `site=${site}`,
            `failures=${renewFailures}`,
            `downMs=${now() - unreachableSince}`,
            `ttlLeftMs=${graceRemainingMs()}`,
            String(error?.message || error).slice(0, 120),
          )
        }
        return false
      }
      if (kind === 'held_elsewhere') {
        // 别站持有 / 分配已变：权威结论，继续持有会造成双连接，立刻放弃
        await lose(error?.message || error)
        return false
      }
      // lease_lost：我们的租约过期了，但没人说别站拿走 → 原地 claim，能拿回来就不拆线
      return await reclaimInPlace(String(error?.message || error).slice(0, 100))
    } finally {
      renewing = false
    }
  }

  async function start() {
    if (!controlClient?.enabled) throw new Error('app placement requires control client')
    const result = await controlClient.claimAppPlacement({ appId, site, instanceId, ttlMs })
    if (!result?.lease?.leaseId) throw new Error('app placement claim returned no lease')
    lease = result.lease
    markRenewOk()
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
      lostSinceMs: lostSince ? now() - lostSince : 0,
      // 让 healthz 能看见「续租在失败但还在宽限内」这个中间态——
      // 以前这个状态根本不存在（第一次失败就掉线了），现在它可能持续近一分钟
      renewFailures,
      graceRemainingMs: graceRemainingMs(),
      // 第三版策略：连不上控制面时租约照旧保持，这个字段告诉健康页/巡检「断了多久」
      unreachableMs: unreachableSince ? now() - unreachableSince : 0,
    }
  }

  return { start, renew, stop, snapshot, status }
}
