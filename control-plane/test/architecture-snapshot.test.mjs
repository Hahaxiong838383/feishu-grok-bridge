import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { buildArchitectureSnapshot } from '../lib/architecture-snapshot.mjs'
import { architectureRegistry } from '../lib/architecture-registry.mjs'

test('架构快照聚合双站、Bot 分配与唯一租约，不暴露用户和 App 标识', () => {
  const snapshot = buildArchitectureSnapshot({
    controlVersion: '1.38.0',
    generatedAt: '2026-08-02T08:00:00.000Z',
    runtime: {
      sites: {
        dev198: {
          stale: false,
          latest: {
            collectedAt: '2026-08-02T07:59:58.000Z',
            site: { version: 'abc1234' },
            platform: { bridgeConnected: true, runnerWorkerConnected: true, behaviorContractVersion: '2026-08-03.1', botsConnected: 11, botsTotal: 11 },
          },
        },
        mini: {
          stale: false,
          latest: {
            collectedAt: '2026-08-02T07:59:57.000Z',
            site: { version: 'def5678' },
            platform: { bridgeConnected: true, runnerWorkerConnected: true, behaviorContractVersion: '2026-08-03.1', botsConnected: 1, botsTotal: 1 },
          },
        },
      },
    },
    users: [
      { uid: 'private-user', personId: 'person-secret-1', appId: 'cli_secret_1', active: true, executionSite: 'dev198' },
      { uid: 'private-mini', personId: 'person-secret-2', appId: 'cli_secret_2', active: true, executionSite: 'mini' },
    ],
    persons: [
      { personId: 'person-secret-1', subs: { xai: { bound: true } } },
      { personId: 'person-secret-2', subs: { kimi: { bound: true, needRebind: true } } },
    ],
    leases: [
      { appId: 'cli_secret_1', site: 'dev198' },
      { appId: 'cli_secret_2', site: 'mini' },
    ],
    orphanRecovery: { report: { summary: { total: 0 } }, pending: [] },
  })

  assert.equal(snapshot.summary.activeBots, 2)
  assert.equal(snapshot.summary.activeLeases, 2)
  assert.equal(snapshot.sites.dev198.status, 'healthy')
  assert.equal(snapshot.sites.mini.status, 'healthy')
  assert.equal(snapshot.refresh.visibleMs, 30_000)
  assert.equal(snapshot.refresh.hiddenMs, 120_000)
  assert.equal(snapshot.refresh.passive, 'sse')
  assert.equal(snapshot.schemaVersion, 5)
  assert.ok(snapshot.components.length >= 26)
  assert.ok(snapshot.edges.length >= 30)
  assert.ok(snapshot.edges.every((edge) => edge.path && edge.points?.length >= 2))
  assert.ok(snapshot.protocols.length >= 18)
  assert.ok(snapshot.routes.length >= 30)
  assert.ok(snapshot.inventory.codeWatch >= 16)
  assert.ok(snapshot.flows.some((flow) => flow.id === 'long-task'))
  assert.ok(snapshot.flows.some((flow) => flow.id === 'multi-tenant'))
  assert.equal(snapshot.components.find((item) => item.id === 'site:mini').status, 'healthy')
  assert.equal(snapshot.components.find((item) => item.id === 'behavior-parity').status, 'healthy')
  assert.deepEqual(snapshot.tenantManagement.metrics.contractVersions, ['2026-08-03.1'])
  assert.equal(snapshot.tenantManagement.metrics.people, 2)
  assert.equal(snapshot.tenantManagement.metrics.boundSubscriptions, 2)
  assert.equal(snapshot.tenantManagement.metrics.subscriptionsNeedRebind, 1)
  assert.equal(snapshot.tenantManagement.stages.length, 8)
  assert.doesNotMatch(JSON.stringify(snapshot), /private-user|private-mini|cli_secret/)
  assert.doesNotMatch(JSON.stringify(snapshot), /xray|Grok Build/i)
})

