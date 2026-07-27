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

test('接受新版飞书 device-flow 验证地址', () => {
  const out = parseLarkAuthStart(JSON.stringify({
    device_code: 'new-device-code',
    expires_in: 600,
    verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=ABCD-EFGH',
  }))
  assert.equal(out.deviceCode, 'new-device-code')
  assert.match(out.url, /^https:\/\/accounts\.feishu\.cn\/oauth\/v1\/device\/verify\?/)
})

test('拒绝伪造的飞书授权地址', () => {
  assert.throws(() => parseLarkAuthStart(JSON.stringify({
    device_code: 'device-code',
    expires_in: 600,
    verification_url: 'https://accounts.feishu.cn.evil.example/oauth/v1/device/verify?user_code=ABCD-EFGH',
  })), /missing device code or verification URL/)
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

test('精确 scope 通过 --scope 申请，且不同 scope 不错误复用', async () => {
  const calls = []
  const broker = createLarkAuthBroker({
    now: () => 1_000,
    run: async ({ args }) => {
      calls.push(args)
      if (args.includes('--no-wait')) {
        return JSON.stringify({
          device_code: `device-${calls.length}`,
          expires_in: 600,
          verification_url: `https://open.feishu.cn/page/cli?user_code=FLOW-${calls.length}`,
        })
      }
      return '{}'
    },
  })
  await broker.start({ uid: 'u1', userRoot: '/tmp/u1', scopes: ['performance:performance:readonly'] })
  await broker.start({ uid: 'u1', userRoot: '/tmp/u1', scopes: ['contact:user:search'] })
  const starts = calls.filter((x) => x.includes('--no-wait'))
  assert.equal(starts.length, 2)
  assert.deepEqual(
    starts[0].slice(0, 6),
    ['auth', 'login', '--scope', 'performance:performance:readonly', '--no-wait', '--json'],
  )
})
