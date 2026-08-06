import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createReleaseAnnouncementStore } from '../lib/release-announcement-store.mjs'

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-release-store-'))
  let clock = Date.parse('2026-08-06T06:00:00.000Z')
  const file = path.join(root, 'release-announcements.json')
  const store = createReleaseAnnouncementStore(file, { now: () => clock })
  await store.load()
  return { store, file, setClock: (value) => { clock = value } }
}

const USERS = [
  { uid: 'u-old', personId: 'p-one', appId: 'app-old', openId: 'open-old', active: true, engine: 'grok', executionSite: 'dev198', lastActiveAt: '2026-08-05T00:00:00Z' },
  { uid: 'u-new', personId: 'p-one', appId: 'app-new', openId: 'open-new', active: true, engine: 'kimi', executionSite: 'dev198', lastActiveAt: '2026-08-06T00:00:00Z' },
  { uid: 'u-mini-old', personId: 'p-two', appId: 'app-mini-old', openId: 'open-mini-old', active: true, engine: 'grok', executionSite: 'mini', lastActiveAt: '2026-08-05T00:00:00Z' },
  { uid: 'u-dev-new', personId: 'p-two', appId: 'app-dev-new', openId: 'open-dev-new', active: true, engine: 'grok', executionSite: 'dev198', lastActiveAt: '2026-08-06T00:00:00Z' },
]

function announcement(overrides = {}) {
  return {
    announcementId: 'release-20260806-feedback',
    title: '我要吐槽',
    purpose: '任务卡新增问题反馈入口',
    expectedEffect: '遇到问题时可以直接打开反馈表单',
    actionText: '去反馈',
    actionUrl: 'https://futurus.feishu.cn/share/base/form/form-token',
    behaviorContractVersion: '2026-08-06.1',
    ...overrides,
  }
}

test('按 person 跨站点去重并选择最近活跃 Bot，再由对应站点领取', async () => {
  const { store } = await fixture()
  const published = await store.publish(announcement())
  assert.equal(published.created, true)
  const dev = store.pending(USERS, { site: 'dev198' })
  assert.equal(dev.length, 2)
  assert.equal(dev[0].uid, 'u-new')
  assert.equal(dev[0].appId, 'app-new')
  assert.equal(dev[1].uid, 'u-dev-new')
  assert.match(dev[0].body, /功能.*任务卡新增问题反馈入口/)
  assert.match(dev[0].body, /预期效果.*直接打开反馈表单/)
  const mini = store.pending(USERS, { site: 'mini' })
  assert.deepEqual(mini, [], '同一 person 的较旧 Mini Bot 不得再收到第二张公告')
})

test('ACK 后重启仍不重复，同 ID 异内容 fail-closed', async () => {
  const { store, file } = await fixture()
  await store.publish(announcement())
  const users = USERS.filter((user) => user.personId === 'p-one')
  const [item] = store.pending(users, { site: 'dev198' })
  await store.ack({ ...item, messageId: 'message-1' })
  assert.deepEqual(store.pending(users, { site: 'dev198' }), [])
  const restarted = createReleaseAnnouncementStore(file)
  await restarted.load()
  assert.deepEqual(restarted.pending(users, { site: 'dev198' }), [])
  await assert.rejects(
    restarted.publish(announcement({ purpose: '被篡改的新内容' })),
    /already published with different content/,
  )
})

test('UID/引擎灰度、perBot 与不可信按钮地址均受控', async () => {
  const { store } = await fixture()
  await store.publish(announcement({
    announcementId: 'release-targeted',
    audience: { uids: ['u-old', 'u-new'], engines: ['grok'], perBot: true },
  }))
  const pending = store.pending(USERS, { site: 'dev198' })
  assert.deepEqual(pending.map((item) => item.uid), ['u-old'])
  await assert.rejects(
    store.publish(announcement({ announcementId: 'release-evil', actionUrl: 'https://evil.example/phish' })),
    /not trusted/,
  )
})
