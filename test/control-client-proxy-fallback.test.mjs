// 2026-09-22 · 控制面调用直连失败时改走代理兜底（真机：公司出口封 443 九分钟，
// curl 走代理通、Node fetch 直连全挂 → 续租失败 → 17 个 Bot 被拆线）。
// 规则：①只有传输层失败才换路，业务 4xx 原样抛；②直连失败后 60s 内先走代理（省掉
// 每次 15s 直连超时），窗口过了再试直连；③没配代理 / 控制面主机在 NO_PROXY → 不兜底。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlClient, CONTROL_PROXY_STICKY_MS } from '../lib/control-client.mjs'

const okRes = (data = { ok: true, users: [] }) => ({ ok: true, status: 200, json: async () => data })
const httpRes = (status, data) => ({ ok: false, status, json: async () => data })

function harness({ direct, proxy, proxyUrl = 'http://127.0.0.1:10808', env } = {}) {
  const calls = { direct: 0, proxy: 0 }
  const logs = []
  let clock = 1_000_000
  const client = createControlClient({
    baseUrl: 'https://ctl.example.test',
    token: 'tok',
    log: (...a) => logs.push(a.join(' ')),
    fetchImpl: async (url, init) => {
      calls.direct += 1
      return direct(url, init)
    },
    proxyFetchImpl: async (url, opts) => {
      calls.proxy += 1
      return proxy(url, opts)
    },
    proxyUrl,
    now: () => clock,
  })
  return { client, calls, logs, advance: (ms) => (clock += ms) }
}

test('直连传输层失败 → 走代理成功，结果照常返回；代理调用带同一套方法/头/体', async () => {
  const seen = []
  const h = harness({
    direct: async () => {
      throw new TypeError('fetch failed')
    },
    proxy: async (url, opts) => {
      seen.push({ url, method: opts.method, auth: opts.headers?.Authorization, body: opts.body, proxyUrl: opts.proxyUrl })
      return okRes({ ok: true, lease: { leaseId: 'L1' } })
    },
  })
  const r = await h.client.renewAppPlacement({ appId: 'a', site: 's', instanceId: 'i', leaseId: 'L0', ttlMs: 60000 })
  assert.equal(r.lease.leaseId, 'L1')
  assert.deepEqual({ direct: h.calls.direct, proxy: h.calls.proxy }, { direct: 1, proxy: 1 })
  assert.equal(seen[0].url, 'https://ctl.example.test/internal/app-placement/renew')
  assert.equal(seen[0].method, 'POST')
  assert.equal(seen[0].auth, 'Bearer tok')
  assert.equal(seen[0].proxyUrl, 'http://127.0.0.1:10808')
  assert.match(seen[0].body, /"leaseId":"L0"/)
  assert.ok(h.logs.some((l) => l.includes('改走代理兜底')), '切换要留日志')
})

test('业务错误（控制面答复了 4xx）绝不走代理，错误带 status 原样抛', async () => {
  const h = harness({
    direct: async () => httpRes(409, { ok: false, error: 'app lease held' }),
    proxy: async () => okRes(),
  })
  await assert.rejects(h.client.renewAppPlacement({ appId: 'a' }), (err) => {
    assert.equal(err.status, 409)
    assert.match(err.message, /app lease held/)
    return true
  })
  assert.equal(h.calls.proxy, 0)
})

test('直连超时（AbortSignal 文案）也算传输层失败 → 代理兜底', async () => {
  const h = harness({
    direct: async () => {
      throw new Error('The operation was aborted due to timeout')
    },
    proxy: async () => okRes(),
  })
  await h.client.fetchUsers()
  assert.equal(h.calls.proxy, 1)
})

