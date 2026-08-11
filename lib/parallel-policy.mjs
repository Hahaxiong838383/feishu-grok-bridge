/**
 * 动态全局并发容量策略（2026-08-11 川哥拍板）：
 *   总名额 = 租户数 × perTenant，夹在 [perTenant, cap] 区间。
 *
 * 「每租户平均 N」是**总量公式**，不是 per-tenant 硬配额——名额分配交给
 * fair-capacity-scheduler 的加权公平（App→引擎→会话三维）：闲时一人可多占，
 * 忙时按已获服务量均衡，这正是「平均」的含义。
 *
 * countTenants 每次调用现数（App 热加载增删用户后下一次求值自动生效；
 * scheduler.acquire 每次都接受新容量，无需重启）。计数失败按 0 处理走下限，
 * 容量只会收缩到 perTenant，不会放大——fail-safe 方向是「少开」。
 */

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  const i = Math.floor(n)
  if (i < min || i > max) return fallback
  return i
}

export function createParallelPolicy({ perTenant = 3, cap = 30, countTenants } = {}) {
  const per = clampInt(perTenant, 1, 100, 3)
  const ceiling = clampInt(cap, 1, 1000, 30)
  const count = typeof countTenants === 'function' ? countTenants : () => 0

  function tenants() {
    try {
      const n = Number(count())
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
    } catch {
      return 0
    }
  }

  function effectiveFor(tenantCount) {
    return Math.min(ceiling, Math.max(per, tenantCount * per))
  }

  function effectiveMax() {
    return effectiveFor(tenants())
  }

  function snapshot() {
    const t = tenants()
    return { perTenant: per, cap: ceiling, tenants: t, effectiveMax: effectiveFor(t) }
  }

  return { effectiveMax, snapshot, perTenant: per, cap: ceiling }
}
