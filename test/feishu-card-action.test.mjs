import test from 'node:test'
import assert from 'node:assert/strict'
import { buildActionCard, isTrustedButtonUrl } from '../lib/feishu-card.mjs'

test('用户授权域名允许进入卡片，外部域名仍拒绝', () => {
  assert.equal(isTrustedButtonUrl('https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=x'), true)
  assert.equal(isTrustedButtonUrl('https://accounts.larksuite.com/oauth/v1/device/verify?flow_id=x'), true)
  assert.equal(isTrustedButtonUrl('https://futurus.feishu.cn/share/base/form/form-token'), true)
  assert.equal(isTrustedButtonUrl('https://evil.example/phish'), false)
  const card = buildActionCard({
    title: '授权',
    body: '请授权',
    buttons: [{ text: '去授权', url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=x' }],
  })
  assert.equal(card.elements[1].actions.length, 1)
  assert.equal(card.config.enable_forward, true)
})

test('callback 按钮保留 value、禁止转发，并与 URL 模式互斥', () => {
  const card = buildActionCard({
    title: '进化建议',
    body: '请选择',
    buttons: [
      { text: '接受建议', primary: true, value: { cmd: 'evolve_accept', decisionId: 'd1' } },
      { text: '坏按钮', url: 'https://evil.example', value: { cmd: 'should_not_pass' } },
    ],
  })
  const [button] = card.elements[1].actions
  assert.equal(card.elements[1].actions.length, 1)
  assert.equal(button.value.cmd, 'evolve_accept')
  assert.equal(button.behaviors[0].type, 'callback')
  assert.equal(button.url, undefined)
  assert.equal(card.config.enable_forward, false)
})
