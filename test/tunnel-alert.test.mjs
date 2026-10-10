#!/usr/bin/env node
/**
 * 隧道告警的状态机。
 *
 * 这个模块的全部价值在两条对立的要求上，测试也就围着它们转：
 *   - **不打扰**：同一次故障不能每 5 分钟喊一遍；
 *   - **不静默**：一直不修也不能喊一次就闭嘴（静默两天正是要治的病）。
 * 另外「状态未知」（刚重启、探针还没出结果）不是故障，不许报。
 *
 * 跑：node test/tunnel-alert.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

let passed = 0
const ok = (n) => { passed += 1; console.log('  ✓', n) }

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-ta-'))
delete process.env.EVOLVE_ROOT
const { createTunnelAlert, buildDownCard, buildUpCard } = await import('../lib/tunnel-alert.mjs')

/** 造一个可控的控制面 + 收件箱。 */
function harness(root = tmp) {
  const sent = []
  let snap = null
  const alert = createTunnelAlert({
    root,
    controlClient: { enabled: true, fetchTunnelStatus: async () => ({ ok: true, tunnel: snap }) },
    send: async (card) => { sent.push(card); return { message_id: 'm' } },
  })
  return { sent, alert, set: (s) => { snap = s } }
}

const DOWN = {
  schemaVersion: 2,
  target: '127.0.0.1:22198',
  ok: false,
  down: true,
  since: '2026-07-26T01:00:00.000Z',
  lastOkAt: '2026-07-26T00:40:00.000Z',
  lastError: '连上后被立即关闭（隧道后端无客户端）',
  consecutiveFails: 3,
  confirmedFailureCount: 3,
  consecutiveSuccesses: 0,
  lastProbeOk: false,
  lastProbeAt: new Date().toISOString(),
  status: 'down',
  fresh: true,
  intervalMs: 60_000,
  staleAfterMs: 180_000,
  failThreshold: 3,
  recoveryThreshold: 2,
}
const UP = { ...DOWN, ok: true, down: false, status: 'healthy', lastProbeOk: true, consecutiveFails: 0, confirmedFailureCount: 0, consecutiveSuccesses: 2, since: '2026-07-26T02:00:00.000Z', lastOkAt: '2026-07-26T02:00:00.000Z', lastError: null }

// ── 1. 未知不是故障 ──────────────────────────────────────────────
{
  const h = harness(await fs.mkdtemp(path.join(os.tmpdir(), 'h-ta1-')))
  h.set({ ...DOWN, ok: null, down: false })
  assert.equal((await h.alert.runOnce()).pending, 'unavailable')
  assert.equal(h.sent.length, 0)
  ok('探针还没出结果时不告警')
}

// ── 2. 断了报一次，紧接着再跑不重复报 ─────────────────────────────
{
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-ta2-'))
  const h = harness(root)
  h.set(DOWN)
  assert.equal((await h.alert.runOnce()).sent, 'down')
  assert.equal(h.sent.length, 1)
  assert.equal((await h.alert.runOnce()).skipped, 'cooldown')
  assert.equal((await h.alert.runOnce()).skipped, 'cooldown')
  assert.equal(h.sent.length, 1, '同一次故障只报一次')
  ok('断开报一次，冷却期内不重复')

  // 冷却到期 → 再报一次（"一直不修就一直提醒"）
  const stateFile = path.join(root, 'workspace', 'evolve', 'tunnel-alert.json')
  const st = JSON.parse(await fs.readFile(stateFile, 'utf8'))
  st.notifiedAt = new Date(Date.now() - 7 * 3600_000).toISOString()
  await fs.writeFile(stateFile, JSON.stringify(st))
  const r = await h.alert.runOnce()
  assert.equal(r.sent, 'down')
  assert.equal(r.repeat, true)
  assert.equal(h.sent.length, 2)
  assert.match(h.sent[1].body, /重复提醒/)
  ok('冷却到期后继续提醒，且标明是重复')

  // 恢复 → 发一张恢复卡；再跑不重复发
  h.set(UP)
  assert.equal((await h.alert.runOnce()).sent, 'up')
  assert.equal(h.sent.length, 3)
  assert.equal((await h.alert.runOnce()).skipped, 'healthy')
  assert.equal(h.sent.length, 3, '恢复卡只发一张')
  ok('恢复发一张，之后安静')
}

// ── 3. 一直健康 → 一张都不发（开机不该天天发"一切正常"）───────────
{
  const h = harness(await fs.mkdtemp(path.join(os.tmpdir(), 'h-ta3-')))
  h.set(UP)
  assert.equal((await h.alert.runOnce()).skipped, 'healthy')
  assert.equal((await h.alert.runOnce()).skipped, 'healthy')
  assert.equal(h.sent.length, 0)
  ok('从没断过就一张都不发')
}

// ── 4. 新的一次故障（since 变了）要重新报，即使离上次很近 ───────────
{
  const h = harness(await fs.mkdtemp(path.join(os.tmpdir(), 'h-ta4-')))
  h.set(DOWN)
  await h.alert.runOnce()
  h.set({ ...DOWN, since: '2026-07-26T05:00:00.000Z' })
  const r = await h.alert.runOnce()
  assert.equal(r.sent, 'down')
  assert.equal(r.repeat, false, 'since 变了 = 另一次故障，不算重复提醒')
  assert.equal(h.sent.length, 2)
  ok('新一次故障立刻重新报')
}

// ── 5. 控制面拉不到 = 另一种故障，不猜也不报 ───────────────────────
{
  const alert = createTunnelAlert({
    root: await fs.mkdtemp(path.join(os.tmpdir(), 'h-ta5-')),
    controlClient: { enabled: true, fetchTunnelStatus: async () => { throw new Error('ECONNREFUSED') } },
    send: async () => { throw new Error('不该发') },
  })
  assert.equal((await alert.runOnce()).pending, 'unavailable')
  ok('控制面拉不到时不误报')

  const off = createTunnelAlert({ root: tmp, controlClient: { enabled: false }, send: async () => {} })
  assert.deepEqual(await off.runOnce(), { skipped: 'no-control' })
  ok('没接控制面时安静跳过')
}

// ── 6. 卡片正文：修复命令必须在里面，且时间说人话 ───────────────────
{
  const card = buildDownCard(DOWN)
  assert.match(card.body, /dev198-jump/, '修复命令要给出中转那条路——主路已经断了')
  assert.match(card.body, /dev198-mesh/, '优先独立 Mesh，不依赖同一香港入口')
  assert.doesNotMatch(card.body, /sudo systemctl restart frpc/, '网络抖动不应默认建议重启共享 FRP')
  assert.match(card.body, /影响尚未核实/, '业务影响必须如实标注未核实')
  assert.match(card.body, /连上后被立即关闭/, '带上探针看到的现象')
  assert.equal(card.template, 'red')
  ok('断开卡带修复命令与影响面说明')

  const up = buildUpCard(UP, DOWN.since)
  assert.equal(up.template, 'green')
  assert.match(up.body, /恢复/)
  ok('恢复卡正常')

  // 时间字段缺失也不能崩（探针刚起来时 lastOkAt 可能是 null）
  const bare = buildDownCard({ target: 'x', down: true })
  assert.match(bare.body, /未知/)
  ok('时间字段缺失时显示"未知"而不是 Invalid Date')
}

console.log(`\n全部通过（${passed} 项）`)
