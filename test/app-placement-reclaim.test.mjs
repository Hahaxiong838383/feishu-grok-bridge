import test from 'node:test'
import assert from 'node:assert/strict'
import { createAppPlacementLease } from '../lib/app-placement.mjs'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

/** 可编程的假控制面：claim/renew 各自按脚本返回或抛错。 */
function fakeControl({ claimScript = [], renewScript = [] } = {}) {
  const calls = { claim: 0, renew: 0, release: 0 }
  let leaseSeq = 0
  return {
    enabled: true,
    calls,
    async claimAppPlacement() {
      const step = claimScript[Math.min(calls.claim, claimScript.length - 1)]
      calls.claim += 1
      if (step === 'throw') throw new Error('control /internal/app-placement/claim: app lease held')
      if (step === 'net') throw new Error('fetch failed')
      leaseSeq += 1
      return { ok: true, lease: { leaseId: `L${leaseSeq}`, appId: 'a', site: 's', instanceId: 'i', expiresAt: new Date(Date.now() + 60_000).toISOString() } }
    },
    async renewAppPlacement() {
      const step = renewScript[Math.min(calls.renew, renewScript.length - 1)]
      calls.renew += 1
      if (step === 'net') throw new Error('fetch failed')
      // 2026-09-22 第三版策略：net 不再触发 lose；要模拟「别站持有」这种权威丢失用 held
      if (step === 'held') { const e = new Error('control /internal/app-placement/renew: app lease held'); e.status = 409; throw e }
      if (step === 'lost') return { ok: false, lost: true }
      return { ok: true, lease: { leaseId: `L${leaseSeq}`, appId: 'a', site: 's', instanceId: 'i', expiresAt: new Date(Date.now() + 60_000).toISOString() } }
    },
    async releaseAppPlacement() { calls.release += 1 },
  }
}

function mk(control, over = {}) {
  const ev = { lost: 0, regained: 0, leases: 0 }
  const lease = createAppPlacementLease({
    controlClient: control,
    appId: 'a', site: 's', instanceId: 'i',
    ttlMs: 60_000, renewMs: 5_000,
    reclaimBaseMs: 1_000, reclaimMaxMs: 2_000,
    // 本文件测的是**租约丢失之后**的重新申领机制。2026-09-22 起传输层失败永不 lose，
    // 所以用 renewScript 'held'（控制面 409 别站持有）这种权威丢失来触发；
    // 保持/不断开的边界由 app-placement.test.mjs 覆盖，两处别混在一个用例里。
    renewGraceMarginMs: 60_000,
    onLost: () => { ev.lost += 1 },
    onRegained: () => { ev.regained += 1 },
    onLease: () => { ev.leases += 1 },
    ...over,
  })
  return { lease, ev }
}

test('① 控制面明确说别站持有：断开 → 自动重新申领 → 回调 onRegained', async () => {
  // 第一次 renew 得到 409 held → lose；随后别站释放、claim 成功
  // 注意：网络抖动/中断不会走到这里（2026-09-22 起保持服务），见本文件末尾 ⑧
  const c = fakeControl({ claimScript: ['ok'], renewScript: ['held'] })
  const { lease, ev } = mk(c)
  await lease.start()
  assert.equal(c.calls.claim, 1)

  await lease.renew()                       // 触发 lose
  assert.equal(ev.lost, 1, '应该先断开')
  assert.equal(ev.regained, 0, '此刻还不该重连')

  await wait(1800)                          // 等退避重试
  assert.equal(ev.regained, 1, `应自动重新申领并回调 onRegained（实际 ${ev.regained}）`)
  assert.ok(lease.snapshot()?.leaseId, '重新申领后要有新租约')
  await lease.stop()
})

test('② 安全铁律：别的站点持有租约期间，绝不能把 WS 拉回来', async () => {
  // claim 一直 409（app lease held）
  const c = fakeControl({ claimScript: ['ok', 'throw'], renewScript: ['held'] })
  const { lease, ev } = mk(c)
  await lease.start()
  await lease.renew()                       // lose
  assert.equal(ev.lost, 1)

  await wait(3500)                          // 足够跑好几轮退避
  assert.equal(ev.regained, 0, '别站持有时绝不能触发 onRegained —— 否则会出现双长连接')
  assert.ok(c.calls.claim >= 2, `应持续重试（实际 claim ${c.calls.claim} 次）`)
  assert.equal(lease.status().reclaiming, true, '应处于重新申领中')
  await lease.stop()
})

