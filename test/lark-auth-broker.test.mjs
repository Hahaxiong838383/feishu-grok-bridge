import test from 'node:test'
import assert from 'node:assert/strict'
import { createLarkAuthBroker, parseLarkAuthStart } from '../lib/lark-auth-broker.mjs'

test('解析 lark-cli no-wait 返回值', () => {
  const out = parseLarkAuthStart(JSON.stringify({
    device_code: 'secret-device-code',
    expires_in: 600,
    verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=flow&user_code=ABCD-EFGH',
  }))
  assert.equal(out.deviceCode, 'secret-device-code')
  assert.equal(out.expiresIn, 600)
  assert.match(out.url, /^https:\/\/accounts\.feishu\.cn\/oauth\/v1\/device\/verify\?/)
})

test('接受新版飞书 device-flow 验证地址', () => {
  const out = parseLarkAuthStart(JSON.stringify({
    device_code: 'new-device-code',
    expires_in: 600,
    verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=flow&user_code=ABCD-EFGH',
  }))
  assert.equal(out.deviceCode, 'new-device-code')
  assert.match(out.url, /^https:\/\/accounts\.feishu\.cn\/oauth\/v1\/device\/verify\?/)
})

test('拒绝会进入选择或创建 Bot 的旧 CLI 通用页面', () => {
  assert.throws(() => parseLarkAuthStart(JSON.stringify({
    device_code: 'legacy-device-code',
    expires_in: 600,
    verification_url: 'https://open.feishu.cn/page/cli?user_code=ABCD-EFGH',
  })), /missing device code or verification URL/)
})

test('拒绝伪造的飞书授权地址', () => {
  assert.throws(() => parseLarkAuthStart(JSON.stringify({
    device_code: 'device-code',
    expires_in: 600,
    verification_url: 'https://accounts.feishu.cn.evil.example/oauth/v1/device/verify?user_code=ABCD-EFGH',
  })), /missing device code or verification URL/)
})

test('同一用户复用未过期授权流，且所有等待任务都收到完成回调', async () => {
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
          verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=flow&user_code=ABCD-EFGH',
        })
      }
      await pollDone
      return '{}'
    },
  })
  const completed = []
  const first = await broker.start({ uid: 'u1', userRoot: '/tmp/u1', onComplete: (x) => completed.push(x) })
  const second = await broker.start({ uid: 'u1', userRoot: '/tmp/u1', onComplete: (x) => completed.push(x) })
  assert.equal(first.reused, false)
  assert.equal(second.reused, true)
  assert.equal(calls.filter((x) => x.includes('--no-wait')).length, 1)
  finishPoll()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(completed, [{ ok: true }, { ok: true }])
})

