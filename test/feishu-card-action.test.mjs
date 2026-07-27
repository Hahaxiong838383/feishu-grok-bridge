import test from 'node:test'
import assert from 'node:assert/strict'
import { buildActionCard, isTrustedButtonUrl } from '../lib/feishu-card.mjs'

test('用户授权域名允许进入卡片，外部域名仍拒绝', () => {
  assert.equal(isTrustedButtonUrl('https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=x'), true)
  assert.equal(isTrustedButtonUrl('https://accounts.larksuite.com/oauth/v1/device/verify?flow_id=x'), true)
  assert.equal(isTrustedButtonUrl('https://evil.example/phish'), false)
  const card = buildActionCard({
    title: '授权',
    body: '请授权',
    buttons: [{ text: '去授权', url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=x' }],
  })
  assert.equal(card.elements[1].actions.length, 1)
})
