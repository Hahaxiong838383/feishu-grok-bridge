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

// ---------- 截断碰撞防再犯：2026-08-12 daily 重放冻结的同型缺陷 ----------
// 「尾部才有差异」的长 base 若被 slice 限长，两条消息会共用同一个飞书 uuid，
// 平台幂等去重静默吞掉第二条。样本公共前缀刻意 ≥40 / ≥32，
// 使旧实现（slice(0,40) / 降级路径预 slice(0,32)）在同一样本上必碰撞。

test('尾部才有差异的长 base 必须异 uuid（旧 slice(0,40) 在此样本必碰撞）', async () => {
  const sender = createFeishuSender()
  const h = clientHarness()
  const prefix = 'p'.repeat(40)
  await sender.sendText(h.client, 'chat-1', '第一天', 'chat_id', `${prefix}-day1`)
  await sender.sendText(h.client, 'chat-1', '第二天', 'chat_id', `${prefix}-day2`)
  assert.equal(h.calls.length, 2)
  assert.notEqual(h.calls[0].data.uuid, h.calls[1].data.uuid)
  for (const call of h.calls) {
    assert.ok(call.data.uuid.length <= 50, `飞书 uuid 上限 50，实际 ${call.data.uuid.length}`)
    assert.ok(call.data.uuid.endsWith('-t0'), 'suffix 语义（分块序号）必须保留在尾部')
  }
})

test('超长 base 哈希限长后，同 (base, suffix) 重试仍稳定同 uuid', async () => {
  const sender = createFeishuSender()
  const h = clientHarness()
  const base = `sched-u-abc-${'d'.repeat(50)}`
  await sender.sendText(h.client, 'chat-1', '正文', 'chat_id', base)
  await sender.sendText(h.client, 'chat-1', '正文', 'chat_id', base)
  assert.equal(h.calls.length, 2)
  assert.equal(h.calls[0].data.uuid, h.calls[1].data.uuid)
})

test('卡片降级文本路径：尾部才有差异的长 base 仍异 uuid（旧预 slice(0,32) 必碰撞）', async () => {
  const sender = createFeishuSender()
  const calls = []
  const client = {
    im: {
      message: {
        async create(input) {
          if (input.data.msg_type === 'interactive') return { code: 230020, msg: 'card blocked' }
          calls.push(input)
          return { code: 0, data: { message_id: `m-${calls.length}` } }
        },
      },
    },
  }
  const prefix = 'q'.repeat(40)
  await sender.sendCard(client, 'chat-1', { title: 'T', body: '正文' }, 'chat_id', `${prefix}-day1`)
  await sender.sendCard(client, 'chat-1', { title: 'T', body: '正文' }, 'chat_id', `${prefix}-day2`)
  assert.equal(calls.length, 2)
  assert.notEqual(calls[0].data.uuid, calls[1].data.uuid)
  for (const call of calls) {
    assert.ok(call.data.uuid.length <= 50, `飞书 uuid 上限 50，实际 ${call.data.uuid.length}`)
  }
})

test('现存最长 suffix（action）在超长 base 下不顶破飞书 50 上限', async () => {
  const sender = createFeishuSender()
  const h = clientHarness()
  await sender.sendActionCard(
    h.client,
    'chat-1',
    { title: 'T', body: '正文', buttons: [] },
    'chat_id',
    `verylong-${'x'.repeat(60)}`,
  )
  assert.equal(h.calls.length, 1)
  assert.ok(h.calls[0].data.uuid.length <= 50, `飞书 uuid 上限 50，实际 ${h.calls[0].data.uuid.length}`)
  assert.ok(h.calls[0].data.uuid.endsWith('-action'), 'suffix 语义必须保留在尾部')
})
