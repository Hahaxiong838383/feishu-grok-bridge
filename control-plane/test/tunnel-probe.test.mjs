/**
 * 反向隧道探针（v1.13.7）。
 *
 * 唯一容易写错、也是这次故障能藏两天的原因：**「TCP 连得上」不等于「隧道通」**。
 * frps 在后端没有 frpc 客户端时照样 accept，然后立刻关闭连接——只看 connect
 * 成功的探针会一路报绿。所以判活必须等到 `SSH-` 开头的 banner。
 *
 * 下面三个假服务端分别复现三种真实形态。
 *
 * 跑：node --test test/tunnel-probe.test.mjs
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { probeOnce, createTunnelProbe, DEFAULT_TUNNEL_INTERVAL_MS } from '../lib/tunnel-probe.mjs'

const servers = []
/** 起一个假服务端，onConn 决定它怎么表现；返回端口。 */
function fakeServer(onConn) {
  return new Promise((resolve) => {
    const s = net.createServer(onConn)
    servers.push(s)
    s.listen(0, '127.0.0.1', () => resolve(s.address().port))
  })
}

test('隧道通：发了 SSH banner → ok', async () => {
  const port = await fakeServer((c) => c.write('SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13\r\n'))
  const r = await probeOnce({ port, timeoutMs: 3000 })
  assert.equal(r.ok, true, `应判通，实际：${r.error}`)
  assert.match(r.banner, /^SSH-2\.0/)
})

test('隧道断：连上就被关、没有任何数据 → 必须判失败（这次两天没被发现的正是这种）', async () => {
  const port = await fakeServer((c) => c.destroy()) // frps 无客户端时的行为
  const r = await probeOnce({ port, timeoutMs: 3000 })
  assert.equal(r.ok, false, 'TCP 连得上就报绿了——探针失去意义')
  assert.match(r.error, /关闭|close/i)
})

test('端口上是别的服务：有数据但不是 SSH → 判失败，且把看到的东西带出来', async () => {
  const port = await fakeServer((c) => c.write('HTTP/1.1 400 Bad Request\r\n'))
  const r = await probeOnce({ port, timeoutMs: 3000 })
  assert.equal(r.ok, false)
  assert.match(r.error, /非 SSH/)
  assert.match(r.error, /HTTP/, '没把实际响应带出来，排障时看不出对面是什么')
})

test('端口没人听 → 判失败且不挂起', async () => {
  // 起了再关，拿到一个确定没人监听的端口
  const port = await fakeServer(() => {})
  servers.pop().close()
  const r = await probeOnce({ port, timeoutMs: 3000 })
  assert.equal(r.ok, false)
  assert.ok(r.ms < 3000, '应该立刻 ECONNREFUSED，不该等满超时')
})

test('SSH banner 分片抵达时不能把第一片误判为非 SSH', async () => {
  const port = await fakeServer((connection) => {
    connection.write('S')
    setTimeout(() => connection.write('SH-2.0-OpenSSH_9.6\r\n'), 15)
  })
  const result = await probeOnce({ port, timeoutMs: 500 })
  assert.equal(result.ok, true)
  assert.match(result.banner, /^SSH-2\.0/)
})

test('只建立 TCP、迟迟没有 SSH banner 的端口必须超时失败', async () => {
  const port = await fakeServer(() => {})
  const result = await probeOnce({ port, timeoutMs: 40 })
  assert.equal(result.ok, false)
  assert.match(result.error, /timeout|超时/i)
})

function probeFixture() {
  let clock = Date.parse('2026-10-10T08:00:00.000Z')
  let result = { ok: true }
  const monitor = createTunnelProbe({ now: () => clock, probe: async () => result })
  return {
    monitor,
    sample: async (ok) => {
      result = { ok, error: ok ? undefined : 'ECONNREFUSED' }
      clock += 60_000
      await monitor.tick()
      return monitor.snapshot()
    },
    advance: (milliseconds) => { clock += milliseconds },
  }
}

test('三失败才确认断开，最新失败与旧确认健康分开，恢复必须连续两成功', async () => {
  const fixture = probeFixture()
  assert.equal((await fixture.sample(true)).status, 'checking')
  assert.equal((await fixture.sample(true)).status, 'healthy')
  const firstFailure = await fixture.sample(false)
  assert.equal(firstFailure.ok, true)
  assert.equal(firstFailure.lastProbeOk, false)
  assert.equal(firstFailure.status, 'degraded')
  assert.equal((await fixture.sample(false)).down, false)
  const down = await fixture.sample(false)
  assert.equal(down.down, true)
  assert.equal(down.confirmedFailureCount, 3)
  assert.equal(down.firstFailureAt, firstFailure.lastProbeAt)
  assert.notEqual(down.firstFailureAt, down.since)
  const recovering = await fixture.sample(true)
  assert.equal(recovering.status, 'recovering')
  assert.equal(recovering.down, true)
  assert.equal(recovering.ok, false)
  const interrupted = await fixture.sample(false)
  assert.equal(interrupted.status, 'down')
  assert.equal(interrupted.confirmedFailureCount, 3)
  assert.equal(interrupted.consecutiveFails, 1)
  assert.equal((await fixture.sample(true)).down, true)
  const recovered = await fixture.sample(true)
  assert.equal(recovered.status, 'healthy')
  assert.equal(recovered.down, false)
  assert.equal(recovered.firstFailureAt, null)
})

