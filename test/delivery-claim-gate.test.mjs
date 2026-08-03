import test from 'node:test'
import assert from 'node:assert/strict'
import { detectDeliveryClaim, resolveLarkFactLine } from '../lib/delivery-claim-gate.mjs'

test('交付声明检测：完成态动作为真', () => {
  for (const s of [
    '已完成表格调整，列顺序为 优先级 → 事项。',
    '文档已生成，链接如下。',
    '我已为你创建了新记录。',
    '已按优先级从左到右排序。',
    '都写好了，你看一下。',
    '字段已更新。',
  ]) {
    assert.equal(detectDeliveryClaim(s), true, s)
  }
})

test('交付声明检测：纯聊天/过程语不误触', () => {
  for (const s of [
    '这是 P2 表的统计结果：共 38 条。',
    '你需要我把哪一列排在最前面？',
    '正在处理中，请稍等。',
    '我的建议是先冻结基础闭环设计。',
    '',
  ]) {
    assert.equal(detectDeliveryClaim(s), false, s)
  }
})

const fmt = (a) => (a.tampered ? 'TAMPERED-LINE' : a.calls.length === 0 ? 'ZERO-LINE' : 'CALLS-LINE')

test('resolveLarkFactLine：有调用照旧披露，零调用+声明才披露，纯聊天静默', () => {
  const base = { reply: '闲聊内容', formatFactLine: fmt }
  assert.equal(resolveLarkFactLine({ ...base, audited: null }), null, '无审计=null')
  assert.equal(
    resolveLarkFactLine({ ...base, audited: { tampered: false, calls: [{}] } }),
    'CALLS-LINE',
    '有调用照旧',
  )
  assert.equal(
    resolveLarkFactLine({ ...base, audited: { tampered: false, calls: [] } }),
    null,
    '零调用+纯聊天=静默（A 方案原行为）',
  )
  assert.equal(
    resolveLarkFactLine({
      audited: { tampered: false, calls: [] },
      reply: '已完成表格重排。',
      formatFactLine: fmt,
    }),
    'ZERO-LINE',
    '零调用+交付声明=披露反证（P0 新增）',
  )
})

test('resolveLarkFactLine：审计被篡改无条件披露（旧条件曾把它吞掉）', () => {
  assert.equal(
    resolveLarkFactLine({
      audited: { tampered: true, calls: [] },
      reply: '闲聊',
      formatFactLine: fmt,
    }),
    'TAMPERED-LINE',
  )
})
