import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createCompanyOntologyApprovalStore } from '../lib/company-ontology-approval-store.mjs'

test('ontology approval store persists engineering simulation without opening production gates', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ontology-approval-'))
  const file = path.join(root, 'approvals.json')
  let clock = new Date('2026-08-12T06:00:00Z')
  const store = createCompanyOntologyApprovalStore(file, { now: () => clock })
  const initial = await store.load()
  assert.equal(initial.sourceItems.length, 8)
  assert.equal(initial.p003Items.length, 36)
  assert.equal(initial.summary.engineeringSimulationComplete, false)
  assert.equal(initial.summary.productionGateSatisfied, false)

  clock = new Date('2026-08-12T06:01:00Z')
  const simulated = await store.applyRecommendations()
  assert.equal(simulated.summary.sourceCompleted, 8)
  assert.equal(simulated.summary.p003Completed, 36)
  assert.equal(simulated.summary.engineeringSimulationComplete, true)
  assert.equal(simulated.summary.productionApprovalEligible, false)
  assert.equal(simulated.summary.productionGateSatisfied, false)
  assert.ok(simulated.p003Items.every((item) => item.activationStatus === 'inactive'))

  const reloaded = createCompanyOntologyApprovalStore(file)
  const restored = await reloaded.load()
  assert.equal(restored.summary.engineeringSimulationComplete, true)
  assert.equal(restored.sourceItems.find((item) => item.key === 'arxiv-official-rss-api').decision, 'approve_for_shadow')
  assert.equal(restored.p003Items.find((item) => item.key === 'p003-impact-019').decision, 'reject')
})

test('ontology approval store rejects invalid decisions and keeps P003 inactive', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ontology-approval-invalid-'))
  const store = createCompanyOntologyApprovalStore(path.join(root, 'approvals.json'))
  await store.load()
  await assert.rejects(store.update({ kind: 'source', key: 'arxiv-official-rss-api', decision: 'approved' }), /invalid simulated decision/)
  await assert.rejects(store.update({ kind: 'p003', key: 'p003-impact-999', decision: 'reject' }), /unknown approval item/)
  const updated = await store.update({ kind: 'p003', key: 'p003-impact-005', decision: 'approve_for_activation_proposal', note: '模拟验证' })
  const item = updated.p003Items.find((entry) => entry.key === 'p003-impact-005')
  assert.equal(item.activationStatus, 'inactive')
  assert.equal(item.note, '模拟验证')
  assert.equal(updated.summary.productionGateSatisfied, false)
})

test('ontology approval store serializes reset before a following update without losing the update', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ontology-approval-serialized-'))
  const store = createCompanyOntologyApprovalStore(path.join(root, 'approvals.json'))
  await store.load()
  await store.applyRecommendations()

  const resetPromise = store.reset()
  const updatePromise = store.update({
    kind: 'source',
    key: 'arxiv-official-rss-api',
    decision: 'approve_for_shadow',
    note: 'reset 后的模拟决定',
  })
  await Promise.all([resetPromise, updatePromise])

  const snapshot = store.snapshot()
  const item = snapshot.sourceItems.find((entry) => entry.key === 'arxiv-official-rss-api')
  assert.equal(item.decision, 'approve_for_shadow')
  assert.equal(item.note, 'reset 后的模拟决定')
  assert.equal(snapshot.summary.sourceCompleted, 1)
  assert.equal(snapshot.summary.productionGateSatisfied, false)
})
