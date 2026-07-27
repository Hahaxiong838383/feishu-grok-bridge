import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPermissionCard, classifyThrown } from '../lib/feishu-permission.mjs'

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
})