test('旧健康样本过期后明确 stale/未知，不能继续输出 ok=true', async () => {
  const fixture = probeFixture()
  await fixture.sample(true)
  await fixture.sample(true)
  fixture.advance(fixture.monitor.snapshot().staleAfterMs + 1)
  const snapshot = fixture.monitor.snapshot()
  assert.equal(snapshot.status, 'stale')
  assert.equal(snapshot.fresh, false)
  assert.equal(snapshot.ok, null)
  assert.equal(snapshot.confirmedOk, true)
})

test('探针未能执行与实测失败分开，异常不冒充连续连接失败', async () => {
  const failedExecution = createTunnelProbe({ probe: async () => { throw new Error('private token must not be logged') } })
  await failedExecution.tick()
  assert.equal(failedExecution.snapshot().status, 'unknown')
  assert.equal(failedExecution.snapshot().lastProbeOk, null)
  assert.equal(failedExecution.snapshot().probeError, 'PROBE_EXECUTION_FAILED')
  assert.equal(failedExecution.snapshot().consecutiveFails, 0)
  assert.doesNotMatch(JSON.stringify(failedExecution.snapshot()), /private token/)
  const malformed = createTunnelProbe({ probe: async () => ({ ok: 'true' }) })
  await malformed.tick()
  assert.equal(malformed.snapshot().probeError, 'PROBE_EXECUTION_FAILED')
  const observedFailure = createTunnelProbe({ probe: async () => ({ ok: false, error: 'ECONNREFUSED' }) })
  await observedFailure.tick()
  assert.equal(observedFailure.snapshot().consecutiveFails, 1)
  assert.equal(observedFailure.snapshot().probeError, null)
})

test('配置无效时不执行探测且不让控制面进程崩溃；有效配置是正例锚', async () => {
  let calls = 0
  const invalid = createTunnelProbe({ recoveryThreshold: 1, intervalMs: NaN, probe: async () => { calls += 1; return { ok: true } } })
  await invalid.start()
  invalid.stop()
  assert.equal(calls, 0)
  assert.equal(invalid.snapshot().probeError, 'INVALID_PROBE_CONFIGURATION')
  assert.ok(invalid.snapshot().configurationErrors.includes('recoveryThreshold'))
  const valid = createTunnelProbe({ probe: async () => { calls += 1; return { ok: true } } })
  await valid.tick()
  await valid.tick()
  assert.equal(valid.snapshot().status, 'healthy')
  assert.equal(calls, 2)
})

test('环境配置在构造时读取，默认一分钟；备用状态不得伪装成云端已验收', async () => {
  const before = process.env.H_TUNNEL_PROBE_INTERVAL_MS
  process.env.H_TUNNEL_PROBE_INTERVAL_MS = '65000'
  try {
    assert.equal(createTunnelProbe().snapshot().intervalMs, 65_000)
  } finally {
    if (before === undefined) delete process.env.H_TUNNEL_PROBE_INTERVAL_MS
    else process.env.H_TUNNEL_PROBE_INTERVAL_MS = before
  }
  assert.equal(DEFAULT_TUNNEL_INTERVAL_MS, 60_000)
  const backup = createTunnelProbe().snapshot().backupVerification
  assert.equal(backup.observed, false)
  assert.equal(backup.status, 'unknown')
  assert.match(backup.reason, /external_authenticated_ssh/)
})

test('并发 tick 不重复建立探测连接', async () => {
  let calls = 0
  let release
  const monitor = createTunnelProbe({ probe: () => {
    calls += 1
    return new Promise((resolve) => { release = resolve })
  } })
  const first = monitor.tick()
  const second = monitor.tick()
  assert.equal(calls, 1)
  release({ ok: true })
  await Promise.all([first, second])
  assert.equal(monitor.snapshot().consecutiveSuccesses, 1)
})

test('Mesh 运维策略真退役旧探针：start 和 tick 都不建立连接，也不冒充健康', async () => {
  let calls = 0
  const monitor = createTunnelProbe({ maintenanceTransport: 'mesh', probe: async () => { calls += 1; return { ok: false } } })
  await monitor.start()
  await monitor.tick()
  monitor.stop()
  const snapshot = monitor.snapshot()
  assert.equal(calls, 0)
  assert.equal(snapshot.status, 'retired')
  assert.equal(snapshot.enabled, false)
  assert.equal(snapshot.ok, null)
  assert.equal(snapshot.down, false)
  assert.equal(snapshot.lastProbeAt, null)
  assert.equal(snapshot.lastProbeOk, null)
  assert.equal(snapshot.backupVerification.observed, false)
  assert.equal(snapshot.backupVerification.status, 'unknown')
  const active = createTunnelProbe({ maintenanceTransport: 'frp', probe: async () => { calls += 1; return { ok: false } } })
  await active.tick()
  assert.equal(calls, 1)
  assert.equal(active.snapshot().enabled, true)
})

test('未知运维策略拒绝探测，不按拼错的 Mesh 配置静默退役', async () => {
  let calls = 0
  const monitor = createTunnelProbe({ maintenanceTransport: 'meshh', probe: async () => { calls += 1; return { ok: true } } })
  await monitor.start()
  monitor.stop()
  assert.equal(calls, 0)
  assert.equal(monitor.snapshot().status, 'unknown')
  assert.ok(monitor.snapshot().configurationErrors.includes('maintenanceTransport'))
  assert.equal(monitor.snapshot().probeError, 'INVALID_PROBE_CONFIGURATION')
})

after(() => {
  for (const s of servers) {
    try {
      s.close()
    } catch {
      /* 已关 */
    }
  }
})
