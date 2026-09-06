/**
 * 记忆镜像上行的连续失败追踪 + owner 告警门（2026-09-06）。
 *
 * 起因：一个租户的镜像推送从 09-03 起连续 413（nginx 256k vs 应用 8 MiB 的限额缝），
 * 154 次失败只进 bridge.log，三天没人知道——他后台看到的记忆一直停在旧快照。
 * 静默失败比 413 本身更该修：连续 ≥N 次失败要出声（owner 卡），恢复也要出声，
 * 且 /health 能看到「有几个租户的镜像在失败、最久多久没成功」。
 *
 * 判据先过负锚：2 次不响、第 3 次响、冷却期内不重复响、成功后重新计数。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { createMirrorFailureTracker } from '../lib/memory-mirror-alert.mjs'

function clock(start = 1_000_000) {
  let t = start
  return { now: () => t, tick: (ms) => { t += ms } }
}

test('连续失败到阈值才告警：第 1、2 次静默，第 3 次 alert=true', () => {
  const c = clock()
  const tr = createMirrorFailureTracker({ threshold: 3, cooldownMs: 24 * 3600_000, now: c.now })
  const r1 = tr.recordFail('u-a', 'HTTP 413')
  const r2 = tr.recordFail('u-a', 'HTTP 413')
  const r3 = tr.recordFail('u-a', 'HTTP 413')
  assert.equal(r1.alert, false)
  assert.equal(r2.alert, false)
  assert.equal(r3.alert, true, '第 3 次连续失败必须告警')
  assert.equal(r3.streak, 3)
  assert.equal(r3.firstFailAt, 1_000_000, 'firstFailAt 必须是第一次失败的时刻，不是告警时刻')
  assert.equal(r3.lastReason, 'HTTP 413')
})

test('冷却期内继续失败不重复告警；冷却期过后再告警一次', () => {
  const c = clock()
  const tr = createMirrorFailureTracker({ threshold: 3, cooldownMs: 3600_000, now: c.now })
  tr.recordFail('u-a', 'x'); tr.recordFail('u-a', 'x')
  assert.equal(tr.recordFail('u-a', 'x').alert, true)
  c.tick(10 * 60_000)
  assert.equal(tr.recordFail('u-a', 'x').alert, false, '10 分钟后不该再响')
  assert.equal(tr.recordFail('u-a', 'x').alert, false)
  c.tick(60 * 60_000)
  const again = tr.recordFail('u-a', 'x')
  assert.equal(again.alert, true, '冷却期过后应再响一次')
  assert.equal(again.streak, 6, 'streak 连续累计，不因告警清零')
})

test('成功一次即清零；此前已告警过的租户恢复时标 recovered=true', () => {
  const c = clock()
  const tr = createMirrorFailureTracker({ threshold: 3, cooldownMs: 3600_000, now: c.now })
  // 没告警过就恢复：不标 recovered（避免每次小抖动都发绿卡）
  tr.recordFail('u-b', 'x')
  assert.deepEqual(tr.recordOk('u-b'), { recovered: false, streak: 1 })
  // 告警过再恢复：recovered=true
  tr.recordFail('u-a', 'x'); tr.recordFail('u-a', 'x'); tr.recordFail('u-a', 'x')
  const ok = tr.recordOk('u-a')
  assert.equal(ok.recovered, true)
  assert.equal(ok.streak, 3, '返回恢复前的连续失败次数，给恢复卡用')
  // 清零后重新从 1 数起，且冷却期不再压制（新一轮故障要能响）
  assert.equal(tr.recordFail('u-a', 'y').streak, 1)
  tr.recordFail('u-a', 'y')
  assert.equal(tr.recordFail('u-a', 'y').alert, true, '恢复后再次连续失败 3 次必须重新告警')
})

test('租户之间互不串：一个租户的失败不推高另一个的 streak', () => {
  const tr = createMirrorFailureTracker({ threshold: 3, now: () => 5 })
  tr.recordFail('u-a', 'x'); tr.recordFail('u-a', 'x')
  assert.equal(tr.recordFail('u-b', 'x').streak, 1)
  assert.equal(tr.recordFail('u-a', 'x').alert, true)
  assert.equal(tr.recordFail('u-b', 'x').alert, false)
})

test('summary() 匿名：只有计数与时长，不含任何 uid', () => {
  const c = clock()
  const tr = createMirrorFailureTracker({ threshold: 3, now: c.now })
  tr.recordFail('u-secret-1', 'HTTP 413')
  c.tick(90_000)
  tr.recordFail('u-secret-2', 'HTTP 502'); tr.recordFail('u-secret-2', 'HTTP 502'); tr.recordFail('u-secret-2', 'HTTP 502')
  const s = tr.summary()
  assert.equal(s.failing, 2, '两个租户在失败中')
  assert.equal(s.alerting, 1, '其中一个已到阈值')
  assert.equal(s.maxStreak, 3)
  assert.equal(s.oldestFailAgeSec, 90, '最久的那个从第一次失败算起')
  assert.equal(JSON.stringify(s).includes('u-secret'), false, 'health 是匿名面，不得带 uid')
  tr.recordOk('u-secret-2')
  const s2 = tr.summary()
  assert.equal(s2.failing, 1)
  assert.equal(s2.alerting, 0)
})

test('空态 summary 全零，且没有 null 让 dashboard 出 NaN', () => {
  const tr = createMirrorFailureTracker()
  assert.deepEqual(tr.summary(), { failing: 0, alerting: 0, maxStreak: 0, oldestFailAgeSec: 0 })
})

test('reason 截断，防日志/卡片被超长错误撑爆', () => {
  const tr = createMirrorFailureTracker({ threshold: 1, now: () => 0 })
  const r = tr.recordFail('u-a', 'x'.repeat(5000))
  assert.ok(r.lastReason.length <= 200)
})

test('默认阈值 3、冷却 24h（与文档一致）', () => {
  const c = clock()
  const tr = createMirrorFailureTracker({ now: c.now })
  tr.recordFail('u-a', 'x'); tr.recordFail('u-a', 'x')
  assert.equal(tr.recordFail('u-a', 'x').alert, true)
  c.tick(23 * 3600_000)
  assert.equal(tr.recordFail('u-a', 'x').alert, false)
  c.tick(2 * 3600_000)
  assert.equal(tr.recordFail('u-a', 'x').alert, true)
})
