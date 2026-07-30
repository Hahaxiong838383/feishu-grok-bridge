/**
 * fork 自动跟随不能被"记账落后"冻死（2026-07-30）。
 *
 * 真实事故：某用户 23 个 fork 里两个关键 skill 冻在旧版半天，Bot 行为与其他人
 * 不同且零报错——因为 refreshPristineForks 只比 origin.sourceSha，一旦 fork 正文
 * 与记账不同步（历史上绕过 store 直改 skills.json 就会），fork 被永久判成
 * "用户改过"而停止跟随。修法：共享层记 shaHistory，fork 正文命中任一历史版本
 * 即认定未修改、继续跟随；真改过的仍受保护。
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createSkillsStore } from '../lib/skills-store.mjs'

const sha = (s) => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex')
const body = (n) => `---\nname: demo\ndescription: d\n---\n\n# demo v${n}\n正文第 ${n} 版\n`

function freshStore() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fork-follow-')), 'skills.json')
  return createSkillsStore(file, {})
}

async function seedPlatformAndFork(store) {
  await store.load()
  await store.upsertContent({ name: 'demo', content: body(1), layer: 'platform', createdBy: 'admin' })
  const forked = await store.fork({ key: 'demo', uid: 'u-1', layerLabel: '系统全局层' })
  assert.equal(forked.ok, true, 'fork 应成功')
  return forked
}

test('共享层更新后，未修改的 fork 自动跟随', async () => {
  const store = freshStore()
  await seedPlatformAndFork(store)
  const r = await store.upsertContent({ name: 'demo', content: body(2), layer: 'platform', createdBy: 'admin' })
  assert.equal(r.followedForks, 1, '应刷新 1 个 pristine fork')
  const fork = store.get('user:u-1/demo')
  assert.match(fork.content, /正文第 2 版/, 'fork 内容要跟到新版')
})

test('shaHistory 记录共享层历史版本', async () => {
  const store = freshStore()
  await seedPlatformAndFork(store)
  await store.upsertContent({ name: 'demo', content: body(2), layer: 'platform', createdBy: 'admin' })
  await store.upsertContent({ name: 'demo', content: body(3), layer: 'platform', createdBy: 'admin' })
  const src = store.get('demo')
  assert.ok(Array.isArray(src.shaHistory), 'platform skill 要有 shaHistory')
  assert.ok(src.shaHistory.length >= 2, `历史应 ≥2 条，实际 ${src.shaHistory.length}`)
  assert.equal(src.shaHistory.includes(src.sha256), false, '当前 sha 不该混进历史')
})

test('记账落后但正文是历史版本 → 仍自动跟随（本次事故的回归锁）', async () => {
  const store = freshStore()
  await seedPlatformAndFork(store)
  await store.upsertContent({ name: 'demo', content: body(2), layer: 'platform', createdBy: 'admin' })
  // 模拟"绕过 store 直改"造成的记账落后：正文是 v2（已跟随过），但把
  // origin.sourceSha 改回 v1 的 sha
  const fork = store.get('user:u-1/demo')
  fork.origin = { ...fork.origin, sourceSha: sha(body(1)) }
  const r = await store.upsertContent({ name: 'demo', content: body(3), layer: 'platform', createdBy: 'admin' })
  assert.equal(r.followedForks, 1, '记账落后不该阻止跟随')
  assert.match(store.get('user:u-1/demo').content, /正文第 3 版/)
})

test('用户真改过的 fork 绝不被覆盖', async () => {
  const store = freshStore()
  await seedPlatformAndFork(store)
  const fork = store.get('user:u-1/demo')
  fork.content = `${fork.content}\n用户自己加的一行，别动我\n`
  fork.sha256 = sha(fork.content)
  const r = await store.upsertContent({ name: 'demo', content: body(9), layer: 'platform', createdBy: 'admin' })
  assert.equal(r.followedForks, 0, '改过的 fork 不该被刷新')
  assert.match(store.get('user:u-1/demo').content, /用户自己加的一行/, '用户改动必须保留')
})
