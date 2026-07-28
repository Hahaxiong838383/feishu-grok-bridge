import test from 'node:test'
import assert from 'node:assert/strict'
import { createFeishuSender } from '../lib/feishu-send.mjs'

function clientHarness() {
  const calls = []
  return {
    calls,
    client: {
      im: {
        message: {
          async create(input) {
            calls.push(input)
            return { code: 0, data: { message_id: `m-${calls.length}` } }
          },
        },
      },
    },
  }
}

test('同一 outbox delivery 重试使用稳定 Feishu uuid', async () => {
  const sender = createFeishuSender()
  const first = clientHarness()
  const delivery = {
    receiveId: 'chat-1',
    receiveIdType: 'chat_id',
    requestUuid: '0123456789012345678901234567890123456789',
    payload: { kind: 'card', title: '完成', body: '正文', template: 'green' },
  }
  await sender.sendStoredDelivery(first.client, delivery)
  await sender.sendStoredDelivery(first.client, delivery)
  assert.equal(first.calls.length, 2)
  assert.equal(first.calls[0].data.uuid, first.calls[1].data.uuid)
  assert.equal(first.calls[0].data.uuid, `${delivery.requestUuid}-c0`)
})

test('分块消息每块 uuid 稳定且互不相同', async () => {
  const sender = createFeishuSender()
  const h = clientHarness()
  await sender.sendText(h.client, 'chat-1', 'a'.repeat(3600), 'chat_id', 'delivery-stable')
  assert.equal(h.calls.length, 2)
  assert.equal(h.calls[0].data.uuid, 'delivery-stable-t0')
  assert.equal(h.calls[1].data.uuid, 'delivery-stable-t1')
})
