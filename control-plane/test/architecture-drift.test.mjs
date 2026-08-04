import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { buildArchitectureSnapshot } from '../lib/architecture-snapshot.mjs'
import {
  codeIssues,
  inspectArchitectureDrift,
  registryIssues,
  routeIssues,
  serviceIssues,
} from '../lib/architecture-drift.mjs'

function healthySnapshot() {
  return buildArchitectureSnapshot({
    controlVersion: 'v1.40.0',
    users: [{ active: true, appId: 'redacted', executionSite: 'dev198' }],
    leases: [{ appId: 'redacted', site: 'dev198' }],
    runtime: {
      sites: {
        dev198: { stale: false, latest: { site: { version: 'test' }, platform: { bridgeConnected: true, runnerWorkerConnected: true, behaviorContractVersion: 'contract-v1', botsTotal: 1, botsConnected: 1 } } },
        mini: { stale: false, latest: { site: { version: 'test' }, platform: { bridgeConnected: true, runnerWorkerConnected: true, behaviorContractVersion: 'contract-v1', botsTotal: 0, botsConnected: 0 } } },
      },
    },
  })
}

test('真实注册表、关键代码和控制面路由对账后只保留记忆可观测性说明', async () => {
  const planeRoot = path.resolve(import.meta.dirname, '..')
  const repoRoot = path.resolve(planeRoot, '..')
  const serverSource = await fs.readFile(path.join(planeRoot, 'server.mjs'), 'utf8')
  const drift = await inspectArchitectureDrift({
    snapshot: healthySnapshot(), repoRoot, planeRoot, serverSource,
    checkedAt: '2026-08-04T08:00:00.000Z',
  })
  assert.equal(drift.status, 'healthy')
  assert.equal(drift.summary.critical, 0)
  assert.equal(drift.summary.attention, 0)
  assert.ok(drift.items.some((item) => item.id === 'service:memory-observability-gap' && item.severity === 'info'))
  assert.doesNotMatch(JSON.stringify(drift), /redacted|cli_|open_id|token|\/Users\//i)
})

test('注册表重复 ID、悬空依赖和未登记协议会被确定性拦截', () => {
  const registry = {
    components: [
      { id: 'a', label: 'A', codeFiles: [], dependencies: ['missing'], protocols: ['unknown'] },
      { id: 'a', label: 'A2', codeFiles: ['a.mjs'], dependencies: [], protocols: [] },
    ],
    edges: [{ id: 'edge', from: 'a', to: 'missing', protocol: 'unknown' }],
    protocols: [], flows: [], layers: [], routes: [],
  }
  const items = registryIssues(registry)
  assert.ok(items.some((item) => item.id === 'registry:duplicate:component:a' && item.severity === 'critical'))
  assert.ok(items.some((item) => item.id === 'registry:dangling-dependency:a:missing'))
  assert.ok(items.some((item) => item.id === 'registry:protocol:a:unknown'))
  assert.ok(items.some((item) => item.id === 'registry:dangling-edge:edge'))
})

test('关键代码缺失和未进入组件登记会形成代码漂移', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-arch-drift-'))
  try {
    const registry = {
      components: [{ id: 'control-plane', codeFiles: ['control-plane/server.mjs'] }],
      tenantManagement: { stages: [] },
      codeWatch: [
        { file: 'control-plane/server.mjs', componentId: 'control-plane' },
        { file: 'control-plane/lib/architecture-drift.mjs', componentId: 'control-plane' },
      ],
    }
    const items = await codeIssues(registry, { repoRoot: root, planeRoot: root })
    assert.ok(items.some((item) => item.id === 'code:missing:control-plane/server.mjs' && item.severity === 'critical'))
    assert.ok(items.some((item) => item.id === 'code:unregistered:control-plane/lib/architecture-drift.mjs'))
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('关键路由删除和新增但未登记分别产生 critical 与 attention', () => {
  const registry = {
    routes: [
      { id: 'GET:/healthz', method: 'GET', path: '/healthz', componentId: 'control-plane' },
      { id: 'GET:/admin/api/architecture', method: 'GET', path: '/admin/api/architecture', componentId: 'control-plane' },
    ],
  }
  const source = "if (req.method === 'GET' && p === '/healthz') {}\nif (req.method === 'GET' && p === '/admin/api/runtime') {}"
  const items = routeIssues(registry, source)
  assert.ok(items.some((item) => item.id === 'route:missing:GET:/admin/api/architecture' && item.severity === 'critical'))
  assert.ok(items.some((item) => item.id === 'route:unregistered:GET:/admin/api/runtime' && item.severity === 'attention'))
})

test('站点过期、Bridge/Runner 异常、租约不一致和契约漂移均有服务漂移项', () => {
  const snapshot = healthySnapshot()
  snapshot.sites.dev198.stale = true
  snapshot.sites.mini.bridgeConnected = false
  snapshot.sites.mini.runnerConnected = false
  snapshot.sites.mini.assignedBots = 2
  snapshot.sites.mini.leasedBots = 1
  snapshot.tenantManagement.metrics.contractVersions = ['a', 'b']
  const items = serviceIssues(snapshot)
  assert.ok(items.some((item) => item.id === 'service:stale:dev198'))
  assert.ok(items.some((item) => item.id === 'service:bridge:mini' && item.severity === 'critical'))
  assert.ok(items.some((item) => item.id === 'service:runner:mini' && item.severity === 'critical'))
  assert.ok(items.some((item) => item.id === 'service:lease:mini'))
  assert.ok(items.some((item) => item.id === 'service:behavior-contract'))
})
