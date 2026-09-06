/**
 * 记忆生效仪表（2026-09-06）：召回/捕获/镜像三路计数 + 快照隔离。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createMemoryGauge } from '../lib/memory-gauge.mjs'

test('召回：ok+items 才算注入，ok 零条=none，gate/group 分桶，error 单列', () => {
  let t = 1_757_000_000_000
  const g = createMemoryGauge({ now: () => (t += 1000) })
  g.recall({ reason: 'ok', items: 3 })
  g.recall({ reason: 'ok', items: 0 })
  g.recall({ reason: 'gate' })
  g.recall({ reason: 'gate' })
  g.recall({ reason: 'group' })
  g.recall({ reason: 'fetch:timeout' })
  g.recall({ reason: 'fetch:timeout' })
  g.recall({ reason: 'fetch:mcp-error' })
  g.recall({ reason: 'no-hits' })
  g.recall({ reason: 'all-deduped' })
  g.recall({ reason: 'empty-query' })
  g.recall(undefined)
  const s = g.snapshot().recall
  assert.equal(s.inject, 1)
  assert.equal(s.items, 3)
  assert.equal(s.none, 4, 'ok 零条 + no-hits + all-deduped + undefined 各算一次 none')
  assert.deepEqual(s.skip, { gate: 2, group: 1, 'empty-query': 1 })
  assert.equal(s.error, 3)
  assert.deepEqual(s.errorBy, { 'fetch:timeout': 2, 'fetch:mcp-error': 1 })
  assert.match(s.lastInjectAt, /^2025-/)
})

test('捕获：written 累加、skipped 按原因分桶、fail 单列，exchanges 是总数', () => {
  const g = createMemoryGauge()
  g.capture({ written: 2 })
  g.capture({ written: 0, skipped: 'privacy' })
  g.capture({ skipped: 'short' })
  g.capture({})
  g.captureFail()
  const s = g.snapshot().capture
  assert.equal(s.exchanges, 5)
  assert.equal(s.written, 2)
  assert.deepEqual(s.skipped, { privacy: 1, short: 1, none: 1 })
  assert.equal(s.fail, 1)
})

test('快照是拷贝：改快照不影响仪表；extra 原样并入；startedAt 固定', () => {
  const g = createMemoryGauge({ now: () => 1_757_000_000_000 })
  const a = g.snapshot({ conflict: { llmFail: 7 } })
  a.recall.skip.gate = 99
  a.capture.skipped.x = 1
  g.mirrorPushed()
  const b = g.snapshot()
  assert.deepEqual(b.recall.skip, {})
  assert.deepEqual(b.capture.skipped, {})
  assert.equal(a.conflict.llmFail, 7)
  assert.equal(b.conflict, undefined)
  assert.equal(b.mirror.pushed, 1)
  assert.equal(a.startedAt, b.startedAt)
})
