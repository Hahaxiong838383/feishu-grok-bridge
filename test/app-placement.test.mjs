import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppPlacementLease, shouldUseAppPlacement } from '../lib/app-placement.mjs'

test('cross-site placement applies only to user apps; owner remains local-lock only', () => {
  const placement = { enabled: true }
  assert.equal(shouldUseAppPlacement({ kind: 'user' }, placement), true)
  assert.equal(shouldUseAppPlacement({ kind: 'owner' }, placement), false)
  assert.equal(shouldUseAppPlacement({ kind: 'user' }, { enabled: false }), false)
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
function graceHarness({ renewImpl, claimImpl, ttlMs = 60_000 } = {}) {
  const events = []
  const claims = []
  let clock = 1_000_000
  const controlClient = {
    enabled: true,
    async claimAppPlacement(body) {
      claims.push(body)
      if (claimImpl) return claimImpl(body, claims.length)
      return { ok: true, lease: { leaseId: `lease-grace-${claims.length}`, expiresAt: '2099-01-01T00:00:00Z' } }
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
  return { guard, events, claims, advance: (ms) => { clock += ms } }
}


// ── 2026-09-22 第三版策略（川哥拍板：续期失败时保持服务，只有确认租约被别的站点拿走才断）──
// 那天公司出口到控制面 443 被挡 9 分钟（22/80/ping 都通），续租一直失败，09:55:03 按 TTL
// 放弃、拆掉 17 个租户的长连接，27 秒后网络就恢复了。没有任何站点在那 9 分钟里拿走租约。

test('rejected renewal → 先原地重新申领；claim 成功则租约换新、长连接不动；stop 时释放', async () => {
  const calls = []
  let lost = ''
  let claimSeq = 0
  const controlClient = {
    enabled: true,
    async claimAppPlacement(body) {
      calls.push(['claim', body])
      claimSeq += 1
      return { ok: true, lease: { leaseId: `lease-${claimSeq}`, expiresAt: '2099-01-01T00:00:00Z' } }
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
  assert.equal(await guard.renew(), true, 'renew rejected 但原地 claim 成功 → 视为续上')
  assert.equal(lost, '', '不许 onLost（那会拆长连接）')
  assert.equal(guard.snapshot().leaseId, 'lease-2', '租约应换成新申领的')
  await guard.stop()
  assert.deepEqual(calls.map((c) => c[0]), ['claim', 'renew', 'claim', 'release'])
})

test('传输层失败且 TTL 未到期：保持租约，不拆长连接', async () => {
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => { throw transportError() },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  advance(20_000)
  assert.equal(await guard.renew(), false)
  assert.deepEqual(events, [])
  assert.equal(guard.snapshot()?.leaseId, 'lease-grace-1')
  assert.equal(guard.status().hasLease, true)
  assert.equal(guard.status().renewFailures, 2)
  assert.ok(guard.status().graceRemainingMs > 0, 'TTL 应还有余量')
  assert.ok(guard.status().unreachableMs >= 20_000, '健康页应看得到断了多久')
  await guard.stop()
})

test('传输层失败超过 TTL：仍保持租约与长连接（不再按 TTL 断开），也不进重新申领循环', async () => {
  const { guard, events, claims, advance } = graceHarness({
    renewImpl: async () => { throw transportError() },
  })
  await guard.start()
  const claimsAfterStart = claims.length
  for (let i = 0; i < 30; i += 1) {
    advance(20_000)
    assert.equal(await guard.renew(), false)
  }
  // 10 分钟没连上控制面（比 9-22 真机的 9 分钟还长）
  assert.deepEqual(events, [], '连不上控制面不是租约丢失的证据，绝不能 onLost')
  assert.equal(guard.status().hasLease, true)
  assert.equal(guard.status().reclaiming, false)
  assert.equal(guard.status().graceRemainingMs, 0, 'TTL 早已走完，但那只是健康页的信息')
  assert.ok(guard.status().unreachableMs >= 580_000, '断连时长从第一次失败起算（T+20s），30 轮后 ≥ 580s')
  assert.equal(claims.length, claimsAfterStart, '连不上时不该盲目 claim')
  await guard.stop()
})

test('控制面明确说别站持有（409 lease held）：权威结论，立刻放弃', async () => {
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => { throw answeredError(409, 'control /internal/app-placement/renew: app lease held') },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  assert.equal(events.length, 1, '别站持有必须立刻 lose，继续持有会造成双连接')
  assert.match(events[0], /lease held/)
  assert.equal(guard.status().hasLease, false)
  await guard.stop()
})

test('控制面说分配已变 / 属于别站（409 assignment changed / another site）：同样立刻放弃', async () => {
  for (const msg of ['app assignment changed', 'app assigned to another site']) {
    const { guard, events, advance } = graceHarness({
      renewImpl: async () => { throw answeredError(409, `control /internal/app-placement/renew: ${msg}`) },
    })
    await guard.start()
    advance(20_000)
    assert.equal(await guard.renew(), false)
    assert.equal(events.length, 1, `${msg} 必须 lose`)
    await guard.stop()
  }
})

test('控制面说我的租约没了（409 lease lost）但没说别人拿走：原地 claim 成功 → 不拆线', async () => {
  const { guard, events, claims, advance } = graceHarness({
    renewImpl: async () => { throw answeredError(409, 'control /internal/app-placement/renew: app lease lost') },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), true, '原地 claim 成功视为续上')
  assert.deepEqual(events, [])
  assert.equal(claims.length, 2, 'start 一次 + 原地 claim 一次')
  assert.equal(guard.snapshot()?.leaseId, 'lease-grace-2')
  assert.equal(guard.status().renewFailures, 0, '拿回租约后失败计数清零')
  await guard.stop()
})

test('租约没了且原地 claim 被明确拒绝（409 held）→ 这才放弃', async () => {
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => { throw answeredError(409, 'control /internal/app-placement/renew: app lease lost') },
    claimImpl: async (_body, n) => {
      if (n === 1) return { ok: true, lease: { leaseId: 'lease-grace-1', expiresAt: '2099-01-01T00:00:00Z' } }
      throw answeredError(409, 'control /internal/app-placement/claim: app lease held')
    },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  assert.equal(events.length, 1)
  assert.match(events[0], /lease held/)
  assert.equal(guard.status().hasLease, false)
  await guard.stop()
})

test('租约没了且原地 claim 也连不上 → 保持服务，下一 tick 再来', async () => {
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => { throw answeredError(409, 'control /internal/app-placement/renew: app lease lost') },
    claimImpl: async (_body, n) => {
      if (n === 1) return { ok: true, lease: { leaseId: 'lease-grace-1', expiresAt: '2099-01-01T00:00:00Z' } }
      throw transportError()
    },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  assert.deepEqual(events, [], 'claim 连不上不是别站持有的证据')
  assert.equal(guard.status().hasLease, true, '旧租约对象保留，长连接不动')
  await guard.stop()
})

test('控制面 5xx：归到「连不上」一类，保持服务（不是别站持有的证据）', async () => {
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => { throw answeredError(503) },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  advance(60_000)
  assert.equal(await guard.renew(), false)
  assert.deepEqual(events, [])
  assert.equal(guard.status().hasLease, true)
  await guard.stop()
})

test('网络恢复后清零失败计数与断连时长，全程一次 onLost 都没有', async () => {
  let fail = true
  const { guard, events, advance } = graceHarness({
    renewImpl: async () => {
      if (fail) throw transportError()
      return { ok: true, lease: { leaseId: 'lease-grace-1', expiresAt: '2099-01-01T00:00:01Z' } }
    },
  })
  await guard.start()
  advance(20_000)
  assert.equal(await guard.renew(), false)
  assert.equal(guard.status().renewFailures, 1)
  assert.ok(guard.status().unreachableMs >= 0)
  fail = false
  advance(20_000)
  assert.equal(await guard.renew(), true)
  assert.equal(guard.status().renewFailures, 0)
  assert.equal(guard.status().unreachableMs, 0)
  assert.deepEqual(events, [], '整个抖动窗口内不应有任何 onLost')
  assert.ok(guard.status().graceRemainingMs >= 54_000, 'TTL 余量应已重置')
  await guard.stop()
})
