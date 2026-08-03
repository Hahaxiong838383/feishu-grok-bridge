// 窄流授权完成后的「一次补齐」跟发（P2b 事件驱动化，2026-08-03）。
//
// 关键行为：bust 先于 probe（token 刚变，缓存必旧）；阈值以下不发也不烧
// 去重窗口；入口预占防并发双发；任何失败回滚预占（瞬时故障不该吞掉 24h）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createReauthFollowUp } from '../lib/lark-reauth-followup.mjs'

function makeProbe(remaining, { reachable = true } = {}) {
  return {
    reachable,
    appScopeCount: 500,
    tokenScopeCount: 500 - remaining,
    grantableByReauth: Array.from({ length: remaining }, (_, i) => `im:scope${i}:read`),
    missingInApp: [],
    forbidden: [],
    consoleUrl: null,
  }
}

function harness({ remaining = 300, reachable = true, probeErr = null, sendErr = null } = {}) {
  const calls = []
  return {
    calls,
    args: {
      uid: 'u-test',
      bust: () => calls.push('bust'),
      probe: async () => {
        calls.push('probe')
        if (probeErr) throw probeErr
        return makeProbe(remaining, { reachable })
      },
      buildCard: (p) => ({ card: true, remaining: (p.grantableByReauth || []).length }),
      send: async (card) => {
        calls.push('send')
        if (sendErr) throw sendErr
        calls.push(card)
      },
    },
  }
}

test('达阈值 → 发卡，且 bust 先于 probe（token 刚变，缓存必旧）', async () => {
  const { maybeFollowUp } = createReauthFollowUp({ minRemaining: 20, log: () => {} })
  const h = harness({ remaining: 300 })
  const r = await maybeFollowUp(h.args)
  assert.equal(r.sent, true)
  assert.equal(r.remaining, 300)
  assert.deepEqual(h.calls.slice(0, 3), ['bust', 'probe', 'send'])
  assert.equal(h.calls[3].remaining, 300, '卡片必须用复扫后的读数构建')
})

test('低于阈值不发，且不烧去重窗口（补齐后阈值天然挡住重复）', async () => {
  const { maybeFollowUp } = createReauthFollowUp({ minRemaining: 20, log: () => {} })
  const h1 = harness({ remaining: 5 })
  const r1 = await maybeFollowUp(h1.args)
  assert.equal(r1.sent, false)
  assert.equal(r1.reason, 'below-threshold')
  // 窗口没被烧掉：随后缺口变大（比如后台新开了权限）仍能发
  const h2 = harness({ remaining: 40 })
  const r2 = await maybeFollowUp(h2.args)
  assert.equal(r2.sent, true)
})

test('探测不可达 → 不发、不烧窗口', async () => {
  const { maybeFollowUp } = createReauthFollowUp({ log: () => {} })
  const r1 = await maybeFollowUp(harness({ reachable: false }).args)
  assert.equal(r1.sent, false)
  assert.equal(r1.reason, 'unreachable')
  const r2 = await maybeFollowUp(harness({ remaining: 100 }).args)
  assert.equal(r2.sent, true)
})

test('per-uid 去重：发过一张后窗口内一律 dedupe', async () => {
  const { maybeFollowUp } = createReauthFollowUp({ log: () => {} })
  assert.equal((await maybeFollowUp(harness().args)).sent, true)
  const r2 = await maybeFollowUp(harness().args)
  assert.equal(r2.sent, false)
  assert.equal(r2.reason, 'dedupe')
})

test('并发 listener 同时完成 → 入口预占，只发一张', async () => {
  const { maybeFollowUp } = createReauthFollowUp({ log: () => {} })
  let sends = 0
  const mk = () => {
    const h = harness()
    const origSend = h.args.send
    h.args.send = async (...a) => {
      sends++
      return origSend(...a)
    }
    return h.args
  }
  const [r1, r2] = await Promise.all([maybeFollowUp(mk()), maybeFollowUp(mk())])
  assert.equal([r1, r2].filter((r) => r.sent).length, 1)
  assert.equal(sends, 1)
})

test('probe 抛错 → error 且回滚预占（瞬时故障不吞 24h 窗口）', async () => {
  const { maybeFollowUp } = createReauthFollowUp({ log: () => {} })
  const r1 = await maybeFollowUp(harness({ probeErr: new Error('cli timeout') }).args)
  assert.equal(r1.sent, false)
  assert.equal(r1.reason, 'error')
  assert.equal((await maybeFollowUp(harness().args)).sent, true)
})

test('send 抛错 → error 且回滚预占', async () => {
  const { maybeFollowUp } = createReauthFollowUp({ log: () => {} })
  const r1 = await maybeFollowUp(harness({ sendErr: new Error('im send fail') }).args)
  assert.equal(r1.sent, false)
  assert.equal(r1.reason, 'error')
  assert.equal((await maybeFollowUp(harness().args)).sent, true)
})

test('enabled=false → disabled，什么都不碰', async () => {
  const { maybeFollowUp } = createReauthFollowUp({ enabled: false, log: () => {} })
  const h = harness()
  const r = await maybeFollowUp(h.args)
  assert.equal(r.reason, 'disabled')
  assert.equal(h.calls.length, 0)
})

test('时间推进越过去重窗口后可再发', async () => {
  let t = 1_000_000
  const { maybeFollowUp } = createReauthFollowUp({ dedupeMs: 1000, now: () => t, log: () => {} })
  assert.equal((await maybeFollowUp(harness().args)).sent, true)
  t += 500
  assert.equal((await maybeFollowUp(harness().args)).reason, 'dedupe')
  t += 600
  assert.equal((await maybeFollowUp(harness().args)).sent, true)
})
