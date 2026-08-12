import test from 'node:test'
import assert from 'node:assert/strict'
import { boundedErrorText } from '../lib/error-tail.mjs'
import { presentTaskFailure } from '../lib/task-failure.mjs'
import { isSessionConflictError } from '../lib/grok-session.mjs'

/**
 * 2026-08-12 真实样本形态：grok CLI 报错正文在**最前面**，后面挂一长串
 * 可用模型清单 + usage 字段。旧的 `stderr.slice(-1000)` 恰好只留下最没有
 * 判别力的尾巴。
 */
function longGrokError(head) {
  const models = Array.from({ length: 120 }, (_, i) => `grok-imagine-model-${i}`).join(', ')
  return `${head}\n\n  Available: ${models}\n  usage: {"promptTokens":123456,"costUsdTicks":98765}`
}

test('长报错限长后头部关键词仍在（旧 slice(-N) 会切掉，负向锚定）', () => {
  const raw = longGrokError('Error: Session ID 5c5126ff-2d7c-428f-9626-1d80291d13bb is already in use.')
  // 负向锚：旧写法必然丢判据——这条断言红了说明样本没造对，不是实现好了
  assert.doesNotMatch(raw.slice(-1000), /already in use/i, '样本必须长到旧写法会丢关键词')

  const bounded = boundedErrorText(raw)
  assert.match(bounded, /already in use/i)
  assert.ok(bounded.length < raw.length, '必须真的限长了')
})

test('限长后的报错仍能被会话冲突自愈识别（旧写法恒 false）', () => {
  const raw = longGrokError('Error: Session ID 5c5126ff-2d7c-428f-9626-1d80291d13bb is already in use.')
  const oldStyle = new Error(`grok exit 1: ${raw.slice(-1000)}`)
  const fixed = new Error(`grok exit 1: ${boundedErrorText(raw)}`)
  assert.equal(isSessionConflictError(oldStyle), false, '负向锚：旧写法确实识别不出来')
  assert.equal(isSessionConflictError(fixed), true)
})

test('限长后的 401 仍能被错误分类命中', () => {
  const raw = longGrokError('Internal error: "Unauthorized (401) from [redacted-url] Invalid API key"')
  assert.equal(presentTaskFailure(`grok exit 1: ${raw.slice(-1000)}`).kind, 'generic', '负向锚：旧写法落进兜底')
  assert.equal(presentTaskFailure(`grok exit 1: ${boundedErrorText(raw)}`).kind, 'provider_auth')
})

test('限长结果能整段穿过下游 800 字保头截断', () => {
  const raw = longGrokError('Error: Session ID 5c5126ff-2d7c-428f-9626-1d80291d13bb is already in use.')
  const wire = `grok exit 1: ${boundedErrorText(raw)}`
  // runner-rpc / runner-worker-ipc 都是 slice(0, N) 保头
  assert.ok(wire.length <= 800, `实际 ${wire.length} 字，超过最窄那跳 800 就会被切尾`)
  assert.equal(isSessionConflictError(new Error(wire.slice(0, 800))), true)
})

test('短文本原样返回，不加省略标记', () => {
  assert.equal(boundedErrorText('boom'), 'boom')
  assert.doesNotMatch(boundedErrorText('boom'), /省略/)
})

test('头尾都保留且标出省略字数', () => {
  const raw = `HEAD-MARK${'x'.repeat(2000)}TAIL-MARK`
  const out = boundedErrorText(raw, 200)
  assert.match(out, /^HEAD-MARK/)
  assert.match(out, /TAIL-MARK$/)
  assert.match(out, /中间省略 \d+ 字/)
})

test('空值不炸', () => {
  assert.equal(boundedErrorText(null), '')
  assert.equal(boundedErrorText(undefined), '')
})
