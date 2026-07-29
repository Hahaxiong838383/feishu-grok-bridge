import test from 'node:test'
import assert from 'node:assert/strict'
import { presentTaskFailure } from '../lib/task-failure.mjs'

test('lark-cli 用户授权错误不再把内部 JSON 和路径发给用户', () => {
  const out = presentTaskFailure(
    'kimi exit 1: --user-ids: "me" requires a logged-in user with a resolvable open_id',
    'lark-cli auth qrcode unsafe output path /tmp/feishu_auth_qrcode.png',
  )
  assert.equal(out.kind, 'feishu_cli_auth')
  assert.equal(out.includePartial, false)
  assert.match(out.body, /单独完成一次用户身份授权/)
  assert.match(out.body, /当前机器人主动生成专属授权卡/)
  assert.match(out.body, /只申请当前任务所需权限/)
  assert.match(out.body, /不需要重新发送/)
  assert.doesNotMatch(out.body, /通讯录/)
  assert.doesNotMatch(out.body, /open_id|\/tmp|invalid_argument/)
})

test('Kimi provider 401 不再误导用户反复重新绑定', () => {
  const out = presentTaskFailure('provider.auth_error: 401 The API Key appears to be invalid')
  assert.equal(out.kind, 'provider_auth')
  assert.equal(out.includePartial, false)
  assert.match(out.body, /直接重试原任务/)
  assert.match(out.body, /明确显示“需重绑”/)
  assert.doesNotMatch(out.body, /凭据已失效/)
})

test('Grok 会话占用不向用户泄露内部 session ID', () => {
  const out = presentTaskFailure(
    'grok exit 1: Error: Session ID 6b1cad21-be25-49e3-8c87-4609dd935b04 is already in use.',
  )
  assert.equal(out.kind, 'session_conflict')
  assert.equal(out.includePartial, false)
  assert.match(out.body, /不需要重新绑定/)
  assert.doesNotMatch(out.body, /6b1cad21|session id|already in use/i)
})

test('普通错误保留既有展示语义', () => {
  const out = presentTaskFailure('ECONNRESET', '已经完成一半')
  assert.deepEqual(out, { kind: 'generic', body: 'ECONNRESET', includePartial: true })
})
