import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createOrphanRecoveryStore } from '../lib/orphan-recovery-store.mjs'

test('orphan 报告保留脱敏摘要和显示名，重跑必须二次确认并形成审计', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-orphan-store-'))
  const store = createOrphanRecoveryStore(root)
  await store.saveReport({
    generatedAt: '2026-07-28T00:00:00.000Z',
    summary: { total: 1, replayable: 1, compute: 1 },
    orphans: [{
      orphanId: 'abcdef1234567890',
      kind: 'compute',
      engine: 'grok',
      appRef: 'app-secret-ref',
      taskRef: 'task-secret-ref',
      userName: '鸿轩',
      botName: '鸿轩 Bot',
      taskSummary: '查询本周绩效',
      taskAt: '2026-07-28T00:00:00.000Z',
      replayAvailable: true,
      prompt: 'must not persist',
      uid: 'must-not-persist',
    }],
  })
  assert.equal((await store.enqueue('abcdef1234567890', 'rerun')).ok, false)
  const queued = await store.enqueue('abcdef1234567890', 'rerun', { confirm: 'RERUN' })
  assert.equal(queued.ok, true)
  const [op] = await store.pendingOps()
  await store.applyResults([{ opId: op.opId, ok: true, code: 'RERUN_DELIVERED', message: 'done' }])
  const view = await store.view()
  assert.equal(view.pending.length, 0)
  assert.equal(view.audit[0].action, 'rerun')
  assert.equal(view.report.orphans[0].status, 'operator_rerun')
  assert.equal(view.report.orphans[0].userName, '鸿轩')
  assert.equal(view.report.orphans[0].taskSummary, '查询本周绩效')
  assert.equal(view.report.orphans[0].taskAt, '2026-07-28T00:00:00.000Z')
  assert.doesNotMatch(JSON.stringify(view), /must not persist|must-not-persist/)
})

test('探测操作可重复去重并保存匿名探测结果', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-orphan-probe-'))
  const store = createOrphanRecoveryStore(root)
  await store.saveReport({ orphans: [{ orphanId: '1234567890abcdef', replayAvailable: false }] })
  const first = await store.enqueue('1234567890abcdef', 'probe')
  const second = await store.enqueue('1234567890abcdef', 'probe')
  assert.equal(second.duplicate, true)
  assert.equal(first.opId, second.opId)
  await store.applyResults([{ opId: first.opId, ok: true, probe: { state: 'orphaned', workerConnected: true } }])
  assert.equal((await store.view()).report.orphans[0].probe.state, 'orphaned')
})