test('③ 退避是递增的，不会打满控制面', async () => {
  const c = fakeControl({ claimScript: ['ok', 'net'], renewScript: ['held'] })
  const { lease } = mk(c, { reclaimBaseMs: 1_000, reclaimMaxMs: 4_000 })
  await lease.start()
  await lease.renew()
  await wait(3600)
  // base=1s 起，1s→2s→4s：3.6 秒内最多 2~3 次，绝不该是十几次
  assert.ok(c.calls.claim >= 2 && c.calls.claim <= 4, `退避异常，3.6s 内 claim ${c.calls.claim} 次`)
  await lease.stop()
})

test('④ stop() 必须能终止重新申领循环（关服务时别留悬挂定时器）', async () => {
  const c = fakeControl({ claimScript: ['ok', 'net'], renewScript: ['held'] })
  const { lease, ev } = mk(c)
  await lease.start()
  await lease.renew()
  await wait(1200)
  const before = c.calls.claim
  await lease.stop()
  assert.equal(lease.status().reclaiming, false, 'stop 后不该还在重新申领')
  await wait(2500)
  assert.equal(c.calls.claim, before, `stop 之后不该再有 claim（前 ${before} 后 ${c.calls.claim}）`)
  assert.equal(ev.regained, 0)
})

test('⑤ 重新申领成功后续约要恢复（不能拿到租约却不再续）', async () => {
  const c = fakeControl({ claimScript: ['ok'], renewScript: ['held', 'ok'] })
  const { lease } = mk(c, { renewMs: 5_000 })
  await lease.start()
  await lease.renew()          // held → lose
  await wait(1800)             // 重新申领成功
  const renewBefore = c.calls.renew
  const ok = await lease.renew()
  assert.equal(ok, true, '重新申领后续约应能成功')
  assert.ok(c.calls.renew > renewBefore)
  await lease.stop()
})

test('⑥ 重复 lose 不会叠出多个重试循环', async () => {
  const c = fakeControl({ claimScript: ['ok', 'net'], renewScript: ['held'] })
  const { lease, ev } = mk(c)
  await lease.start()
  await lease.renew()
  await lease.renew()          // 第二次：已无 lease，应直接返回
  await lease.renew()
  assert.equal(ev.lost, 1, `lose 只该发生一次（实际 ${ev.lost}）`)
  await wait(1500)
  assert.ok(c.calls.claim <= 3, `不该叠出多个循环（claim ${c.calls.claim} 次）`)
  await lease.stop()
})

test('⑦ status() 能让健康页看出「正在等待重新申领」和掉线时长', async () => {
  const c = fakeControl({ claimScript: ['ok', 'net'], renewScript: ['held'] })
  const { lease } = mk(c)
  await lease.start()
  assert.deepEqual(
    { hasLease: lease.status().hasLease, reclaiming: lease.status().reclaiming },
    { hasLease: true, reclaiming: false },
  )
  await lease.renew()
  const st = lease.status()
  assert.equal(st.hasLease, false)
  assert.equal(st.reclaiming, true)
  await wait(60)
  assert.ok(lease.status().lostSinceMs > 0, '掉线时长应在累计')
  await lease.stop()
})

test('⑧ 默认宽限下：瞬时网络抖动不得断开，也不得启动重新申领循环', async () => {
  // 这是 2026-08-07 事故的回归守门。那天 dev198 出站断了 213 秒，
  // 第一次续租失败就拆掉了 11 个租户的飞书长连接，而 TTL 还剩 40 秒。
  // 这里用**真实默认**的 5s 余量，确认一次 net 错误既不 lose 也不进 reclaim。
  const c = fakeControl({ claimScript: ['ok'], renewScript: ['net'] })
  const { lease, ev } = mk(c, { renewGraceMarginMs: 5_000 })
  await lease.start()
  const claimsAfterStart = c.calls.claim

  assert.equal(await lease.renew(), false, '续租确实失败了')
  assert.equal(ev.lost, 0, '宽限内绝不能触发 onLost —— 那会拆掉长连接')
  assert.equal(lease.status().hasLease, true, '租约应保留')
  assert.equal(lease.status().reclaiming, false, '不该进入重新申领循环')
  assert.equal(lease.status().renewFailures, 1)
  assert.ok(lease.status().graceRemainingMs > 0, '宽限应还有余量')

  await wait(1500)
  assert.equal(c.calls.claim, claimsAfterStart, `宽限内不该有任何 claim（前 ${claimsAfterStart} 后 ${c.calls.claim}）`)
  assert.equal(ev.regained, 0)
  await lease.stop()
})
