/**
 * 出口健康探针（2026-09-11 事故后加）：
 * 事故里 xray 的回落目标指向一个失效地址，模型调用全挂，但 healthz 一直 18/18 connected——
 * 因为飞书流量在 NO_PROXY 白名单里不走代理。「Bot 在线」证明不了「模型调用通」。
 * 这个探针复刻生产路径：对本机代理发 CONNECT，看它能不能把隧道建到上游。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createEgressHealth } from '../lib/egress-health.mjs'

function fakeConnect(script) {
  const calls = []
  const tlsCalls = []
  const conn = async (host, port) => {
    calls.push({ host, port })
    const step = script.shift()
    if (step instanceof Error) throw step
    const line = typeof step === 'string' ? step : step.line
    const tlsError = typeof step === 'string' ? null : step.tlsError
    return {
      write() {},
      async readLine() {
        return line
      },
      async startTls(servername) {
        tlsCalls.push(servername)
        if (tlsError) throw tlsError
        return true
      },
      destroy() {},
    }
  }
  conn.calls = calls
  conn.tlsCalls = tlsCalls
  return conn
}

test('没配代理时 fail-open：不探、不判死', async () => {
  const h = createEgressHealth({ proxy: '', connect: fakeConnect([]) })
  const r = await h.probeOnce()
  assert.equal(r.ok, true)
  assert.equal(r.skipped, 'no-proxy')
  assert.equal(h.isDown(), false)
  assert.equal(h.snapshot().enabled, false)
})

test('CONNECT 返回 200 → 健康；探的是代理地址不是目标地址', async () => {
  const connect = fakeConnect(['HTTP/1.1 200 Connection established'])
  const h = createEgressHealth({ proxy: 'http://127.0.0.1:10808', target: 'up.example:443', connect })
  const r = await h.probeOnce()
  assert.equal(r.ok, true)
  assert.equal(h.isDown(), false)
  assert.deepEqual(connect.calls[0], { host: '127.0.0.1', port: 10808 })
})

test('连续失败到阈值才判死（单次抖动不拉闸）', async () => {
  const connect = fakeConnect([new Error('ECONNREFUSED'), new Error('ECONNREFUSED'), 'HTTP/1.1 200 ok'])
  const h = createEgressHealth({ proxy: 'http://127.0.0.1:10808', connect, failThreshold: 2 })
  await h.probeOnce()
  assert.equal(h.isDown(), false, '第 1 次失败不应判死')
  await h.probeOnce()
  assert.equal(h.isDown(), true, '第 2 次失败应判死')
  await h.probeOnce()
  assert.equal(h.isDown(), false, '一次成功即恢复')
})

test('非 200 的应答（如代理 502）也算失败', async () => {
  const connect = fakeConnect(['HTTP/1.1 502 Bad Gateway', 'HTTP/1.1 502 Bad Gateway'])
  const h = createEgressHealth({ proxy: 'http://127.0.0.1:10808', connect, failThreshold: 2 })
  await h.probeOnce()
  await h.probeOnce()
  assert.equal(h.isDown(), true)
  assert.match(h.snapshot().lastError, /502/)
})

test('snapshot 暴露机制字段：翻转时刻、连续失败数、探测次数', async () => {
  let t = 1000
  const connect = fakeConnect([new Error('boom'), new Error('boom'), 'HTTP/1.1 200 ok'])
  const h = createEgressHealth({ proxy: 'http://127.0.0.1:10808', connect, failThreshold: 2, now: () => (t += 1000) })
  await h.probeOnce()
  await h.probeOnce()
  const down = h.snapshot()
  assert.equal(down.ok, false)
  assert.equal(down.consecutiveFails, 2)
  assert.ok(down.downSince, 'downSince 应有值')
  await h.probeOnce()
  const up = h.snapshot()
  assert.equal(up.ok, true)
  assert.equal(up.consecutiveFails, 0)
  assert.equal(up.downSince, null)
  assert.equal(up.checks, 3)
})

test('探针自身抛错不传染调用方（gate 永远 fail-open）', async () => {
  const h = createEgressHealth({
    proxy: 'http://127.0.0.1:10808',
    connect: () => {
      throw new Error('boom')
    },
    failThreshold: 99,
  })
  const r = await h.probeOnce()
  assert.equal(r.ok, false)
  assert.equal(h.isDown(), false, '未到阈值不判死')
})

test('gate 关闭时只观测不拦截', async () => {
  const connect = fakeConnect([new Error('x'), new Error('x')])
  const h = createEgressHealth({ proxy: 'http://127.0.0.1:10808', connect, failThreshold: 1, gate: false })
  await h.probeOnce()
  assert.equal(h.snapshot().ok, false, '仍然如实记录不健康')
  assert.equal(h.isDown(), false, 'gate=false 时不对外宣称 down')
})


test('真故障回放：CONNECT 回 200 但 TLS 握不上 → 必须判失败（2026-09-11 事故形态）', async () => {
  // 代理对 CONNECT 先回 200 再去建上游，隧道建不起来它不会改口。
  // 只验 CONNECT 的探针在这种故障下恒绿——那是没有区分力的锚。
  const connect = fakeConnect([
    { line: 'HTTP/1.1 200 Connection established', tlsError: new Error('socket hang up') },
    { line: 'HTTP/1.1 200 Connection established', tlsError: new Error('socket hang up') },
  ])
  const h = createEgressHealth({ proxy: 'http://127.0.0.1:10808', target: 'up.example:443', connect, failThreshold: 2 })
  await h.probeOnce()
  await h.probeOnce()
  assert.equal(h.isDown(), true)
  assert.match(h.snapshot().lastError, /hang up/)
  assert.deepEqual(connect.tlsCalls, ['up.example', 'up.example'], 'TLS 的 servername 取目标主机名')
})

test('Grok 与 Antigravity 独立探测，单侧不可达不阻断另一引擎', async () => {
  const { createEngineEgress } = await import('../lib/egress-health.mjs')
  const tunnel = fakeConnect(['HTTP/1.1 502', 'HTTP/1.1 502', 'HTTP/1.1 200', 'HTTP/1.1 200', 'HTTP/1.1 502', 'HTTP/1.1 502'])
  const probes = createEngineEgress({ proxy: 'http://localhost:10808', connect: tunnel, gate: true, failThreshold: 2 })
  const grok = probes.forEngine('grok')
  const agy = probes.forEngine('antigravity')
  assert.equal(probes.forEngine(undefined), grok)
  assert.equal(probes.forEngine('kimi'), null)
  assert.equal(probes.forEngine('other'), null)
  await grok.probeOnce()
  await grok.probeOnce()
  await agy.probeOnce()
  assert.equal(grok.isDown(), true)
  assert.equal(agy.isDown(), false)
  await grok.probeOnce()
  await agy.probeOnce()
  await agy.probeOnce()
  assert.equal(agy.isDown(), true)
  assert.equal(grok.isDown(), false)
  assert.deepEqual(tunnel.tlsCalls, ['daily-cloudcode-pa.googleapis.com', 'cli-chat-proxy.grok.com'])
})
