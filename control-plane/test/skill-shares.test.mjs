/**
 * H-0028 私有 Skills 发布通道：指定用户范围的分享/升级/撤回。
 *
 * 设计要点（与 fork 家族同源，执行面零改动）：
 * - 分享 = 受控 fork 到目标用户 L2（origin.type='share'），sync 链原样装载；
 * - 分享关系与副本同存 skills.json（单文件原子保存，状态不会分家）；
 * - 记录不删除（revoked/rejected 保留 + events 时间线）= 审计要素；
 * - 接受前过隐私门（离开本人沙箱即共享语义，scanSharedSkillContent）；
 * - 同名 fail-closed（H-0083 空壳劫持教训：绝不静默遮蔽目标已有 skill）；
 * - user 层源记 shaHistory + 刷 pristine share 副本 = 升级跟随（复用 fork 机制）。
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createSkillsStore } from '../lib/skills-store.mjs'

const sha = (s) => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex')
const body = (n) => `---\nname: my-notes\ndescription: d\n---\n\n# 笔记 v${n}\n正文第 ${n} 版\n`

function freshStore() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-shares-')), 'skills.json')
  return { store: createSkillsStore(file, {}), file }
}

async function seedOwnerSkill(store, { uid = 'u-alice', v = 1 } = {}) {
  await store.load()
  const r = await store.upsertContent({
    name: 'my-notes',
    content: body(v),
    layer: `user:${uid}`,
    createdBy: uid,
  })
  assert.equal(r.ok, true, '播种源 skill 应成功')
  return r
}

// ── 提案创建 ────────────────────────────────────────────────

test('shareCreate：pending 提案 + 确定性 id + events 时间线（记录即审计）', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const r = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  assert.equal(r.ok, true, `创建应成功：${r.error || ''}`)
  assert.equal(r.share.status, 'pending')
  assert.equal(r.share.id, 'u-alice:u-bob:my-notes', 'id 应确定性派生')
  // 认存储版本的 sha（intake 会规整内容，与原始文本 sha 不同——认锚定字段不认长相）
  assert.equal(r.share.sourceSha, store.get('user:u-alice/my-notes').sha256, '提案要钉住创建时的源版本')
  assert.ok(Array.isArray(r.share.events) && r.share.events[0]?.type === 'created', 'events 时间线要落 created')
})

test('shareCreate 拒绝：自分享 / 源不存在 / 源不是分享者本人的 L2', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const self = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-alice', sharedBy: 'u-alice' })
  assert.equal(self.ok, false, '不能分享给自己')
  const missing = await store.shareCreate({ sourceKey: 'user:u-alice/nope', toUid: 'u-bob', sharedBy: 'u-alice' })
  assert.equal(missing.ok, false, '源不存在应拒')
  const stolen = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-mallory' })
  assert.equal(stolen.ok, false, '只能分享自己的 skill')
})

test('shareCreate 隐私门：源含真实敏感内容 → 拒绝（离开本人沙箱=共享语义）', async () => {
  const { store } = freshStore()
  await store.load()
  const leaky = `---\nname: my-notes\ndescription: d\n---\n\n联系人邮箱 alice.wang@company-internal.com 手机 13812345678\n`
  await store.upsertContent({ name: 'my-notes', content: leaky, layer: 'user:u-alice', createdBy: 'u-alice' })
  const r = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  assert.equal(r.ok, false, '隐私扫描应拦下')
  assert.match(String(r.error || ''), /隐私|敏感/, '错误信息要说明是隐私门')
})

test('shareCreate 幂等：pending 期间重复分享同一目标 → 返回既有提案不重建', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const a = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  const b = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  assert.equal(b.ok, true)
  assert.equal(b.share.id, a.share.id)
  assert.equal(b.share.events.filter((e) => e.type === 'created').length, 1, '不应重复记 created')
})

// ── 接受 / 拒绝 ─────────────────────────────────────────────

test('shareDecide accept：目标 L2 出现 origin.type=share 副本 + 状态 accepted', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  const r = await store.shareDecide({ id: share.id, toUid: 'u-bob', accept: true })
  assert.equal(r.ok, true, `accept 应成功：${r.error || ''}`)
  const copy = store.get('user:u-bob/my-notes')
  assert.ok(copy, '目标 L2 应出现副本')
  assert.equal(copy.origin?.type, 'share')
  assert.equal(copy.origin?.sharedBy, 'u-alice', '副本要记发布者')
  assert.match(copy.content, /正文第 1 版/, '副本正文必须含源正文（拒绝空壳）')
  assert.equal(store.shareGet(share.id)?.status, 'accepted')
})

test('shareDecide 越权拒绝：非目标用户不能替人决定', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  const r = await store.shareDecide({ id: share.id, toUid: 'u-mallory', accept: true })
  assert.equal(r.ok, false, '非目标用户应被拒')
  assert.equal(store.shareGet(share.id)?.status, 'pending', '状态不该被动过')
})

test('shareDecide accept 同名 fail-closed：目标已有同名 L2 → 拒绝且提案保持 pending', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  await store.upsertContent({ name: 'my-notes', content: body(9), layer: 'user:u-bob', createdBy: 'u-bob' })
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  const r = await store.shareDecide({ id: share.id, toUid: 'u-bob', accept: true })
  assert.equal(r.ok, false, '同名必须 fail-closed，绝不遮蔽')
  assert.match(store.get('user:u-bob/my-notes').content, /正文第 9 版/, 'bob 自己的 skill 一个字都不能动')
  assert.equal(store.shareGet(share.id)?.status, 'pending', '提案保持 pending 可撤回')
})

test('shareDecide reject：状态 rejected、不建副本、记录保留（审计）', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  const r = await store.shareDecide({ id: share.id, toUid: 'u-bob', accept: false })
  assert.equal(r.ok, true)
  assert.equal(store.get('user:u-bob/my-notes'), null, '拒绝不该建副本')
  const rec = store.shareGet(share.id)
  assert.equal(rec.status, 'rejected')
  assert.ok(rec.events.some((e) => e.type === 'rejected'), '审计时间线要有 rejected 事件')
})

// ── 升级跟随（复用 pristine 机制，user 层源开 shaHistory）──────

test('源更新后，未修改的 share 副本自动跟随（升级要素）', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  await store.shareDecide({ id: share.id, toUid: 'u-bob', accept: true })
  const r = await store.upsertContent({ name: 'my-notes', content: body(2), layer: 'user:u-alice', createdBy: 'u-alice' })
  assert.equal(r.followedForks, 1, '源升级应刷新 1 个 pristine share 副本')
  assert.match(store.get('user:u-bob/my-notes').content, /正文第 2 版/, '副本要跟到新版')
})

test('接收者改过的副本绝不被源升级覆盖', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  await store.shareDecide({ id: share.id, toUid: 'u-bob', accept: true })
  const copy = store.get('user:u-bob/my-notes')
  copy.content = `${copy.content}\nbob 自己的批注，别动\n`
  copy.sha256 = sha(copy.content)
  const r = await store.upsertContent({ name: 'my-notes', content: body(3), layer: 'user:u-alice', createdBy: 'u-alice' })
  assert.equal(r.followedForks, 0, '改过的不刷')
  assert.match(store.get('user:u-bob/my-notes').content, /bob 自己的批注/)
})

// ── 撤回 ────────────────────────────────────────────────────

test('shareRevoke：pristine 副本删除 + 状态 revoked（撤回要素）', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  await store.shareDecide({ id: share.id, toUid: 'u-bob', accept: true })
  const r = await store.shareRevoke({ id: share.id, fromUid: 'u-alice' })
  assert.equal(r.ok, true, `撤回应成功：${r.error || ''}`)
  assert.equal(store.get('user:u-bob/my-notes'), null, 'pristine 副本应被撤走')
  assert.equal(store.shareGet(share.id)?.status, 'revoked')
})

test('shareRevoke：改过的副本保留 + 标 kept-modified（不销毁接收者劳动）', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  await store.shareDecide({ id: share.id, toUid: 'u-bob', accept: true })
  const copy = store.get('user:u-bob/my-notes')
  copy.content = `${copy.content}\nbob 的心血改动\n`
  copy.sha256 = sha(copy.content)
  const r = await store.shareRevoke({ id: share.id, fromUid: 'u-alice' })
  assert.equal(r.ok, true)
  assert.match(store.get('user:u-bob/my-notes').content, /bob 的心血改动/, '改过的必须保留')
  const rec = store.shareGet(share.id)
  assert.equal(rec.status, 'revoked')
  assert.ok(rec.events.some((e) => e.type === 'revoked' && e.keptModified === true), '审计要注明副本被保留')
})

test('shareRevoke 越权拒绝：只有发布者能撤回', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  await store.shareDecide({ id: share.id, toUid: 'u-bob', accept: true })
  const r = await store.shareRevoke({ id: share.id, fromUid: 'u-mallory' })
  assert.equal(r.ok, false)
  assert.ok(store.get('user:u-bob/my-notes'), '副本不该被动')
})

// ── 视角列表 + 持久化 ───────────────────────────────────────

test('shareList 双视角 + 重启后分享关系仍在（同文件原子持久化）', async () => {
  const { store, file } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  await store.shareDecide({ id: share.id, toUid: 'u-bob', accept: true })
  const fromView = store.shareList({ uid: 'u-alice' })
  const toView = store.shareList({ uid: 'u-bob' })
  assert.equal(fromView.outgoing.length, 1, '发布者要看到发出的分享')
  assert.equal(toView.incoming.length, 1, '接收者要看到收到的分享')
  const store2 = createSkillsStore(file, {})
  await store2.load()
  assert.equal(store2.shareGet(share.id)?.status, 'accepted', '重启后状态要还在')
  assert.ok(store2.get('user:u-bob/my-notes'), '重启后副本要还在')
})

// ── H-0086 接收方 Bot 提醒（待通知清单 + 送达回报去重）─────

test('shareNotifyPending：新分享入列 → 回报后出列且 events 落 notified', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  assert.equal(store.shareNotifyPending().length, 1, '新建 pending 分享必须进待提醒清单')
  const r = await store.shareMarkNotified(share.id)
  assert.equal(r.ok, true)
  assert.equal(store.shareNotifyPending().length, 0, '回报后不得再列（防重复骚扰）')
  const events = store.shareGet(share.id).events.map((e) => e.type)
  assert.ok(events.includes('notified'), '送达要进 events 审计时间线')
})

test('shareNotifyPending 只列 pending：接受/拒绝后的分享不再提醒', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  await store.shareDecide({ id: share.id, toUid: 'u-bob', accept: true })
  assert.equal(store.shareNotifyPending().length, 0, 'accepted 分享不在待提醒清单')
})

test('被拒后重新发起 = 新一轮邀请：notifiedAt 清除，重新入待提醒清单', async () => {
  const { store } = freshStore()
  await seedOwnerSkill(store)
  const { share } = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  await store.shareMarkNotified(share.id)
  await store.shareDecide({ id: share.id, toUid: 'u-bob', accept: false })
  const again = await store.shareCreate({ sourceKey: 'user:u-alice/my-notes', toUid: 'u-bob', sharedBy: 'u-alice' })
  assert.equal(again.ok, true, '被拒后允许重新发起')
  assert.equal(store.shareNotifyPending().length, 1, '重新发起必须再次提醒接收方')
})

test('shareMarkNotified：不存在的 id → ok:false 不写入', async () => {
  const { store } = freshStore()
  await store.load()
  const r = await store.shareMarkNotified('u-x:u-y:nope')
  assert.equal(r.ok, false)
})
