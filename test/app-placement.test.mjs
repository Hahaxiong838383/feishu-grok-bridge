import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppPlacementLease, shouldUseAppPlacement } from '../lib/app-placement.mjs'

test('cross-site placement applies only to user apps; owner remains local-lock only', () => {
  const placement = { enabled: true }
  assert.equal(shouldUseAppPlacement({ kind: 'user' }, placement), true)
  assert.equal(shouldUseAppPlacement({ kind: 'owner' }, placement), false)
  assert.equal(shouldUseAppPlacement({ kind: 'user' }, { enabled: false }), false)
})

test('client lease closes on rejected renewal and releases on stop', async () => {
  const calls = []
  let lost = ''
  const controlClient = {
    enabled: true,
    async claimAppPlacement(body) {
      calls.push(['claim', body])
      return { ok: true, lease: { leaseId: 'lease-1', expiresAt: '2099-01-01T00:00:00Z' } }
    },
    async renewAppPlacement(body) {
      calls.push(['renew', body])
      return { ok: false }
    },
    async releaseAppPlacement(body) {
      calls.push(['release', body])
      return { ok: true }
    },
  }
  const guard = createAppPlacementLease({
    controlClient,
    appId: 'cli_test',
    site: 'mini',
    instanceId: 'mini:1',
    renewMs: 60_000,
    onLost: async (reason) => {
      lost = String(reason)
    },
  })
  await guard.start()
  assert.equal(guard.snapshot().leaseId, 'lease-1')
  assert.equal(await guard.renew(), false)
  assert.match(lost, /renew rejected/)
  await guard.stop()
  assert.equal(calls[0][0], 'claim')
})

test('client lease publishes refreshed expiry for health reporting', async () => {
  const observed = []
  let renewCount = 0
  const controlClient = {
    enabled: true,
    async claimAppPlacement() {
      return { ok: true, lease: { leaseId: 'lease-health', expiresAt: '2026-07-31T03:00:00Z' } }
    },
    async renewAppPlacement() {
      renewCount += 1
      return {
        ok: true,
        lease: { leaseId: 'lease-health', expiresAt: `2026-07-31T03:00:0${renewCount}Z` },
      }
    },
    async releaseAppPlacement() {
      return { ok: true }
    },
  }
  const guard = createAppPlacementLease({
    controlClient,
    appId: 'cli_health',
    site: 'mini',
    instanceId: 'mini:health',
    renewMs: 60_000,
    onLease: (lease) => observed.push(lease.expiresAt),
  })
  await guard.start()
  assert.equal(await guard.renew(), true)
  assert.deepEqual(observed, ['2026-07-31T03:00:00Z', '2026-07-31T03:00:01Z'])
  await guard.stop()
})

// ── 续租失败的分类（2026-08-07 事故驱动）──────────────────────────────
// 那天 dev198 到控制面的出站断了 213 秒，renew() 的 catch 把「网络不通」和
// 「控制面说你没租约了」当成同一件事，第一次失败（T+20s）就 lose()，
// 于是 11 个租户的飞书长连接全被拆掉重建，用户侧看到「目标回调服务当前未在线」。
// 而那时 TTL 还有 40 秒没用完，且别的站点同样够不到控制面、抢不走。
function transportError(message = 'fetch failed') {
  // 传输层失败：fetch 自己抛，没有 status（见 lib/control-client.mjs 的 call()）
  return new Error(message)
}
function answeredError(status, message) {
  // 控制面答复过：call() 抛的错带 status
  const err = new Error(message || `control /internal/app-placement/renew: HTTP ${status}`)
  err.status = status
  return err
}
function graceHarness({ renewImpl, ttlMs = 60_000 } = {}) {
  const events = []
  let clock = 1_000_000
  const controlClient = {
    enabled: true,
    async claimAppPlacement() {
      return { ok: true, lease: { leaseId: 'lease-grace', expiresAt: '2099-01-01T00:00:00Z' } }
    },
    renewAppPlacement: renewImpl,
    async releaseAppPlacement() {
      return { ok: true }
    },
  }
  const guard = createAppPlacementLease({
    controlClient,
    appId: 'cli_grace',
    site: 'dev198',
    instanceId: 'dev198:1',
    ttlMs,
    renewMs: 20_000,
    renewGraceMarginMs: 5_000,
    now: () => clock,
    onLost: (reason) => events.push(String(reason)),
  })
  return { guard, events, advance: (ms) => { clock += ms } }
}

test('传输层失败且 TTL 未到期：保持租约，不拆长连接', async () => {
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => { throw transportError() },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  advance(20_000)
  assert.equal(await guard.renew(), false)
  // 两次续租都没打通，但 60s TTL 还没走完 → 绝不能触发 onLost
  assert.deepEqual(events, [])
  assert.equal(guard.snapshot()?.leaseId, 'lease-grace')
  assert.equal(guard.status().hasLease, true)
  assert.equal(guard.status().renewFailures, 2)
  assert.ok(guard.status().graceRemainingMs > 0, '宽限应还有余量')
  await guard.stop()
})

test('传输层失败超过 TTL 宽限：仍然放弃租约（不能无限期裸奔）', async () => {
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => { throw transportError() },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  assert.deepEqual(events, [])
  // 越过 ttlMs - graceMarginMs = 55s
  advance(40_000)
  assert.equal(await guard.renew(), false)
  assert.equal(events.length, 1)
  assert.match(events[0], /unreachable/)
  assert.equal(guard.status().hasLease, false)
  assert.equal(guard.status().graceRemainingMs, 0)
  await guard.stop()
})

test('控制面答复过就是权威结论：409 在宽限期内也必须立刻放弃', async () => {
  // 这是整个多站点方案的地基不变量：同一 appId 任意时刻只有一个站点持长连接。
  // 409 = 别的站点已经持有 —— 此时"网络不通所以先保持"的理由不成立，
  // 继续持有会造成双连接。宽限只对"根本没连上"放行。
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => { throw answeredError(409) },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  assert.equal(events.length, 1, '409 必须立刻 lose，不得进宽限')
  assert.match(events[0], /409/)
  assert.equal(guard.status().hasLease, false)
  await guard.stop()
})

test('控制面 5xx 同样算答复过，不进宽限', async () => {
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => { throw answeredError(503) },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  assert.equal(events.length, 1)
  await guard.stop()
})

test('网络恢复后清零失败计数，全程一次 onLost 都没有', async () => {
  let fail = true
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => {
      if (fail) throw transportError()
      return { ok: true, lease: { leaseId: 'lease-grace', expiresAt: '2099-01-01T00:00:01Z' } }
    },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  assert.equal(guard.status().renewFailures, 1)
  fail = false
  advance(20_000)
  assert.equal(await guard.renew(), true)
  assert.equal(guard.status().renewFailures, 0)
  assert.deepEqual(events, [], '整个抖动窗口内不应有任何 onLost')
  // 续租成功后宽限窗口应重新从满额起算
  assert.ok(guard.status().graceRemainingMs >= 54_000, '宽限应已重置')
  await guard.stop()
})

test('renew rejected（答复了但没给租约）行为不变：立刻放弃', async () => {
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => { return { ok: false } },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  assert.equal(events.length, 1)
  assert.match(events[0], /renew rejected/)
  await guard.stop()
})
