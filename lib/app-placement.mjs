export function shouldUseAppPlacement(ctx, appPlacement) {
  return Boolean(ctx?.kind === 'user' && appPlacement?.enabled)
}

export function createAppPlacementLease({
  controlClient,
  appId,
  site,
  instanceId,
  ttlMs = 60_000,
  renewMs = 20_000,
  onLost = () => {},
  onLease = () => {},
  log = () => {},
} = {}) {
  let lease = null
  let timer = null
  let stopped = false
  let renewing = false

  async function lose(reason) {
    if (stopped) return
    stopped = true
    if (timer) clearInterval(timer)
    timer = null
    log('app placement lease lost', `site=${site}`, String(reason || 'unknown').slice(0, 160))
    await onLost(reason)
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
    onLease({ ...lease })
    timer = setInterval(() => void renew(), Math.max(5_000, Number(renewMs) || 20_000))
    timer.unref?.()
    return { ...lease }
  }

  async function stop() {
    if (timer) clearInterval(timer)
    timer = null
    stopped = true
    const current = lease
    lease = null
    if (!current?.leaseId) return
    await controlClient
      .releaseAppPlacement({ appId, leaseId: current.leaseId })
      .catch(() => {})
  }

  function snapshot() {
    return lease ? { ...lease, stopped } : null
  }

  return { start, renew, stop, snapshot }
}
