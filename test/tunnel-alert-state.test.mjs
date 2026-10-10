import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createTunnelProbe } from '../control-plane/lib/tunnel-probe.mjs'
import { createTunnelAlert, classifyTunnelObservation, buildDownCard } from '../lib/tunnel-alert.mjs'

async function fixture(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-tunnel-alert-state-'))
  const previousRoot = process.env.EVOLVE_ROOT
  delete process.env.EVOLVE_ROOT
  context.after(async () => {
    if (previousRoot === undefined) delete process.env.EVOLVE_ROOT
    else process.env.EVOLVE_ROOT = previousRoot
    await fs.rm(root, { recursive: true, force: true })
  })
  let clock = Date.parse('2026-10-10T08:00:00.000Z')
  let measured = true
  let sourceError = null
  let snapshotOverride = null
  let responseOk = true
  const cards = []
  const monitor = createTunnelProbe({ now: () => clock, probe: async () => ({ ok: measured, error: measured ? undefined : 'ECONNREFUSED' }) })
  const alert = createTunnelAlert({
    root,
    now: () => clock,
    controlClient: { enabled: true, fetchTunnelStatus: async () => {
      if (sourceError) throw sourceError
      return { ok: responseOk, tunnel: snapshotOverride || monitor.snapshot() }
    } },
    send: async (card) => { cards.push(card); return 'test-message-id' },
  })
  return {
    root, monitor, alert, cards,
    sample: async (value) => { measured = value; clock += 60_000; await monitor.tick(); return alert.runOnce() },
    sourceError: (error) => { sourceError = error },
    override: (snapshot) => { snapshotOverride = snapshot },
    responseOk: (value) => { responseOk = value },
    advance: (milliseconds) => { clock += milliseconds },
    now: () => clock,
  }
}

test('真实探针接真实告警：三失败告警、一次成功不发恢复、两成功仅发一张恢复', async (context) => {
  const probe = await fixture(context)
  await probe.sample(true)
  await probe.sample(true)
  await probe.sample(false)
  await probe.sample(false)
  assert.equal(probe.cards.length, 0)
  assert.equal((await probe.sample(false)).sent, 'down')
  assert.equal(probe.cards.length, 1)
  assert.equal((await probe.alert.runOnce()).skipped, 'cooldown')
  assert.equal((await probe.sample(true)).pending, 'recovering')
  assert.equal(probe.cards.length, 1, '第一条成功样本不是稳定恢复')
  assert.equal((await probe.sample(true)).sent, 'up')
  assert.equal(probe.cards.length, 2)
  assert.match(probe.cards[1].body, /连续成功：2 次；要求 2 次/)
  assert.equal((await probe.alert.runOnce()).skipped, 'healthy')
  assert.equal(probe.cards.length, 2)
})

test('监测数据取不到要另报未知，不能误报通道断开或泄漏第三方错误内容', async (context) => {
  const probe = await fixture(context)
  const error = new Error('Authorization: Bearer secret-should-not-leak')
  error.status = 503
  probe.sourceError(error)
  assert.equal((await probe.alert.runOnce()).pending, 'unavailable')
  assert.equal((await probe.alert.runOnce()).pending, 'unavailable')
  assert.equal(probe.cards.length, 0)
  assert.equal((await probe.alert.runOnce()).sent, 'unavailable')
  assert.equal(probe.cards[0].template, 'orange')
  assert.match(probe.cards[0].body, /CONTROL_HTTP_503/)
  assert.doesNotMatch(JSON.stringify(probe.cards), /secret-should-not-leak|Bearer/)
  assert.doesNotMatch(probe.cards[0].title, /通道断开/)
  await probe.alert.runOnce()
  assert.equal(probe.cards.length, 1)
  probe.sourceError(null)
  await probe.sample(true)
  assert.equal((await probe.sample(true)).sent, 'monitor-recovered')
  assert.match(probe.cards[1].title, /监测数据已恢复/)
  assert.doesNotMatch(probe.cards[1].title, /运维通道已恢复/)
})

test('缺失键与矛盾值分别点名，不用默认值把旧格式伪装成已验收', async (context) => {
  const probe = await fixture(context)
  await probe.sample(true)
  await probe.sample(true)
  const snapshot = probe.monitor.snapshot()
  const missing = { ...snapshot }
  delete missing.lastProbeOk
  const missingResult = classifyTunnelObservation(missing, probe.now())
  assert.equal(missingResult.kind, 'unavailable')
  assert.match(missingResult.reason, /SNAPSHOT_SCHEMA_MISSING\(lastProbeOk\)/)
  const contradictory = { ...snapshot, lastProbeOk: false }
  assert.equal(classifyTunnelObservation(contradictory, probe.now()).reason, 'SNAPSHOT_STATE_INCONSISTENT')
  probe.override({ target: 'old-format', ok: true, down: false })
  assert.equal((await probe.alert.runOnce()).pending, 'unavailable')
  assert.equal(probe.cards.length, 0)
})

test('控制面未确认成功，即使夹带绿色快照也不能当健康', async (context) => {
  const probe = await fixture(context)
  await probe.sample(true)
  await probe.sample(true)
  probe.responseOk(false)
  const result = await probe.alert.runOnce()
  assert.equal(result.pending, 'unavailable')
  assert.equal(result.reason, 'CONTROL_RESPONSE_REJECTED')
  assert.equal(probe.cards.length, 0)
})

