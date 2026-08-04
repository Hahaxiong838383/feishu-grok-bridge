import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { buildArchitectureSnapshot } from '../lib/architecture-snapshot.mjs'
import {
  createArchitectureHistoryStore,
  diffArchitectureSnapshots,
  summarizeArchitectureSnapshot,
} from '../lib/architecture-history-store.mjs'

function snapshot({ generatedAt, driftItems = [], componentStatus = 'healthy' } = {}) {
  const value = buildArchitectureSnapshot({
    controlVersion: 'v1.40.0',
    generatedAt: generatedAt || '2026-08-04T08:00:00.000Z',
    drift: { checkedAt: generatedAt, items: driftItems },
  })
  value.components = value.components.map((item) => item.id === 'control-plane' ? { ...item, status: componentStatus } : item)
  return value
}

test('架构 Diff 覆盖组件、状态、协议、代码路径和漂移变化', () => {
  const before = summarizeArchitectureSnapshot(snapshot())
  const afterValue = snapshot({
    generatedAt: '2026-08-04T08:05:00.000Z',
    componentStatus: 'attention',
    driftItems: [{ id: 'route:missing', category: 'route', severity: 'critical', title: '路由缺失', detail: '关键路由不存在' }],
  })
  afterValue.components = afterValue.components.map((item) => item.id === 'control-plane' ? { ...item, codeFiles: [...item.codeFiles, 'control-plane/lib/new-file.mjs'] } : item)
  afterValue.protocols = [...afterValue.protocols, { id: 'new-protocol', label: '新协议', description: '测试' }]
  const after = summarizeArchitectureSnapshot(afterValue)
  const diff = diffArchitectureSnapshots(before, after)
  assert.equal(diff.hasChanges, true)
  assert.ok(diff.statusChanged.some((item) => item.id === 'control-plane' && item.to === 'attention'))
  assert.ok(diff.codePathChanged.some((item) => item.id === 'control-plane' && item.added.includes('control-plane/lib/new-file.mjs')))
  assert.ok(diff.protocolChanged.some((item) => item.id === 'new-protocol' && item.change === 'added'))
  assert.ok(diff.driftOpened.some((item) => item.id === 'route:missing'))
})

test('revision 不变不重复写历史，文件 0600，告警首次、恢复和冷却均持久化去重', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-arch-history-'))
  const file = path.join(root, 'architecture-history.v1.json')
  let current = new Date('2026-08-04T08:00:00.000Z')
  const now = () => new Date(current)
  const problem = [{ id: 'service:runner:mini', category: 'service', severity: 'critical', title: 'Runner 未连接', detail: 'Mini Runner 实时信号异常' }]
  try {
    const store = createArchitectureHistoryStore(file, { now, cooldownMs: 15 * 60 * 1000 })
    await store.load()
    const first = await store.record(snapshot({ generatedAt: current.toISOString(), driftItems: problem }))
    assert.equal(first.changed, true)
    assert.equal(first.history.retained, 1)
    assert.equal(first.alerts.events.length, 1)
    assert.equal(first.alerts.events[0].type, 'opened')
    assert.equal(first.alerts.events[0].notify, true)
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600)

    current = new Date('2026-08-04T08:00:10.000Z')
    const same = await store.record(snapshot({ generatedAt: current.toISOString(), driftItems: problem }))
    assert.equal(same.changed, false)
    assert.equal(same.history.retained, 1)
    assert.equal(same.alerts.events.length, 0)

    const restarted = createArchitectureHistoryStore(file, { now, cooldownMs: 15 * 60 * 1000 })
    await restarted.load()
    const afterRestart = await restarted.record(snapshot({ generatedAt: current.toISOString(), driftItems: problem }))
    assert.equal(afterRestart.alerts.events.length, 0)

    current = new Date('2026-08-04T08:05:00.000Z')
    const resolved = await restarted.record(snapshot({ generatedAt: current.toISOString(), driftItems: [] }))
    assert.equal(resolved.alerts.events[0].type, 'resolved')
    assert.equal(resolved.alerts.events[0].notify, true)

    current = new Date('2026-08-04T08:06:00.000Z')
    const suppressed = await restarted.record(snapshot({ generatedAt: current.toISOString(), driftItems: problem }))
    assert.equal(suppressed.alerts.events[0].type, 'reopened_suppressed')
    assert.equal(suppressed.alerts.events[0].notify, false)

    current = new Date('2026-08-04T08:25:00.000Z')
    await restarted.record(snapshot({ generatedAt: current.toISOString(), driftItems: [] }))
    current = new Date('2026-08-04T08:26:00.000Z')
    const reopened = await restarted.record(snapshot({ generatedAt: current.toISOString(), driftItems: problem }))
    assert.equal(reopened.alerts.events[0].type, 'reopened')
    assert.equal(reopened.alerts.events[0].notify, true)
    assert.ok(reopened.alerts.recent.some((item) => item.type === 'resolved'))
    assert.ok(reopened.history.retained >= 5)

    const persisted = await fs.readFile(file, 'utf8')
    assert.doesNotMatch(persisted, /\/Users\/|\/home\/|cli_[A-Za-z0-9]{8}|open_id|Bearer\s+[A-Za-z0-9._-]{16,}|refresh_token|access_token|SERVICE_TOKEN/i)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
