import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createDeliveryOutbox } from '../lib/delivery-outbox.mjs'
import { createReleaseAnnouncementDelivery } from '../lib/release-announcement-delivery.mjs'

function item() {
  return {
    announcementId: 'release-feedback',
    recipientKey: 'a'.repeat(24),
    uid: 'u1',
    appId: 'app1',
    openId: 'open1',
    title: '我要吐槽',
    body: '**功能**：任务卡新增反馈入口\n**预期效果**：直接进入问题表单',
    actionText: '去反馈',
    actionUrl: 'https://futurus.feishu.cn/share/base/form/form-token',
  }
}

test('公告经 Outbox 一次送达并回 ACK，重复轮询不重复发卡', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-release-delivery-'))
  const outbox = createDeliveryOutbox({ root })
  const acks = []
  const controlClient = {
    fetchReleaseAnnouncements: async () => ({ pending: [item()] }),
    ackReleaseAnnouncement: async (payload) => { acks.push(payload); return { ok: true } },
  }
  const sends = []
  const sender = {
    sendActionCard: async (...args) => {
      sends.push(args)
      return 'message-1'
    },
  }
  const delivery = createReleaseAnnouncementDelivery({
    controlClient,
    handles: [{ appId: 'app1', client: {}, health: { connected: true } }],
    sender,
    deliveryOutbox: outbox,
  })
  assert.deepEqual(await delivery.runOnce(), { fetched: 1, delivered: 1, pending: 0, skipped: 0 })
  assert.deepEqual(await delivery.runOnce(), { fetched: 1, delivered: 1, pending: 0, skipped: 0 })
  assert.equal(sends.length, 1)
  assert.equal(acks.length, 2, '控制面 ACK 失败时下一轮必须能补报，因此 ACK 调用允许幂等重复')
  const [, receiveId, card, receiveIdType, requestUuid] = sends[0]
  assert.equal(receiveId, 'open1')
  assert.equal(receiveIdType, 'open_id')
  assert.match(card.title, /新功能上线/)
  assert.equal(card.buttons[0].url, item().actionUrl)
  assert.ok(requestUuid)
  assert.equal(delivery.snapshot().running, false)
})

test('发送失败进入退避，不得向控制面假报 ACK', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-release-retry-'))
  let clock = 1_000
  const outbox = createDeliveryOutbox({ root, now: () => clock, retryBaseMs: 100, retryMaxMs: 1_000 })
  let sends = 0
  let acks = 0
  const delivery = createReleaseAnnouncementDelivery({
    controlClient: {
      fetchReleaseAnnouncements: async () => ({ pending: [item()] }),
      ackReleaseAnnouncement: async () => { acks += 1 },
    },
    handles: [{ appId: 'app1', client: {}, health: { connected: true } }],
    sender: {
      sendActionCard: async () => {
        sends += 1
        if (sends === 1) throw new Error('temporary send failure')
        return 'message-2'
      },
    },
    deliveryOutbox: outbox,
  })
  const failed = await delivery.runOnce()
  assert.equal(failed.pending, 1)
  assert.equal(acks, 0)
  const early = await delivery.runOnce()
  assert.equal(early.pending, 1)
  assert.equal(sends, 1)
  clock = 1_100
  const retried = await delivery.runOnce()
  assert.equal(retried.delivered, 1)
  assert.equal(sends, 2)
  assert.equal(acks, 1)
})
