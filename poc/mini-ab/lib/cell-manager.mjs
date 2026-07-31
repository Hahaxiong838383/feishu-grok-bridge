import crypto from 'node:crypto'

export const NATIVE_SUPPORTED_ISOLATION = Object.freeze(['no_shell', 'native_harness'])

export function isolationForPlan(plan = {}) {
  const capabilities = new Set(
    (plan.steps || []).flatMap((step) => [step.capability, ...(step.capabilities || [])]).filter(Boolean),
  )
  if (capabilities.has('untrusted_code')) {
    return { level: 'microvm', reason: 'untrusted_code', availableOnNativeMini: false }
  }
  if (capabilities.has('shell') || capabilities.has('user_skill')) {
    return { level: 'rootless_gvisor', reason: 'shell_or_user_skill', availableOnNativeMini: false }
  }
  const hasWrite = (plan.steps || []).some((step) => ['write', 'high'].includes(step.risk))
  return {
    level: hasWrite ? 'native_harness' : 'no_shell',
    reason: hasWrite ? 'structured_write' : 'structured_read',
    availableOnNativeMini: true,
  }
}

export function createCellManager({ now = () => Date.now() } = {}) {
  const leases = new Map()

  function acquire({ tenantId, taskId, sessionId, isolation }) {
    if (!isolation?.availableOnNativeMini || !NATIVE_SUPPORTED_ISOLATION.includes(isolation.level)) {
      return {
        status: 'isolation_unavailable',
        requiredIsolation: isolation?.level || 'unknown',
        safeFallback: 'queue_or_reject',
      }
    }
    const leaseId = crypto.randomUUID()
    const lease = {
      leaseId,
      tenantHash: crypto.createHash('sha256').update(String(tenantId)).digest('hex').slice(0, 16),
      taskId,
      sessionId,
      isolationLevel: isolation.level,
      acquiredAt: now(),
      heartbeatAt: now(),
      status: 'active',
    }
    leases.set(leaseId, lease)
    return { status: 'acquired', lease: { ...lease } }
  }

  function heartbeat(leaseId) {
    const lease = leases.get(leaseId)
    if (!lease || lease.status !== 'active') return false
    lease.heartbeatAt = now()
    return true
  }

  function release(leaseId, status = 'completed') {
    const lease = leases.get(leaseId)
    if (!lease) return false
    lease.status = status
    lease.releasedAt = now()
    return true
  }

  function snapshot() {
    const values = [...leases.values()]
    return {
      active: values.filter((lease) => lease.status === 'active').length,
      total: values.length,
      byIsolation: Object.fromEntries(
        NATIVE_SUPPORTED_ISOLATION.map((level) => [
          level,
          values.filter((lease) => lease.isolationLevel === level && lease.status === 'active').length,
        ]),
      ),
    }
  }

  return { acquire, heartbeat, release, snapshot }
}
