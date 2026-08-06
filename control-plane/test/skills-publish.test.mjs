import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { dashboardPage } from '../lib/html.mjs'
import { publishPlatformSkill } from '../lib/skills-publish.mjs'
import { scanSharedSkillContent } from '../lib/skills-scan.mjs'
import { createSkillsStore } from '../lib/skills-store.mjs'
import { createSkillRevisionsStore } from '../lib/skill-revisions-store.mjs'

const cleanSkill = (body = '按用户要求创建日程，写后回读。') => `---
name: schedule-collab
description: 通用日程协作
---

${body}
`

test('L0 发布固定 platform 层、可幂等更新并对所有用户后台可见', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-skills-publish-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const store = createSkillsStore(path.join(dir, 'skills.json'))
  await store.load()

  const first = await publishPlatformSkill(store, {
    name: 'schedule-collab',
    content: cleanSkill(),
    summaryZh: '通用日程协作',
  })
  assert.equal(first.ok, true)
  assert.equal(first.layer, 'platform')
  assert.equal(first.changed, true)

  const second = await publishPlatformSkill(store, {
    name: 'schedule-collab',
    content: cleanSkill(),
    summaryZh: '通用日程协作',
  })
  assert.equal(second.ok, true)
  assert.equal(second.changed, false)

  const third = await publishPlatformSkill(store, {
    name: 'schedule-collab',
    content: cleanSkill('按用户要求创建或更新日程，写后回读并主动汇报。'),
    summaryZh: '通用日程协作',
  })
  assert.equal(third.ok, true)
  assert.equal(third.changed, true)
  assert.notEqual(third.sha256, first.sha256)

  const orgStore = createSkillsStore(path.join(dir, 'org-skills.json'))
  await orgStore.load()
  const orgSkill = await orgStore.addContent({
    name: 'same-name',
    content: cleanSkill(),
    layer: 'org:team',
  })
  assert.equal(orgSkill.ok, true)
  const crossLayer = await publishPlatformSkill(orgStore, {
    name: 'same-name',
    content: cleanSkill(),
  })
  assert.equal(crossLayer.ok, false)
  assert.match(crossLayer.error, /禁止跨层覆盖/)

  const sharedSkills = store.list().filter((skill) => skill.layer === 'platform')
  for (const uid of ['u-grok', 'u-kimi']) {
    const html = dashboardPage(
      { uid, name: uid, engine: uid.includes('kimi') ? 'kimi' : 'grok', xai: {}, kimi: {} },
      { mySkills: [], sharedSkills },
    )
    assert.match(html, /schedule-collab/)
  }
})

test('L0/L1 拒绝共享隐私，L2 个人层不被共享规则误伤', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-skills-privacy-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const store = createSkillsStore(path.join(dir, 'skills.json'), {
    sharedPrivacyPatterns: [[/内部代号甲/g, '本地敏感词']],
  })
  await store.load()

  for (const [body, expected] of [
    ['联系人 test@example.com', '邮箱地址'],
    ['邀请 ou_1234567890abcdef', '飞书人员、会话或应用标识符'],
    ['读取 http://192.168.1.8/doc', '内网地址'],
    ['路径 /home/chuan/private', '个人或租户绝对路径'],
    ['内部代号甲', '本地敏感词'],
  ]) {
    const result = await store.addContent({
      name: `shared-${expected.length}-${body.length}`.toLowerCase(),
      content: cleanSkill(body),
      layer: 'platform',
    })
    assert.equal(result.ok, false)
    assert.match(result.error, new RegExp(expected))
  }

  const org = await store.addContent({
    name: 'org-private',
    content: cleanSkill('联系 team@example.com'),
    layer: 'org:team',
  })
  assert.equal(org.ok, false)

  const personal = await store.addContent({
    name: 'personal-contact',
    content: cleanSkill('联系 test@example.com'),
    layer: 'user:u1',
  })
  assert.equal(personal.ok, true)
})

test('内置 lark-schedule-collab 是可发布的脱敏通用版', async () => {
  const content = await fs.readFile(
    new URL('../builtin-skills/lark-schedule-collab/SKILL.md', import.meta.url),
    'utf8',
  )
  assert.equal(scanSharedSkillContent(content).ok, true)
  assert.doesNotMatch(content, /ai-collab-method/)
  for (const dependency of ['lark-calendar', 'lark-contact', 'lark-shared']) {
    assert.match(content, new RegExp(`- ${dependency}`))
  }
})

test('个人 Skill 更新使用 expectedSha 防覆盖，并在替换前保存可回滚版本', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-skills-revisions-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const revisions = createSkillRevisionsStore({ rootDir: path.join(dir, 'revisions') })
  const store = createSkillsStore(path.join(dir, 'skills.json'), { revisionStore: revisions })
  await store.load()
  const first = await store.upsertContent({
    name: 'meeting-notes', layer: 'user:u1', content: cleanSkill('旧正文'), createdBy: 'u1', expectedSha: '',
  })
  assert.equal(first.ok, true)
  const stale = await store.upsertContent({
    name: 'meeting-notes', layer: 'user:u1', content: cleanSkill('不应覆盖'), createdBy: 'u1', expectedSha: '0'.repeat(64),
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'STALE')
  assert.equal(store.get(first.key).sha256, first.skill.sha256)

  const updated = await store.upsertContent({
    name: 'meeting-notes', layer: 'user:u1', content: cleanSkill('新正文'), createdBy: 'u1',
    expectedSha: first.skill.sha256, revisionMeta: { reason: 'bot-update', proposalId: 'proposal-1' },
  })
  assert.equal(updated.ok, true)
  const history = await revisions.list(first.key)
  assert.equal(history.length, 1)
  assert.equal(history[0].sha256, first.skill.sha256)
  const snapshot = await revisions.get(first.key, history[0].id)
  assert.match(snapshot.content, /旧正文/)
  assert.equal(snapshot.proposalId, 'proposal-1')
})
