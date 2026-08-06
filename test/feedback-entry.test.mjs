import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildCommandButtonRowsV1,
  buildCommandButtonRowsV2,
  isTrustedFeedbackFormUrl,
} from '../lib/feishu-card.mjs'

const FORM = 'https://futurus.feishu.cn/share/base/form/form-token'

test('反馈表单只允许 futurus 飞书表单路径', () => {
  assert.equal(isTrustedFeedbackFormUrl(FORM), true)
  assert.equal(isTrustedFeedbackFormUrl('https://futurus.feishu.cn/base/table/abc'), false)
  assert.equal(isTrustedFeedbackFormUrl('http://futurus.feishu.cn/share/base/form/x'), false)
  assert.equal(isTrustedFeedbackFormUrl('https://evil.example/share/base/form/x'), false)
})

test('V1/V2 完成卡拆成两行，反馈按钮只走 open_url', () => {
  const links = {
    configUrl: 'https://ai.kidshub.cn/go/config',
    memoryUrl: 'https://ai.kidshub.cn/go/memory',
    feedbackUrl: FORM,
  }
  const v1 = buildCommandButtonRowsV1('session-1', links)
  const v2 = buildCommandButtonRowsV2('session-1', links)
  assert.deepEqual(v1.map((row) => row.actions.length), [3, 3])
  assert.deepEqual(v2.map((row) => row.columns[0].elements.length), [3, 3])
  const feedbackV1 = v1.flatMap((row) => row.actions).find((button) => button.text.content === '💬 吐槽')
  const feedbackV2 = v2.flatMap((row) => row.columns[0].elements).find((button) => button.text.content === '💬 吐槽')
  // 文案钉死全等：includes('吐槽') 会连旧文案“我要吐槽”一起放行，改回去也不红。
  assert.ok(feedbackV1 && feedbackV2, '两版卡片都必须渲染出“💬 吐槽”按钮')
  assert.equal(feedbackV1.behaviors[0].type, 'open_url')
  assert.equal(feedbackV1.value, undefined)
  assert.equal(feedbackV2.behaviors[0].type, 'open_url')
  assert.equal(feedbackV2.behaviors.length, 1)
  assert.equal(feedbackV2.behaviors[0].default_url, FORM)
})

test('反馈地址缺失或非法时隐藏按钮，绝不退化成 callback', () => {
  for (const feedbackUrl of ['', 'https://evil.example/share/base/form/x']) {
    const v1 = buildCommandButtonRowsV1('session-1', { feedbackUrl })
    const v2 = buildCommandButtonRowsV2('session-1', { feedbackUrl })
    const labels = [
      ...v1.flatMap((row) => row.actions).map((button) => button.text.content),
      ...v2.flatMap((row) => row.columns[0].elements).map((button) => button.text.content),
    ]
    assert.ok(!labels.some((label) => label.includes('吐槽')))
    assert.deepEqual(v1.map((row) => row.actions.length), [3, 2])
    assert.deepEqual(v2.map((row) => row.columns[0].elements.length), [3, 2])
  }
})
