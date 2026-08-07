// P1：把公告发布管道从「上线公告」这一个触发器里拆出来。
// 这批断言钉的是**发布这一棒本身**的保证，与「什么事件触发」无关——
// 因为接下来事故通报（H-0080）和新手引导（H-0049）会共用它。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createAnnouncementPublisher } from '../lib/announcement-publisher.mjs'

const TOKEN = 'x'.repeat(40)
const payload = { announcementId: 'demo-1', title: 't', purpose: 'p', expectedEffect: 'e', audience: {} }

function stubFetch(handler) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url, init })
    return handler(url, init, calls.length)
  }
  impl.calls = calls
  return impl
}
const ok = (body = { ok: true, created: true }) =>
  ({ ok: true, status: 200, json: async () => body })

test('凭据不合格直接拒绝构造——绝不带着半截凭据去打生产', () => {
  assert.throws(() => createAnnouncementPublisher({ baseUrl: '', token: TOKEN }), /baseUrl/)
  assert.throws(() => createAnnouncementPublisher({ baseUrl: 'http://c', token: 'short' }), /token/)
})

test('publish 打到 publish 路由、带 Bearer、发的就是原样载荷', async () => {
  const fetchImpl = stubFetch(() => ok())
  const p = createAnnouncementPublisher({ baseUrl: 'http://control/', token: TOKEN, fetchImpl })
  const r = await p.publish(payload)
  assert.equal(fetchImpl.calls.length, 1)
  const { url, init } = fetchImpl.calls[0]
  // baseUrl 末尾斜杠要被规整掉，否则会打出 //internal 这种路径
  assert.equal(url, 'http://control/internal/release-announcements/publish')
  assert.equal(init.method, 'POST')
  assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`)
  assert.deepEqual(JSON.parse(init.body), payload)
  assert.deepEqual(r, { announcementId: 'demo-1', created: true })
})

test('created=false 是幂等命中，不是失败', async () => {
  const p = createAnnouncementPublisher({
    baseUrl: 'http://control', token: TOKEN,
    fetchImpl: stubFetch(() => ok({ ok: true, created: false })),
  })
  assert.deepEqual(await p.publish(payload), { announcementId: 'demo-1', created: false })
})

test('HTTP 非 2xx / body.ok 非真都要抛，且**错误信息不得回显响应体与 token**', async () => {
  // 控制面的错误对象可能把请求头原样带回来，整体 dump 就是把 token 写进日志
  const leaky = { ok: false, error: 'boom', echo: { authorization: `Bearer ${TOKEN}` } }
  for (const res of [
    { ok: false, status: 500, json: async () => leaky },
    { ok: true, status: 200, json: async () => leaky },
  ]) {
    const p = createAnnouncementPublisher({ baseUrl: 'http://c', token: TOKEN, fetchImpl: stubFetch(() => res) })
    const err = await p.publish(payload).then(() => null, (e) => e)
    assert.ok(err, '必须抛错')
    assert.ok(!err.message.includes(TOKEN), 'token 泄进了错误信息')
    assert.ok(!err.message.includes('authorization'), '响应体被整体 dump 了')
    assert.match(err.message, /demo-1/, '错误信息要指得出是哪条公告')
  }
})

test('响应体不是 JSON 时按失败处理，不能当成功放过去', async () => {
  const p = createAnnouncementPublisher({
    baseUrl: 'http://c', token: TOKEN,
    fetchImpl: stubFetch(() => ({ ok: true, status: 200, json: async () => { throw new Error('not json') } })),
  })
  await assert.rejects(() => p.publish(payload), /demo-1/)
})

test('publishAll 串行发布，逐条返回结果', async () => {
  const fetchImpl = stubFetch((_u, _i, n) => ok({ ok: true, created: n === 1 }))
  const p = createAnnouncementPublisher({ baseUrl: 'http://c', token: TOKEN, fetchImpl })
  const rs = await p.publishAll([payload, { ...payload, announcementId: 'demo-2' }])
  assert.deepEqual(rs, [
    { announcementId: 'demo-1', created: true },
    { announcementId: 'demo-2', created: false },
  ])
})

test('publishAll 中途失败立即停，**不继续发后面的**——半截广播比不广播更糟', async () => {
  const fetchImpl = stubFetch((_u, _i, n) =>
    n === 1 ? ok() : { ok: false, status: 500, json: async () => ({ ok: false, error: 'boom' }) })
  const p = createAnnouncementPublisher({ baseUrl: 'http://c', token: TOKEN, fetchImpl })
  await assert.rejects(() => p.publishAll([payload, { ...payload, announcementId: 'demo-2' }, { ...payload, announcementId: 'demo-3' }]))
  assert.equal(fetchImpl.calls.length, 2, '第 3 条不该被发出去')
})

test('dryRun 一个字节都不发出去', async () => {
  const fetchImpl = stubFetch(() => ok())
  const p = createAnnouncementPublisher({ baseUrl: 'http://c', token: TOKEN, fetchImpl, dryRun: true })
  const rs = await p.publishAll([payload])
  assert.equal(fetchImpl.calls.length, 0, 'dryRun 竟然真发了网络请求')
  assert.deepEqual(rs, [{ announcementId: 'demo-1', dryRun: true, created: false }])
})

test('传输层异常（超时/连不上）也要抛，且带得出公告 id', async () => {
  const p = createAnnouncementPublisher({
    baseUrl: 'http://c', token: TOKEN,
    fetchImpl: stubFetch(() => { throw new Error('ECONNREFUSED 127.0.0.1:1') }),
  })
  await assert.rejects(() => p.publish(payload), /demo-1/)
})
