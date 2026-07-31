import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateScopes } from '../ops/verify-lark-scopes.mjs'

const REQUIRED = [
  'calendar:calendar.event:create',
  'calendar:calendar.event:update',
  'calendar:calendar.event:read',
]

// lark-cli 会在 JSON 之前打一行进度提示，解析必须容忍它。
const SCOPES_PREFIX = 'Querying app scopes...\n\n'

function scopesJson(list) {
  return SCOPES_PREFIX + JSON.stringify({
    appId: 'cli_test',
    brand: 'feishu',
    tokenType: 'user',
    userScopes: list,
    count: list.length,
  })
}

function statusJson(scopeList, extra = {}) {
  return JSON.stringify({
    appId: 'cli_test',
    identities: {
      user: {
        status: 'ready',
        openId: 'ou_should_never_be_exposed',
        userName: '不该出现的名字',
        tokenStatus: 'ready',
        scope: scopeList.join(' '),
        ...extra,
      },
    },
  })
}

test('应用侧齐备且 token 齐备 → ok', () => {
  const r = evaluateScopes({
    uid: 'u-good',
    scopesText: scopesJson([...REQUIRED, 'im:message']),
    statusText: statusJson([...REQUIRED, 'im:message']),
    required: REQUIRED,
  })
  assert.equal(r.ok, true)
  assert.equal(r.reachable, true)
  assert.deepEqual(r.missingInApp, [])
  assert.deepEqual(r.grantableByReauth, [])
})

test('应用侧就没配 → 判 missingInApp，且不得误报成「重新授权可解决」', () => {
  // 这正是 2026-07-31 那个租户的真实形态：应用侧和 token 侧同时没有 calendar。
  // 关键在于不能建议用户去重点授权卡——点多少次都没用。
  const r = evaluateScopes({
    uid: 'u-bad',
    scopesText: scopesJson(['im:message', 'contact:user:search']),
    statusText: statusJson(['im:message', 'contact:user:search']),
    required: REQUIRED,
  })
  assert.equal(r.ok, false)
  assert.deepEqual(r.missingInApp, REQUIRED)
  assert.deepEqual(r.grantableByReauth, [], '应用侧没有的权限，不能算作重新授权能拿到')
})

test('应用侧有、token 没有 → 判 grantableByReauth（这种才该让用户重新授权）', () => {
  const r = evaluateScopes({
    uid: 'u-reauth',
    scopesText: scopesJson(REQUIRED),
    statusText: statusJson(['calendar:calendar.event:read']),
    required: REQUIRED,
  })
  assert.equal(r.ok, false)
  assert.deepEqual(r.missingInApp, [])
  assert.deepEqual(r.grantableByReauth, [
    'calendar:calendar.event:create',
    'calendar:calendar.event:update',
  ])
})

test('隐私底线：结果对象不得含 openId / userName / token 等原始字段', () => {
  const r = evaluateScopes({
    uid: 'u-priv',
    scopesText: scopesJson(REQUIRED),
    statusText: statusJson(REQUIRED),
    required: REQUIRED,
  })
  const dumped = JSON.stringify(r)
  assert.ok(!dumped.includes('ou_'), 'openId 不得进结果')
  assert.ok(!dumped.includes('不该出现的名字'), 'userName 不得进结果')
  assert.deepEqual(
    Object.keys(r).sort(),
    [
      'appId', 'appScopeCount', 'grantableByReauth', 'missingInApp', 'missingInToken',
      'ok', 'reachable', 'tokenScopeCount', 'tokenStatus', 'uid',
    ],
    '字段集合必须是白名单，新增字段需显式评估隐私影响',
  )
})

test('查询失败/未登录 → reachable=false，不能静默判成「齐备」', () => {
  // 空输出（CLI 报错或超时）时，两个集合都是空。
  // 若只看「required 是否都在集合里」会得出 missing=全部，但更该先告诉运维「查不到」。
  const r = evaluateScopes({ uid: 'u-dead', scopesText: '', statusText: '', required: REQUIRED })
  assert.equal(r.reachable, false)
  assert.equal(r.ok, false, '查不到绝不能算通过')
})

test('容忍 JSON 前的进度行与非 JSON 噪声', () => {
  const noisy = 'Querying app scopes...\n\nsome warning line\n' + JSON.stringify({
    appId: 'cli_test', userScopes: REQUIRED, count: 3,
  })
  const r = evaluateScopes({ uid: 'u-noise', scopesText: noisy, statusText: statusJson(REQUIRED), required: REQUIRED })
  assert.equal(r.appScopeCount, 3)
  assert.equal(r.ok, true)
})

test('自定义必备清单生效', () => {
  const r = evaluateScopes({
    uid: 'u-custom',
    scopesText: scopesJson(['im:message']),
    statusText: statusJson(['im:message']),
    required: ['im:message'],
  })
  assert.equal(r.ok, true)
})
