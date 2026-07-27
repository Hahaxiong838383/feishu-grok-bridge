import test from 'node:test'
import assert from 'node:assert/strict'
import { deliverFinalResult } from '../lib/task-delivery.mjs'

function harness({ finishResult = true } = {}) {
  const calls = []
  const streamCard = {
    messageId: 'old-stream-message',
    async finish(payload) {
      calls.push(['finish', payload])
      return finishResult
    },
  }
  const sendFresh = async () => {
    calls.push(['fresh'])
    return 'new-bottom-message'
  }
  return { calls, streamCard, sendFresh }
}

test('后台成功/失败共用铁律：旧流式卡只封口，最终结果必须发会话底部新消息', async () => {
  const h = harness()
  const out = await deliverFinalResult({
    streaming: true,
    streamCard: h.streamCard,
    backgroundHandle: '86a6',
    sealPayload: { body: '详情见下方新消息' },
    inlinePayload: { body: '最终正文' },
    sendFresh: h.sendFresh,
  })
  assert.equal(out.deliveredInline, false)
  assert.equal(out.messageId, 'new-bottom-message')
  assert.deepEqual(h.calls.map((c) => c[0]), ['finish', 'fresh'])
  assert.match(h.calls[0][1].body, /下方新消息/)
})

test('前台流式任务原地收尾，不重复补发新消息', async () => {
  const h = harness()
  const out = await deliverFinalResult({
    streaming: true,
    streamCard: h.streamCard,
    backgroundHandle: '',
    sealPayload: {},
    inlinePayload: { body: '最终正文' },
    sendFresh: h.sendFresh,
  })
  assert.equal(out.deliveredInline, true)
  assert.equal(out.messageId, 'old-stream-message')
  assert.deepEqual(h.calls.map((c) => c[0]), ['finish'])
})

test('流式收尾失败或未启用流式时，必须降级发新消息', async () => {
  const failed = harness({ finishResult: false })
  const a = await deliverFinalResult({
    streaming: true,
    streamCard: failed.streamCard,
    backgroundHandle: '',
    sealPayload: {},
    inlinePayload: { body: '正文' },
    sendFresh: failed.sendFresh,
  })
  assert.equal(a.messageId, 'new-bottom-message')
  assert.deepEqual(failed.calls.map((c) => c[0]), ['finish', 'fresh'])

  const plain = harness()
  const b = await deliverFinalResult({
    streaming: false,
    streamCard: plain.streamCard,
    backgroundHandle: 'abcd',
    sealPayload: {},
    inlinePayload: {},
    sendFresh: plain.sendFresh,
  })
  assert.equal(b.messageId, 'new-bottom-message')
  assert.deepEqual(plain.calls.map((c) => c[0]), ['fresh'])
})