test('过期绿样本只能报告监测不可用，不得发送恢复卡', async (context) => {
  const probe = await fixture(context)
  await probe.sample(true)
  await probe.sample(true)
  probe.advance(probe.monitor.snapshot().staleAfterMs + 1)
  assert.equal((await probe.alert.runOnce()).reason, 'SNAPSHOT_STALE')
  await probe.alert.runOnce()
  assert.equal((await probe.alert.runOnce()).sent, 'unavailable')
  assert.match(probe.cards[0].title, /监测暂不可用/)
  assert.equal(probe.cards.length, 1)
})

test('已确认断开期间恢复被再次失败打断，保留原事故，不把计数归零当成未知', async (context) => {
  const probe = await fixture(context)
  await probe.sample(false)
  await probe.sample(false)
  await probe.sample(false)
  const incident = probe.monitor.snapshot().since
  await probe.sample(true)
  const failedRecovery = await probe.sample(false)
  assert.equal(failedRecovery.skipped, 'cooldown')
  assert.equal(probe.monitor.snapshot().since, incident)
  assert.equal(probe.monitor.snapshot().consecutiveFails, 1)
  assert.equal(probe.monitor.snapshot().confirmedFailureCount, 3)
  assert.equal(probe.cards.length, 1)
})

test('同一状态的并发告警读取串行化，不给管理员重复发送', async (context) => {
  const probe = await fixture(context)
  await probe.sample(false)
  await probe.sample(false)
  await probe.monitor.tick()
  const results = await Promise.all([probe.alert.runOnce(), probe.alert.runOnce(), probe.alert.runOnce()])
  assert.equal(results.filter((result) => result.sent === 'down').length, 1)
  assert.equal(probe.cards.length, 1)
  const stat = await fs.stat(path.join(probe.root, 'workspace', 'evolve', 'tunnel-alert.json'))
  assert.equal(stat.mode & 0o777, 0o600)
})

test('断线卡保留独立入口并明确未核实影响，不引导重启共享 FRP', () => {
  const card = buildDownCard({ target: '127.0.0.1:22198', consecutiveFails: 3, confirmedFailureCount: 3 })
  assert.equal(card.title, '⚠️ 公网运维通道断开')
  assert.match(card.body, /香港 FRP 公网运维入口异常/)
  assert.doesNotMatch(card.body, /执行机的运维通道进不去了/)
  assert.match(card.body, /dev198-mesh/)
  assert.match(card.body, /mini-mesh/)
  assert.match(card.body, /dev198-frp/)
  assert.match(card.body, /备用可用性：云端未实时核验/)
  assert.match(card.body, /影响尚未核实/)
  assert.doesNotMatch(card.body, /用户侧不受影响|sudo systemctl restart|主路已经断了，得走 mini-pub/)
})

test('Mesh 策略下专门的旧 FRP 告警不再依赖香港，也不误发恢复或关闭其他告警', async (context) => {
  const probe = await fixture(context)
  await probe.sample(false)
  await probe.sample(false)
  await probe.sample(false)
  const before = JSON.parse(await fs.readFile(path.join(probe.root, 'workspace/evolve/tunnel-alert.json'), 'utf8'))
  let reads = 0
  let sends = 0
  const retired = createTunnelAlert({
    maintenanceTransport: 'mesh', root: probe.root,
    controlClient: { enabled: true, fetchTunnelStatus: async () => { reads += 1; throw new Error('control offline') } },
    send: async () => { sends += 1 },
  })
  const result = await retired.runOnce()
  assert.equal(reads, 0)
  assert.equal(sends, 0)
  assert.equal(result.skipped, 'legacy-frp-retired')
  assert.equal(result.meshVerified, false)
  const after = JSON.parse(await fs.readFile(path.join(probe.root, 'workspace/evolve/tunnel-alert.json'), 'utf8'))
  assert.equal(after.state, 'retired')
  assert.equal(after.notifiedSince, before.notifiedSince)
  assert.equal(after.notifyCount, before.notifyCount)
  assert.equal((await probe.alert.runOnce()).skipped, 'cooldown')
})

test('控制面明确退役的旧探针不算故障或健康；矛盾的退役声明必须报未知', async (context) => {
  const probe = await fixture(context)
  const snapshot = createTunnelProbe({ maintenanceTransport: 'mesh' }).snapshot()
  assert.equal(classifyTunnelObservation(snapshot).kind, 'retired')
  assert.equal(classifyTunnelObservation({ ...snapshot, ok: true }).reason, 'SNAPSHOT_RETIREMENT_INVALID')
  assert.equal(classifyTunnelObservation({ ...snapshot, enabled: true }).reason, 'SNAPSHOT_RETIREMENT_INVALID')
  probe.override(snapshot)
  const result = await probe.alert.runOnce()
  assert.equal(result.skipped, 'legacy-frp-retired')
  assert.equal(result.meshVerified, false)
  assert.equal(probe.cards.length, 0)
})

test('运维策略拼错需明确报错，不能像确认退役一样静默跳过', async (context) => {
  const probe = await fixture(context)
  let reads = 0
  const alert = createTunnelAlert({
    maintenanceTransport: 'meshh', root: probe.root,
    controlClient: { enabled: true, fetchTunnelStatus: async () => { reads += 1; return { ok: true } } },
    send: async (card) => probe.cards.push(card),
  })
  const result = await alert.runOnce()
  assert.equal(result.reason, 'INVALID_MAINTENANCE_TRANSPORT')
  assert.equal(result.pending, 'unavailable')
  assert.equal(reads, 0)
})
