import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveReminderRecipient } from '../lib/reminder-grants.mjs'

const sender = { uid: 'u-sender', openId: 'ou_sender', name: '发件人' }
const users = [
  { uid: 'rayman.chen', active: true, unionId: 'on_owner', name: '陈川Rayman' },
  { uid: 'u-sender', active: true, unionId: 'on_sender', name: '发件人' },
  { uid: 'u-inactive', active: false, unionId: 'on_inactive', name: '停用者' },
]

test('本人：self / 本人 / 我 / 空 都落 open_id', () => {
  for (const requested of ['self', '本人', '我', '', undefined]) {
    const out = resolveReminderRecipient({ sender, requested, users, grants: [] })
    assert.equal(out.recipient, 'self')
    assert.equal(out.receiveIdType, 'open_id')
    assert.equal(out.receiveId, 'ou_sender')
  }
})

test('通配授权 senderUid=* 对任意租户生效；收件人仍必须是名单里的人', () => {
  const grants = [{ senderUid: '*', recipientUid: 'rayman.chen', aliases: ['川哥', '陈川', 'Rayman', '陈川Rayman'], active: true }]
  for (const requested of ['川哥', '陈川', 'rayman', '陈川Rayman', '@陈川Rayman', '  @川哥 ']) {
    const out = resolveReminderRecipient({ sender, requested, users, grants })
    assert.equal(out.recipient, 'user:rayman.chen', requested)
    assert.equal(out.receiveIdType, 'union_id')
    assert.equal(out.receiveId, 'on_owner')
  }
  assert.throws(() => resolveReminderRecipient({ sender, requested: 'alex', users, grants }), /尚未授权/)
})

test('定向授权只对该 sender 生效；停用的授权不算', () => {
  const grants = [
    { senderUid: 'u-other', recipientUid: 'rayman.chen', aliases: ['川哥'], active: true },
    { senderUid: 'u-sender', recipientUid: 'rayman.chen', aliases: ['老板'], active: false },
  ]
  assert.throws(() => resolveReminderRecipient({ sender, requested: '川哥', users, grants }), /尚未授权/)
  assert.throws(() => resolveReminderRecipient({ sender, requested: '老板', users, grants }), /尚未授权/)
})

test('授权指向的用户停用或缺 union_id → 拒绝而不是发给错的人', () => {
  const grants = [
    { senderUid: '*', recipientUid: 'u-inactive', aliases: ['停用者'], active: true },
    { senderUid: '*', recipientUid: 'u-ghost', aliases: ['幽灵'], active: true },
  ]
  assert.throws(() => resolveReminderRecipient({ sender, requested: '停用者', users, grants }), /union_id/)
  assert.throws(() => resolveReminderRecipient({ sender, requested: '幽灵', users, grants }), /union_id/)
})
