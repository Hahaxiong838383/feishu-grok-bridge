/**
 * 发送重试策略测试（2026-07-27 路宁卡片故障后加）。
 *
 * 锁两件事：
 *  ① **内容类 4xx 首次即放弃**——重试必然同样结果，白等三轮退避期间用户
 *     那边一片死寂（实测 ~4 秒），降级路径被硬生生推迟。
 *  ② **429/限流仍然重试**——它也是 4xx，但等一下真的会好，不能被①误伤。
 *
 * 跑：node --test test/send-rate.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSendRateLimiter } from '../lib/send-rate.mjs'

/** 造一个 axios 风格的 HTTP 错误（SDK 抛出来就长这样）。 */
function httpErr(status, code, msg) {
  const e = new Error(`Request failed with status code ${status}`)
  e.response = { status, data: { code, msg } }
  return e
}

const quiet = { minIntervalMs: 0, log: () => {} }

test('内容类 400 首次即放弃：只调用一次，不做退避重试', async () => {
  const lim = createSendRateLimiter(quiet)
  let calls = 0
  const t0 = Date.now()
  await assert.rejects(
    lim.schedule(async () => {
      calls += 1
      // 真实故障串：卡片含图片但没传 image_key
      throw httpErr(400, 230099, 'Failed to create card content, ext=ErrCode: 11310')
    }, 'sendCard'),
  )
  assert.equal(calls, 1, `400 被重试了 ${calls} 次——用户要为此白等几秒`)
  assert.ok(Date.now() - t0 < 300, '不该有退避等待')
})

test('429 / 限流仍然重试（4xx 规则不得误伤它）', async () => {
  const lim = createSendRateLimiter({ ...quiet, maxTries: 3 })
  let calls = 0
  const r = await lim.schedule(async () => {
    calls += 1
    if (calls < 3) throw httpErr(429, 99991400, 'too many request')
    return 'ok'
  }, 'sendText')
  assert.equal(r, 'ok')
  assert.equal(calls, 3, '限流应当重试到成功')
})

test('5xx 与网络抖动仍然重试', async () => {
  const lim = createSendRateLimiter({ ...quiet, maxTries: 3 })
  let calls = 0
  await lim.schedule(async () => {
    calls += 1
    if (calls < 2) throw httpErr(502, 0, 'bad gateway')
    return 'ok'
  })
  assert.equal(calls, 2, '5xx 应重试')

  let netCalls = 0
  const lim2 = createSendRateLimiter({ ...quiet, maxTries: 3 })
  await lim2.schedule(async () => {
    netCalls += 1
    if (netCalls < 2) {
      const e = new Error('socket hang up')
      e.code = 'ECONNRESET' // Node 网络错误码是字符串，不能被当成飞书业务码
      throw e
    }
    return 'ok'
  })
  assert.equal(netCalls, 2, '网络抖动应重试')
})

test('errInfo：从 axios 包装里抠出飞书 code/msg，字符串系统码单独归位', () => {
  const lim = createSendRateLimiter(quiet)
  const a = lim.errInfo(httpErr(400, 230099, 'the card contains images but no imagekey is passed in'))
  assert.equal(a.httpStatus, 400)
  assert.equal(a.code, 230099)
  assert.match(a.msg, /imagekey/)

  const net = new Error('socket hang up')
  net.code = 'ECONNRESET'
  const b = lim.errInfo(net)
  assert.equal(b.sysCode, 'ECONNRESET')
  assert.equal(b.code, null, '字符串系统码不能被误当成飞书业务码')
})

test('isRetryable 判据总表', () => {
  const lim = createSendRateLimiter(quiet)
  assert.equal(lim.isRetryable(httpErr(400, 230099, 'card content')), false)
  assert.equal(lim.isRetryable(httpErr(403, 99991672, 'no permission')), false)
  assert.equal(lim.isRetryable(httpErr(404, 0, 'not found')), false)
  assert.equal(lim.isRetryable(httpErr(429, 99991400, 'rate limited')), true)
  assert.equal(lim.isRetryable(httpErr(500, 0, 'server error')), true)
  assert.equal(lim.isRetryable(new Error('timeout of 5000ms exceeded')), true, '无 HTTP 状态的未知错误保守重试')
})
