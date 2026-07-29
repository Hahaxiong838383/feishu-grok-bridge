import test from 'node:test'
import assert from 'node:assert/strict'
import {
  authorizationPlanForPermission,
  buildPermissionCard,
  classifyFeishuError,
  classifyThrown,
} from '../lib/feishu-permission.mjs'

test('从 Kimi partialOutput 的 scope-apply 链接识别权限并保留 scopes', () => {
  const err = new Error('kimi timeout')
  err.partialOutput = [
    '当前用户身份缺少 scope：performance:performance:readonly',
    'https://open.feishu.cn/page/scope-apply?clientID=cli_x&scopes=performance%3Aperformance%3Areadonly%2Cperformance%3Asemester%3Aread',
  ].join('\n')
  const cls = classifyThrown(err)
  assert.equal(cls.kind, 'scope')
  assert.deepEqual(cls.scopes, [
    'performance:performance:readonly',
    'performance:semester:read',
  ])
  assert.match(cls.applyUrl, /^https:\/\/open\.feishu\.cn\/page\/scope-apply/)
})

test('权限卡同时给应用权限与用户身份授权入口', () => {
  const card = buildPermissionCard(
    {
      kind: 'scope',
      code: 99991672,
      applyUrl: 'https://open.feishu.cn/page/scope-apply?clientID=cli_x&scopes=x%3Ay',
      scopes: ['x:y'],
      message: '',
    },
    { userAuthUrl: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=x' },
  )
  assert.equal(card.buttons.length, 2)
  assert.match(card.body, /自动续跑/)
  assert.equal(card.buttons[1].text, '2. 授权当前机器人')
})

test('只有用户身份授权时明确锁定当前机器人', () => {
  const card = buildPermissionCard(
    { kind: 'scope', code: 99991672, applyUrl: '', scopes: [], message: '' },
    { userAuthUrl: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=x&user_code=A' },
  )
  assert.match(card.body, /已锁定当前机器人/)
  assert.match(card.body, /不会进入选择已有机器人或创建新机器人的页面/)
  assert.deepEqual(card.buttons, [{
    text: '授权当前机器人',
    url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=x&user_code=A',
    primary: true,
  }])
})

test('区分应用身份和用户身份权限，避免对 Bot 权限错误发起用户登录', () => {
  const bot = classifyFeishuError({
    code: 99991672,
    msg: '应用尚未开通所需的应用身份权限：https://open.feishu.cn/app/cli_x/auth?q=im:chat:read&token_type=tenant',
  })
  assert.equal(bot.identity, 'bot')
  assert.deepEqual(bot.scopes, ['im:chat:read'])

  const user = classifyFeishuError({
    code: 99991672,
    msg: '当前用户身份缺少 scope：https://open.feishu.cn/page/scope-apply?clientID=cli_x&scopes=calendar%3Acalendar%3Areadonly&token_type=user',
  })
  assert.equal(user.identity, 'user')
  assert.deepEqual(user.scopes, ['calendar:calendar:readonly'])
})

test('通讯录范围缺口也给配置入口和当前机器人授权入口', () => {
  const card = buildPermissionCard(
    { kind: 'dept_scope', code: 40004, applyUrl: '', scopes: [], identity: 'user', message: '' },
    {
      appId: 'cli_x',
      userAuthUrl: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=x&user_code=A',
    },
  )
  assert.match(card.body, /自动续跑/)
  assert.deepEqual(card.buttons.map((button) => button.text), [
    '1. 配置通讯录范围',
    '2. 授权当前机器人',
  ])
  assert.equal(card.buttons[0].url, 'https://open.feishu.cn/app/cli_x/auth')
})

test('不同权限类型映射到精确授权计划', () => {
  assert.deepEqual(
    authorizationPlanForPermission({ kind: 'scope', identity: 'user', scopes: ['wiki:wiki:readonly'] }),
    { domains: [], scopes: ['wiki:wiki:readonly'], recommend: false },
  )
  assert.deepEqual(
    authorizationPlanForPermission({ kind: 'scope', identity: 'unknown', scopes: [] }),
    { domains: [], scopes: [], recommend: true },
  )
  assert.deepEqual(
    authorizationPlanForPermission({ kind: 'dept_scope', identity: 'user', scopes: [] }),
    { domains: ['contact'], scopes: [], recommend: false },
  )
  assert.equal(
    authorizationPlanForPermission({ kind: 'scope', identity: 'bot', scopes: ['im:chat:read'] }),
    null,
  )
})
