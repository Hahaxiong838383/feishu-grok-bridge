import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  createMemoryLifecycleStore,
  lifecycleToTier,
  memoryPageKey,
  normalizeMemoryLifecycle,
  tierToLifecycle,
} from '../lib/memory-lifecycle.mjs'

const NOW = Date.parse('2026-07-30T10:00:00+08:00')

async function tempRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'h-memory-life-'))
}

test('短中长期映射 ai-memory 原生 tier，认知类型保持独立', () => {
  assert.equal(lifecycleToTier('short'), 'working')
  assert.equal(lifecycleToTier('mid'), 'episodic')
  assert.equal(lifecycleToTier('long'), 'semantic')
  assert.equal(tierToLifecycle('procedural'), 'long')
  assert.deepEqual(normalizeMemoryLifecycle({
    lifecycle: 'short',
    cognitiveType: 'semantic',
    memoryKind: 'rule',
  }), {
    lifecycle: 'short',
    cognitiveType: 'semantic',
    kind: 'rule',
    expiresAt: null,
    autoExpire: false,
  })
})

test('每用户 lifecycle sidecar 为 0600，按 workspace/project/path 隔离同名页', async () => {
  const root = await tempRoot()
  const store = createMemoryLifecycleStore({ root, now: () => NOW })
  const a = { workspace: 'default', project: 'a', path: 'notes/same.md' }
  const b = { workspace: 'default', project: 'b', path: 'notes/same.md' }
  await store.set('u1', a, { lifecycle: 'short', cognitiveType: 'episodic', memoryKind: 'fact' }, 'working')
  await store.set('u1', b, { lifecycle: 'long', cognitiveType: 'semantic', memoryKind: 'decision' }, 'semantic')
  assert.notEqual(memoryPageKey(a), memoryPageKey(b))
  assert.equal((await store.get('u1', a)).lifecycle, 'short')
  assert.equal((await store.get('u1', b)).kind, 'decision')
  assert.equal((await fs.stat(store.fileOf('u1'))).mode & 0o777, 0o600)
})

test('到期清理只返回 autoExpire=true 且未 pinned 的条目', async () => {
  const root = await tempRoot()
  const store = createMemoryLifecycleStore({ root, now: () => NOW })
  const due = { workspace: 'default', project: 'main', path: 'notes/due.md' }
  const pinned = { workspace: 'default', project: 'main', path: 'notes/pinned.md' }
  const manual = { workspace: 'default', project: 'main', path: 'notes/manual.md' }
  await store.set('u1', due, {
    lifecycle: 'short', cognitiveType: 'episodic', memoryKind: 'fact',
    expiresAt: '2026-07-29T00:00:00+08:00', autoExpire: true,
  })
  await store.set('u1', pinned, {
    lifecycle: 'short', cognitiveType: 'episodic', memoryKind: 'fact',
    expiresAt: '2026-07-29T00:00:00+08:00', autoExpire: true,
  })
  await store.set('u1', manual, {
    lifecycle: 'short', cognitiveType: 'episodic', memoryKind: 'fact',
    expiresAt: '2026-07-29T00:00:00+08:00', autoExpire: false,
  })
  const native = new Map([[memoryPageKey(pinned), { pinned: true }]])
  const expired = await store.expired('u1', native)
  assert.deepEqual(expired.map((entry) => entry.path), ['notes/due.md'])
})

test('非法到期时间与未知分类 fail-closed 到安全默认', () => {
  assert.throws(() => normalizeMemoryLifecycle({ expiresAt: 'not-a-date', autoExpire: true }), /invalid memory expiry/)
  assert.deepEqual(normalizeMemoryLifecycle({ lifecycle: 'forever', cognitiveType: 'dream', memoryKind: 'secret' }, 'episodic'), {
    lifecycle: 'mid',
    cognitiveType: 'episodic',
    kind: 'fact',
    expiresAt: null,
    autoExpire: false,
  })
})