test('粘性：直连失败后 60s 内先走代理（不再每次先吃 15s 超时）；窗口过了先试直连，直连恢复则清零', async () => {
  let directDown = true
  const h = harness({
    direct: async () => {
      if (directDown) throw new TypeError('fetch failed')
      return okRes()
    },
    proxy: async () => okRes(),
  })
  await h.client.fetchUsers() // direct fail → proxy
  assert.deepEqual({ d: h.calls.direct, p: h.calls.proxy }, { d: 1, p: 1 })
  await h.client.fetchUsers() // sticky：直接走代理，不碰直连
  assert.deepEqual({ d: h.calls.direct, p: h.calls.proxy }, { d: 1, p: 2 })
  h.advance(CONTROL_PROXY_STICKY_MS + 1)
  directDown = false
  await h.client.fetchUsers() // 窗口过了：先试直连，成功 → 清零
  assert.deepEqual({ d: h.calls.direct, p: h.calls.proxy }, { d: 2, p: 2 })
  assert.ok(h.logs.some((l) => l.includes('direct recovered')))
  await h.client.fetchUsers() // 已恢复直连
  assert.deepEqual({ d: h.calls.direct, p: h.calls.proxy }, { d: 3, p: 2 })
})

test('粘性窗口内代理也失败 → 再试直连；两路都失败抛最后一个错', async () => {
  const h = harness({
    direct: async () => {
      throw new TypeError('fetch failed')
    },
    proxy: async () => {
      throw new Error('fetch failed (proxy CONNECT 502)')
    },
  })
  await assert.rejects(h.client.fetchUsers(), /fetch failed/)
  assert.deepEqual({ d: h.calls.direct, p: h.calls.proxy }, { d: 1, p: 1 })
  await assert.rejects(h.client.fetchUsers(), /fetch failed/) // sticky：proxy → direct
  assert.deepEqual({ d: h.calls.direct, p: h.calls.proxy }, { d: 2, p: 2 })
})

test('没配代理 → 直连失败原样抛，不碰代理', async () => {
  const h = harness({
    direct: async () => {
      throw new TypeError('fetch failed')
    },
    proxy: async () => okRes(),
    proxyUrl: null,
  })
  await assert.rejects(h.client.fetchUsers(), /fetch failed/)
  assert.equal(h.calls.proxy, 0)
})

test('控制面主机命中 NO_PROXY → 不兜底（与 curl 同口径）', async () => {
  const saved = process.env.NO_PROXY
  process.env.NO_PROXY = 'localhost,.example.test'
  try {
    const h = harness({
      direct: async () => {
        throw new TypeError('fetch failed')
      },
      proxy: async () => okRes(),
    })
    await assert.rejects(h.client.fetchUsers(), /fetch failed/)
    assert.equal(h.calls.proxy, 0)
  } finally {
    if (saved === undefined) delete process.env.NO_PROXY
    else process.env.NO_PROXY = saved
  }
})

test('默认注入：不传 proxyUrl 时按环境变量取，H_CONTROL_PROXY_FALLBACK=0 关掉', async () => {
  const savedP = process.env.HTTPS_PROXY
  const savedF = process.env.H_CONTROL_PROXY_FALLBACK
  process.env.HTTPS_PROXY = 'http://127.0.0.1:10808'
  process.env.H_CONTROL_PROXY_FALLBACK = '0'
  try {
    let proxyCalls = 0
    const client = createControlClient({
      baseUrl: 'https://ctl.example.test',
      token: 'tok',
      fetchImpl: async () => {
        throw new TypeError('fetch failed')
      },
      proxyFetchImpl: async () => {
        proxyCalls += 1
        return okRes()
      },
    })
    await assert.rejects(client.fetchUsers(), /fetch failed/)
    assert.equal(proxyCalls, 0, '开关关着不许兜底')
  } finally {
    if (savedP === undefined) delete process.env.HTTPS_PROXY
    else process.env.HTTPS_PROXY = savedP
    if (savedF === undefined) delete process.env.H_CONTROL_PROXY_FALLBACK
    else process.env.H_CONTROL_PROXY_FALLBACK = savedF
  }
})
