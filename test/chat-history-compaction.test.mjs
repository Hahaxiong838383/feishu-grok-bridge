import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { appendHistory, compactHistory, forkHistory, historyFileFor, loadHistory, mergeHistoryFork } from '../lib/chat-history.mjs'

test('历史压缩保留可追溯 checkpoint 且并发追加不丢写', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-history-compact-'))
  await Promise.all(Array.from({ length: 60 }, (_, index) => appendHistory(root, 'session', {
    role: index % 2 ? 'assistant' : 'user', text: `${index}:${'x'.repeat(1200)}`, at: new Date(index * 1000).toISOString(),
  }, { limit: 20 })))
  await compactHistory(root, 'session', { limit: 20 })
  const entries = await loadHistory(root, 'session', 100)
  assert.ok(entries.length <= 20)
  assert.equal(entries[0].role, 'system')
  assert.ok(entries[0].checkpoint?.id)
  assert.match(entries[0].text, /历史压缩 checkpoint/)
  const raw = await fs.readFile(historyFileFor(root, 'session'), 'utf8')
  assert.equal(raw.trim().split('\n').length, entries.length)
})

test('会话 fork 复制上下文并可归并摘要，不修改父会话原记录', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-history-fork-'))
  await appendHistory(root, 'parent', { role: 'user', text: '原问题' })
  const fork = await forkHistory(root, 'parent', 'branch-a', { label: '方案 A' })
  await appendHistory(root, 'branch-a', { role: 'assistant', text: '分叉结论' })
  await mergeHistoryFork(root, 'parent', 'branch-a')
  const parent = await loadHistory(root, 'parent', 20)
  const branch = await loadHistory(root, 'branch-a', 20)
  assert.ok(fork.parent && fork.id)
  assert.equal(branch[0].fork.id, fork.id)
  assert.match(parent.at(-1).text, /分叉归并/)
  assert.equal(parent.filter((entry) => entry.text === '分叉结论').length, 0)
})
