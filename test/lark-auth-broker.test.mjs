import test from 'node:test'
import assert from 'node:assert/strict'
import { createLarkAuthBroker, parseLarkAuthStart } from '../lib/lark-auth-broker.mjs'

test('解析 lark-cli no-wait 返回值', () => {
  const out = parseLarkAuthStart(JSON.stringify({
    device_code: 'secret-device-code',
    expires_in: 600,
    verification_url: 'https://open.feishu.cn/page/cli?user_code=ABCD-EFGH',
  }))
  assert.equal(out.deviceCode, 'secret-device-code')
  assert.equal(out.expiresIn, 600)
  assert.match(out.url, /^https:\/\/open\.feishu\.cn\/page\/cli\?/)
})

test('同一用户复用未过期授权流，且完成后回调', async () => {
  const calls = []
  let finishPoll
  const pollDone = new Promise((resolve) => { finishPoll = resolve })
  const broker = createLarkAuthBroker({
    now: () => 1_000,
    run: async ({ args }) => {
      calls.push(args)
      if (args.includes('--no-wait')) {
        return JSON.stringify({
          device_code: 'device-code',
          expires_in: 600,
          verification_url: 'https://open.feishu.cn/page/cli?user_code=ABCD-EFGH',
        })
      }
      await pollDone
      return '{}'
    },
  })
  const completed = []
  const first = await broker.start({ uid: 'u1', userRoot: '/tmp/u1', onComplete: (x) => completed.push(x) })
  const second = await broker.start({ uid: 'u1', userRoot: '/tmp/u1' })
  assert.equal(first.reused, false)
  assert.equal(second.reused, true)
  assert.equal(calls.filter((x) => x.includes('--no-wait')).length, 1)
  finishPoll()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(completed, [{ ok: true }])
})
