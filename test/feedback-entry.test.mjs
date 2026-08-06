import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FAILURE_COMMAND_KEYS,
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

test('失败终态卡只保留新会话与吐槽，熔断后只剩新会话', () => {
  const only = { only: FAILURE_COMMAND_KEYS }
  const v1 = buildCommandButtonRowsV1('session-1', { feedbackUrl: FORM }, only)
  const v2 = buildCommandButtonRowsV2('session-1', { feedbackUrl: FORM }, only)
  assert.deepEqual(v1.map((row) => row.actions.map((b) => b.text.content)), [['🆕 新会话', '💬 吐槽']])
  assert.deepEqual(v2.map((row) => row.columns[0].elements.map((b) => b.text.content)), [['🆕 新会话', '💬 吐槽']])
  // 报错卡上「配置」「我的记忆」拿不到链接会退成两跳 callback，是噪音——必须不在场。
  const labels = v2.flatMap((row) => row.columns[0].elements).map((b) => b.text.content)
  for (const gone of ['配置', '记忆', '任务历史', 'Skill']) {
    assert.ok(!labels.some((label) => label.includes(gone)), `失败卡不应出现「${gone}」`)
  }
  // 熔断（清空表单地址）后只剩新会话，不得退回整块面板——改动前失败卡本就没有按钮。
  const off = buildCommandButtonRowsV2('session-1', { feedbackUrl: '' }, only)
  assert.deepEqual(off.map((row) => row.columns[0].elements.map((b) => b.text.content)), [['🆕 新会话']])
})

test('成功终态卡不受失败卡收窄影响，仍是两行各 3 个', () => {
  const links = {
    configUrl: 'https://ai.kidshub.cn/go/config',
    memoryUrl: 'https://ai.kidshub.cn/go/memory',
    feedbackUrl: FORM,
  }
  assert.deepEqual(buildCommandButtonRowsV2('s', links).map((r) => r.columns[0].elements.length), [3, 3])
  assert.deepEqual(buildCommandButtonRowsV1('s', links).map((r) => r.actions.length), [3, 3])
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
