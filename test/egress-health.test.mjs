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
  const conn = async (host, port) => {
    calls.push({ host, port })
    const step = script.shift()
    if (step instanceof Error) throw step
    return {
      write() {},
      async readLine() {
        return step
      },
      destroy() {},
    }
  }
  conn.calls = calls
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