test('没有独立健康信号的组件保持未知或已接线，不能被站点健康掩盖', () => {
  const snapshot = buildArchitectureSnapshot({ runtime: { sites: {} } })
  const byId = new Map(snapshot.components.map((component) => [component.id, component]))
  assert.equal(byId.get('memory-system').status, 'unknown')
  assert.equal(byId.get('policy-engine').status, 'configured')
  assert.equal(byId.get('isolation').status, 'experimental')
  assert.equal(byId.get('h-engine').label, 'H 引擎 Runner')
  assert.equal(byId.get('h-engine').technicalName, 'lib/grok-runner.mjs')
  assert.equal(snapshot.sites.dev198.status, 'unknown')
  assert.equal(snapshot.sites.mini.status, 'unknown')
})

test('架构注册表的真实代码路径存在，且页面描述使用 H 引擎产品名', (t) => {
  const planeRoot = path.resolve(import.meta.dirname, '..')
  const repoRoot = path.resolve(planeRoot, '..')
  // 生产只部署 control-plane/ 子树（如 /srv/h-control/app），repoRoot 不是完整仓库；
  // 仓根特征（bridge.mjs 或 .git）任一在场就必须全量校验，防止误删文件时静默降级。
  const fullRepo = fs.existsSync(path.join(repoRoot, 'bridge.mjs')) || fs.existsSync(path.join(repoRoot, '.git'))
  const skipped = []
  const assertCodeFile = (ownerId, file) => {
    if (file.startsWith('control-plane/')) {
      // control-plane 文件相对子树自身定位，完整仓库与子树部署两种布局都成立
      assert.equal(fs.existsSync(path.join(planeRoot, file.slice('control-plane/'.length))), true, `${ownerId} 引用了不存在的文件 ${file}`)
      return
    }
    if (!fullRepo) {
      skipped.push(`${ownerId}:${file}`)
      return
    }
    assert.equal(fs.existsSync(path.join(repoRoot, file)), true, `${ownerId} 引用了不存在的文件 ${file}`)
  }
  const registry = architectureRegistry()
  for (const component of registry.components) {
    assert.ok(component.humanDescription, `${component.id} 缺人话说明`)
    assert.ok(component.technicalName, `${component.id} 缺技术名称`)
    for (const file of component.codeFiles) assertCodeFile(component.id, file)
  }
  for (const stage of registry.tenantManagement.stages) {
    assert.ok(stage.description, `${stage.id} 缺多租户人话说明`)
    for (const file of stage.codeFiles) assertCodeFile(stage.id, file)
  }
  if (skipped.length > 0) {
    t.diagnostic(`control-plane 子树部署布局：跳过 ${skipped.length} 个仓根侧文件存在性校验（repoRoot 无 bridge.mjs/.git）`)
  }
  const serialized = JSON.stringify(registry)
  assert.match(serialized, /H 引擎 Runner/)
  assert.match(serialized, /lib\/grok-runner\.mjs/)
  assert.doesNotMatch(serialized, /xray|Grok Build/i)
})

test('revision 只随架构真值变化，不随生成时间和推送原因抖动', () => {
  const common = { users: [{ appId: 'a', active: true, executionSite: 'dev198' }] }
  const first = buildArchitectureSnapshot({ ...common, generatedAt: '2026-08-02T08:00:00Z', reason: 'poll' })
  const second = buildArchitectureSnapshot({ ...common, generatedAt: '2026-08-02T08:00:10Z', reason: 'runtime-report' })
  const changed = buildArchitectureSnapshot({ users: [], generatedAt: '2026-08-02T08:00:10Z' })
  assert.equal(first.revision, second.revision)
  assert.notEqual(first.revision, changed.revision)
})

test('漂移检查时间不改变 revision，漂移内容变化会改变 revision', () => {
  const first = buildArchitectureSnapshot({
    generatedAt: '2026-08-04T08:00:00Z',
    drift: { checkedAt: '2026-08-04T08:00:00Z', items: [] },
  })
  const second = buildArchitectureSnapshot({
    generatedAt: '2026-08-04T08:00:10Z',
    drift: { checkedAt: '2026-08-04T08:00:10Z', items: [] },
  })
  const changed = buildArchitectureSnapshot({
    generatedAt: '2026-08-04T08:00:10Z',
    drift: { checkedAt: '2026-08-04T08:00:10Z', items: [{ id: 'route:missing', severity: 'critical', category: 'route', title: '路由缺失' }] },
  })
  assert.equal(first.revision, second.revision)
  assert.notEqual(first.revision, changed.revision)
  assert.equal(changed.drift.status, 'critical')
})