test('没有可识别 domain/scope 时使用官方推荐权限，不再误写死通讯录', async () => {
  const calls = []
  const broker = createLarkAuthBroker({
    run: async ({ args }) => {
      calls.push(args)
      if (args.includes('--no-wait')) {
        return JSON.stringify({
          device_code: 'device-code',
          expires_in: 600,
          verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=flow&user_code=ABCD-EFGH',
        })
      }
      return '{}'
    },
  })
  await broker.start({ uid: 'u1', userRoot: '/tmp/u1' })
  const start = calls.find((args) => args.includes('--no-wait'))
  assert.deepEqual(start, ['auth', 'login', '--recommend', '--no-wait', '--json'])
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
          verification_url: `https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=flow-${calls.length}&user_code=FLOW-${calls.length}`,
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

test('发卡请求落盘：记 domains/scopes/mode，且绝不含 url 或 device code', async () => {
  const logs = []
  const broker = createLarkAuthBroker({
    now: () => 1_000,
    log: (...args) => logs.push(args.join(' ')),
    run: async ({ args }) => (args.includes('--no-wait')
      ? JSON.stringify({
        device_code: 'secret-device-code',
        expires_in: 600,
        verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=flow&user_code=ABCD-EFGH',
      })
      : new Promise(() => {})),
  })
  await broker.start({
    uid: 'u1',
    userRoot: '/tmp/u1',
    scopes: ['calendar:calendar.event:create', 'calendar:calendar.event:update'],
  })
  const line = logs.find((x) => x.startsWith('lark auth request '))
  assert.ok(line, '必须记一行发卡请求')
  assert.match(line, /uid=u1/)
  assert.match(line, /scopes=calendar:calendar\.event:create,calendar:calendar\.event:update/)
  assert.match(line, /mode=exact/)
  // 安全底线：整批日志里不得出现验证地址或 device code
  const joined = logs.join('\n')
  assert.ok(!joined.includes('secret-device-code'), 'device code 不得进日志')
  assert.ok(!joined.includes('accounts.feishu.cn'), '验证地址不得进日志')
})

test('清洗结果为空时落盘 mode=recommend —— 这正是「scope 丢了」的判据', async () => {
  const logs = []
  const broker = createLarkAuthBroker({
    now: () => 1_000,
    log: (...args) => logs.push(args.join(' ')),
    run: async ({ args }) => (args.includes('--no-wait')
      ? JSON.stringify({
        device_code: 'device-code',
        expires_in: 600,
        verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=flow&user_code=ABCD-EFGH',
      })
      : new Promise(() => {})),
  })
  await broker.start({ uid: 'u2', userRoot: '/tmp/u2' })
  const line = logs.find((x) => x.startsWith('lark auth request '))
  assert.match(line, /domains=-/)
  assert.match(line, /scopes=-/)
  assert.match(line, /mode=recommend/)
})

test('复用旧授权流也要落盘，否则点三次卡只看得到一条请求', async () => {
  const logs = []
  const broker = createLarkAuthBroker({
    now: () => 1_000,
    log: (...args) => logs.push(args.join(' ')),
    run: async ({ args }) => (args.includes('--no-wait')
      ? JSON.stringify({
        device_code: 'device-code',
        expires_in: 600,
        verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=flow&user_code=ABCD-EFGH',
      })
      : new Promise(() => {})),
  })
  const opts = { uid: 'u3', userRoot: '/tmp/u3', domains: ['calendar'] }
  const first = await broker.start(opts)
  const second = await broker.start(opts)
  assert.equal(first.reused, false)
  assert.equal(second.reused, true)
  assert.equal(logs.filter((x) => x.startsWith('lark auth request ')).length, 2, '两次调用都要有请求行')
  assert.equal(logs.filter((x) => x.startsWith('lark auth reuse ')).length, 1, '复用要单独标记')
  // 两个事件名不共享前缀，grep 统计发卡次数才不会把复用算进去
  assert.ok(!logs.some((x) => x.startsWith('lark auth request reused')), '复用事件名不得与请求前缀重叠')
})

// ── 纯 console 缺口分流（2026-08-11 · 授权死循环修复）────────────────
// token 有效+无可重授权项+应用侧有缺口+recommend 模式 → 不起 device flow。
// 反复要求用户授权「授权解决不了的缺口」= 测试 bot 一下午三轮 flow completed
// 而 missing=272 纹丝不动。

function probeResult(overrides = {}) {
  return {
    tokenStatus: 'valid',
    grantableByReauth: [],
    missingInApp: ['aa:bb', 'cc:dd'],
    blockedByScopes: [],
    appId: 'cli_x',
    consoleUrl: null,
    ...overrides,
  }
}

function flowStub(calls) {
  return async ({ args }) => {
    calls.push(args)
    if (args.includes('--no-wait')) {
      return JSON.stringify({
        device_code: 'device-code',
        expires_in: 600,
        verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=f&user_code=A-B',
      })
    }
    return '{}'
  }
}

test('consoleOnly：纯 console 缺口 + recommend → 不起流、url 空、带引导', async () => {
  const calls = []
  const broker = createLarkAuthBroker({
    now: () => 1_000,
    run: flowStub(calls),
    probeScopes: async () => probeResult(),
  })
  const flow = await broker.start({ uid: 'u1', userRoot: '/tmp/u1', recommend: true, onComplete: () => {} })
  assert.equal(flow.consoleOnly, true)
  assert.equal(flow.url, '')
  assert.equal(calls.length, 0, 'device flow 绝不能启动（run 零调用）')
  assert.ok(flow.guidance, '必须带 console 引导')
})

test('有可重授权项时照常起流（授权真的有用）', async () => {
  const calls = []
  const broker = createLarkAuthBroker({
    now: () => 1_000,
    run: flowStub(calls),
    probeScopes: async () => probeResult({ grantableByReauth: ['ee:ff'] }),
  })
  const flow = await broker.start({ uid: 'u2', userRoot: '/tmp/u2', recommend: true, onComplete: () => {} })
  assert.equal(flow.consoleOnly, undefined)
  assert.match(flow.url, /^https:/)
  assert.ok(calls.length >= 1)
})

test('token 失效时照常起流', async () => {
  const calls = []
  const broker = createLarkAuthBroker({
    now: () => 1_000,
    run: flowStub(calls),
    probeScopes: async () => probeResult({ tokenStatus: 'expired' }),
  })
  const flow = await broker.start({ uid: 'u3', userRoot: '/tmp/u3', recommend: true, onComplete: () => {} })
  assert.match(flow.url, /^https:/)
})

test('探测抛错时 fail-open 照常起流（保留 2026-07-31 决策）', async () => {
  const calls = []
  const broker = createLarkAuthBroker({
    now: () => 1_000,
    run: flowStub(calls),
    probeScopes: async () => { throw new Error('probe down') },
  })
  const flow = await broker.start({ uid: 'u4', userRoot: '/tmp/u4', recommend: true, onComplete: () => {} })
  assert.match(flow.url, /^https:/)
})

test('调用方显式点名 scopes（exact 模式）不分流——reauth 链不受影响', async () => {
  const calls = []
  const broker = createLarkAuthBroker({
    now: () => 1_000,
    run: flowStub(calls),
    probeScopes: async () => probeResult(),
  })
  const flow = await broker.start({ uid: 'u5', userRoot: '/tmp/u5', scopes: ['aa:bb'], onComplete: () => {} })
  assert.match(flow.url, /^https:/)
})

test('基线不得含已知无效 scope（飞书导入框「该权限不存在」实锤名单）', async () => {
  const fs = await import('node:fs/promises')
  const raw = await fs.readFile(new URL('../ops/data/lark-scope-baseline.json', import.meta.url), 'utf8')
  const KNOWN_BAD = ['im:message.group_bot_msg:readonly']
  for (const bad of KNOWN_BAD) {
    assert.ok(!raw.includes(`"${bad}"`), `基线含已知无效 scope：${bad}`)
  }
})
