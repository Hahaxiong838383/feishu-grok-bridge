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
import { probeOnce } from '../lib/tunnel-probe.mjs'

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

after(() => {
  for (const s of servers) {
    try {
      s.close()
    } catch {
      /* 已关 */
    }
  }
})
