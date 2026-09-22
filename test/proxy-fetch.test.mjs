// 2026-09-22 · 控制面调用的代理兜底：经 HTTP CONNECT 隧道发请求（不引第三方包）。
// 用本地假代理（http 'connect' 事件 → net.connect 目标 → 管道）+ 本地 http 目标验证：
// 请求方法/路径/头/体原样到达，响应状态与 JSON 原样回来；CONNECT 非 200 与目标不可达
// 都以「fetch failed」开头（下游 isControlTransportError 靠这个词分类）。
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { connectViaHttpProxy, fetchViaProxy, hostInNoProxy, pickProxyUrl } from '../lib/proxy-fetch.mjs'

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

async function fakeProxy({ connectStatus = 200 } = {}) {
  const seen = []
  const server = http.createServer((req, res) => {
    res.statusCode = 400
    res.end('only CONNECT')
  })
  server.on('connect', (req, clientSocket, head) => {
    seen.push(req.url)
    if (connectStatus !== 200) {
      clientSocket.end(`HTTP/1.1 ${connectStatus} Forbidden\r\n\r\n`)
      return
    }
    const [host, port] = req.url.split(':')
    const upstream = net.connect(Number(port), host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head?.length) upstream.write(head)
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    upstream.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstream.destroy())
  })
  const port = await listen(server)
  return { url: `http://127.0.0.1:${port}`, seen, close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)) } }
}

async function fakeTarget() {
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      res.statusCode = req.url.startsWith('/boom') ? 503 : 200
      res.end(
        JSON.stringify({
          ok: res.statusCode === 200,
          method: req.method,
          url: req.url,
          auth: req.headers.authorization || '',
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      )
    })
  })
  const port = await listen(server)
  return { origin: `http://127.0.0.1:${port}`, close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)) } }
}

test('CONNECT 隧道：方法/路径/查询/头/JSON 体原样到达目标，响应原样回来', async () => {
  const proxy = await fakeProxy()
  const target = await fakeTarget()
  try {
    const res = await fetchViaProxy(`${target.origin}/internal/x?y=1`, {
      method: 'POST',
      headers: { Authorization: 'Bearer t-1', 'Content-Type': 'application/json' },
      body: { a: 1 },
      proxyUrl: proxy.url,
      timeoutMs: 3000,
    })
    assert.equal(res.ok, true)
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.deepEqual(data, { ok: true, method: 'POST', url: '/internal/x?y=1', auth: 'Bearer t-1', body: '{"a":1}' })
    assert.equal(proxy.seen.length, 1)
    assert.match(proxy.seen[0], /^127\.0\.0\.1:\d+$/, '代理必须收到对目标 host:port 的 CONNECT')
  } finally {
    await proxy.close()
    await target.close()
  }
})

test('目标答复非 2xx：ok=false 且 status 原样（业务错误不伪装成传输失败）', async () => {
  const proxy = await fakeProxy()
  const target = await fakeTarget()
  try {
    const res = await fetchViaProxy(`${target.origin}/boom`, { proxyUrl: proxy.url, timeoutMs: 3000 })
    assert.equal(res.ok, false)
    assert.equal(res.status, 503)
    assert.equal((await res.json()).ok, false)
  } finally {
    await proxy.close()
    await target.close()
  }
})

test('代理拒绝 CONNECT（非 200）→ 抛「fetch failed」开头的错误', async () => {
  const proxy = await fakeProxy({ connectStatus: 403 })
  try {
    await assert.rejects(
      connectViaHttpProxy({ proxyUrl: proxy.url, host: '127.0.0.1', port: 9, timeoutMs: 2000 }),
      /^Error: fetch failed \(proxy CONNECT 403\)/,
    )
  } finally {
    await proxy.close()
  }
})

test('代理本身不可达 → 抛「fetch failed」开头的错误', async () => {
  const dead = net.createServer()
  const port = await new Promise((r) => dead.listen(0, '127.0.0.1', () => r(dead.address().port)))
  await new Promise((r) => dead.close(r))
  await assert.rejects(
    fetchViaProxy('http://127.0.0.1:9/x', { proxyUrl: `http://127.0.0.1:${port}`, timeoutMs: 2000 }),
    /fetch failed/,
  )
})

test('pickProxyUrl：与 curl 同优先级，只认 http 代理；NO_PROXY 语义与 curl 一致', () => {
  assert.equal(pickProxyUrl({ HTTPS_PROXY: 'http://127.0.0.1:10808', HTTP_PROXY: 'http://1.1.1.1:1' }), 'http://127.0.0.1:10808')
  assert.equal(pickProxyUrl({ http_proxy: 'http://127.0.0.1:10808' }), 'http://127.0.0.1:10808')
  assert.equal(pickProxyUrl({ ALL_PROXY: 'socks5h://127.0.0.1:10808' }), null, 'socks 不接')
  assert.equal(pickProxyUrl({}), null)
  const env = { NO_PROXY: 'localhost,127.0.0.1,.hahaxiong.cc,feishu.cn' }
  assert.equal(hostInNoProxy('ai.kidshub.cn', env), false, '控制面主机不在 NO_PROXY → 允许兜底')
  assert.equal(hostInNoProxy('x.hahaxiong.cc', env), true)
  assert.equal(hostInNoProxy('hahaxiong.cc', env), true)
  assert.equal(hostInNoProxy('open.feishu.cn', env), true)
  assert.equal(hostInNoProxy('feishu.cn', env), true)
  assert.equal(hostInNoProxy('anything', { NO_PROXY: '*' }), true)
  assert.equal(hostInNoProxy('ai.kidshub.cn', {}), false)
})
