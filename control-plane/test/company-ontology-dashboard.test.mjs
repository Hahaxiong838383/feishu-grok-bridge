import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'

import {
  collectCompanyOntologyStatus,
  companyOntologyDashboardPage,
} from '../lib/company-ontology-dashboard.mjs'
import {
  COMPANY_WHITEBOX_EDGES,
  COMPANY_WHITEBOX_NODES,
  companyOntologyWhiteboxRegistry,
} from '../lib/company-ontology-whitebox.mjs'

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

test('company ontology status aggregates and sanitizes production health', async () => {
  const payloads = new Map([
    ['/healthz', { status: 'ok', internalPath: '/share/private' }],
    ['/ontology/status/agent-core', { ok: true, status: 'ready', productionReady: true, contractVersion: '2026-08-09.2', database: { ready: true, dsn: 'secret' }, runtime: { ready: true, productionReady: true, mode: 'remote', engineProvider: 'cpa-openai-compatible', model: 'grok-4.5', credentialMode: 'cpa-api-key', apiKey: 'must-not-leak' }, admission: { active: 1, queued: 2, maxConcurrency: 4, maxQueue: 32 } }],
    ['/ontology/status/h-lite', { ok: true, status: 'active_ready', subscriptionEnabled: true, feishu: { connected: true, lastError: 'private detail' } }],
    ['/ontology/status/registry', { ok: true, status: 'in_sync', version: '2026-08-08.1', local: { schemaVersion: '3.2.0', contentHash: '117074b5e6b0ace0d8dfdde853e313b6f7f8b09fab63789702e92515ddf3f244', counts: { object_type: 48, link_type: 35, function_type: 6, action_type: 3, policy_type: 8, constraint_type: 11 }, definition: { secret: true } }, active: { schemaVersion: '3.2.0', contentHash: '117074b5e6b0ace0d8dfdde853e313b6f7f8b09fab63789702e92515ddf3f244', sourceCommit: '72055c38c', approvedBy: 'must-not-leak', migrationPlan: { secret: true } }, database: { ready: true, password: 'secret' } }],
    ['/ontology/status/work-protocol', { ok: true, status: 'active', protocolVersion: '1.1.0', ontologySchemaVersion: '3.2.0', counts: { completed: 2 }, secretPrompt: 'must-not-leak', recentCases: [{ caseId: '11111111-2222-4333-8444-555555555555', workMode: 'decision_execution', status: 'completed', processingMode: 'active', evidenceCount: 2, confidenceLevel: 'medium', deterministicConclusionAllowed: true, responseValidationStatus: 'valid', startedAt: '2026-08-09T01:00:00Z', completedAt: '2026-08-09T01:00:01Z', requestSummary: 'must-not-leak', stages: [{ sequenceNo: 0, stageType: 'intake', status: 'completed', hiddenReasoning: 'must-not-leak' }, { sequenceNo: 7, stageType: 'decision', status: 'completed' }] }], activeStages: ['intake', 'scope', 'authority', 'context', 'evidence', 'synthesis', 'response', 'decision', 'plan', 'execution', 'verification', 'learning'], contractOnlyStages: [] }],
    ['/ontology/status/practice-protocol', { ok: true, status: 'active', protocolVersion: '1.1.0', ontologySchemaVersion: '3.2.0', counts: { goal_verified: 1 }, operationalCounts: { actionIntents: 0, deliveryOutbox: 0 }, internalNotes: 'must-not-leak', recentLineages: [{ decisionCaseId: 'aaaaaaaa-2222-4333-8444-555555555555', decisionCaseExternalKey: 'goal5-decision', questionSummary: 'Goal 5 是否完成', decisionStatus: 'approved', selectedAlternativeExternalKey: 'goal5-decision:alternative:1', p2ExternalKey: 'goal5-p2', p2Title: '完成 Goal 5', taskCount: 1, acceptedTaskCount: 1, actionCount: 1, verificationCount: 1, learningCount: 1, executionSuccess: true, operationalSuccess: true, goalSuccess: true, practiceStatus: 'goal_verified', updatedAt: '2026-08-09T02:00:00Z', rawEvidence: 'must-not-leak' }] }],
    ['/ontology/status/knowledge', { ok: true, status: 'live', version: '2026-08-08.3', lastRun: { at: '2026-08-08T10:00:00Z', stats: { indexed: 0, skipped: 1, failed: 0, skipReasons: { acl_unknown: 1 }, sourceUrls: ['secret'] } } }],
    ['/ontology/status/domain', { ok: true, status: 'read_only', version: '2026-08-09.3', sources: [{ key: 'aishike-erp-m3', enabled: true, purpose: 'operations-read-model' }, { key: 'kidshub-market', enabled: true, purpose: 'market-intelligence' }], database: { sources: [{ sourceSystem: 'aishike-erp-m3', cursorPresent: true, lastSuccessAt: '2026-08-09T03:00:00Z', cursorValue: 'must-not-leak' }], counts: [{ sourceSystem: 'aishike-erp-m3', status: 'active', count: 95 }, { source_system: 'kidshub-market', status: 'active', count: 369 }], objectTypeCounts: [{ objectType: 'domain.operations.Order', count: 38 }, { object_type: 'domain.device.Device', count: 57 }] }, sourceCursor: 'must-not-leak' }],
    ['/ontology/status/action', { ok: true, status: 'ready', version: '2026-08-09.2', database: { ready: true, password: 'secret' } }],
  ])
  const status = await collectCompanyOntologyStatus({
    fetchImpl: async (url) => response(payloads.get(new URL(url).pathname)),
    now: () => new Date('2026-08-08T10:30:00Z'),
    releaseProvenance: {
      sourceCommit: 'a'.repeat(40),
      releaseId: '20260810-170000-task6-r',
      fileSetHash: 'b'.repeat(64),
      state: 'in_sync',
      trackedFiles: 6,
      mismatchCount: 0,
      checkedAt: '2026-08-10T09:00:00Z',
    },
  })

  assert.equal(status.ok, true)
  assert.equal(status.overall.state, 'ready')
  assert.equal(status.components.hEngine.provider, 'H Engine')
  assert.equal(status.components.hEngine.model, 'grok-4.5')
  assert.equal(status.components.controlPlaneRelease.state, 'in_sync')
  assert.equal(status.components.controlPlaneRelease.sourceCommit, 'a'.repeat(40))
  assert.equal(status.overall.totalCount, 12)
  assert.equal(status.components.registry.state, 'ready')
  assert.equal(status.components.registry.elements, 111)
  assert.equal(status.components.registry.contentHash, '117074b5e6b0')
  assert.equal(status.components.knowledge.aclBlocked, 1)
  assert.equal(status.components.workProtocol.state, 'ready')
  assert.equal(status.components.workProtocol.recentCases[0].evidenceCount, 2)
  assert.equal(status.components.workProtocol.recentCases[0].stages[1].status, 'completed')
  assert.equal(status.components.practiceProtocol.state, 'ready')
  assert.equal(status.components.practiceProtocol.goalVerified, 1)
  assert.equal(status.components.practiceProtocol.actionIntents, 0)
  assert.equal(status.components.practiceProtocol.deliveryOutbox, 0)
  assert.equal(status.components.practiceProtocol.recentLineages[0].goalSuccess, true)
  assert.equal(status.components.domain.state, 'ready')
  assert.equal(status.components.domain.version, '2026-08-09.3')
  assert.equal(status.components.domain.erpRecords, 95)
  assert.equal(status.components.domain.operationsRecords, 38)
  assert.equal(status.components.domain.deviceRecords, 57)
  assert.equal(status.components.domain.marketRecords, 369)
  assert.equal(status.components.action.actionIntents, 0)
  assert.equal(status.components.action.deliveryOutbox, 0)
  assert.equal(status.components.capabilityGovernance.state, 'planned')
  assert.equal(status.components.capabilityGovernance.contractVersion, '1.0.0')
  assert.equal(status.components.capabilityGovernance.corePersonalShadowDenied, true)
  assert.equal(status.components.capabilityGovernance.executionSnapshotRequired, true)
  assert.equal(status.architectureContract.state, 'ready')
  assert.equal(status.architectureContract.contractVersion, '1.0.0')
  assert.equal(status.architectureContract.viewModes.find((mode) => mode.id === 'topology-3d').availability, 'contract_only')
  assert.equal(status.milestones.find((item) => item.id === 'p0-epi').done, true)
  assert.equal(status.milestones.find((item) => item.id === 'p0-dec').done, true)
  assert.equal(status.milestones.find((item) => item.id === 'p2').done, true)
  assert.equal(status.milestones.find((item) => item.id === 'release-provenance').done, true)
  assert.equal(status.milestones.find((item) => item.id === 'ontology-registry').done, true)
  assert.equal(status.milestones.find((item) => item.id === 'knowledge-acl').done, true)
  assert.equal(status.milestones.find((item) => item.id === 'capability-governance').done, false)
  const serialized = JSON.stringify(status)
  assert.doesNotMatch(serialized, /must-not-leak|private detail|sourceUrls|password|\/share\/private|cursorValue|sourceCursor/i)
})

test('release provenance drift degrades the dashboard without reporting the company brain offline', async () => {
  const payloads = new Map([
    ['/healthz', { status: 'ok' }],
    ['/ontology/status/agent-core', { ok: true, status: 'ready', productionReady: true, database: { ready: true }, runtime: { ready: true, productionReady: true }, admission: {} }],
    ['/ontology/status/h-lite', { ok: true, status: 'active_ready', subscriptionEnabled: true, feishu: { connected: true } }],
    ['/ontology/status/registry', { ok: true, status: 'in_sync', local: { schemaVersion: '3.3.0', contentHash: 'a' }, active: { schemaVersion: '3.3.0', contentHash: 'a' } }],
    ['/ontology/status/work-protocol', { ok: true, status: 'active' }],
    ['/ontology/status/practice-protocol', { ok: true, status: 'active' }],
    ['/ontology/status/knowledge', { ok: true, status: 'live' }],
    ['/ontology/status/domain', { ok: true, status: 'read_only', sources: [{ key: 'erp', enabled: true }, { key: 'market', enabled: true }] }],
    ['/ontology/status/action', { ok: true, status: 'ready', database: { ready: true } }],
  ])
  const status = await collectCompanyOntologyStatus({
    fetchImpl: async (url) => response(payloads.get(new URL(url).pathname)),
    releaseProvenance: {
      sourceCommit: 'a'.repeat(40),
      releaseId: '20260810-170000-task6-r',
      fileSetHash: 'b'.repeat(64),
      state: 'drifted',
      trackedFiles: 6,
      mismatchCount: 1,
      checkedAt: '2026-08-10T09:00:00Z',
    },
  })

  assert.equal(status.ok, true)
  assert.equal(status.overall.state, 'degraded')
  assert.equal(status.components.controlPlaneRelease.state, 'drifted')
})

test('company ontology status fails closed on non-loopback base URL', async () => {
  await assert.rejects(
    collectCompanyOntologyStatus({ baseUrl: 'https://example.com' }),
    /loopback host/,
  )
})

test('company ontology dashboard contains authenticated API wiring and progress legend', () => {
  const html = companyOntologyDashboardPage()
  assert.match(html, /\/admin\/api\/company-ontology/)
  assert.match(html, /绿色已完成 · 灰色待完成/)
  assert.match(html, /员工私人 Bot/)
  assert.match(html, /不迁移、不切换/)
  assert.match(html, /Ontology Registry/)
  assert.match(html, /WorkCase 时间线/)
  assert.match(html, /Evidence Map/)
  assert.match(html, /Answer Basis/)
  assert.match(html, /Decision Lineage/)
  assert.match(html, /技术执行/)
  assert.match(html, /业务结果/)
  assert.match(html, /经营目标/)
  assert.match(html, /Company Brain Core/)
  assert.match(html, /H 控制面发布/)
  assert.match(html, /Source Commit/)
  assert.match(html, /Goal 6 验收真值/)
  assert.match(html, /Schema/)
  assert.match(html, /Registry/)
  assert.match(html, /Agent Core/)
  assert.match(html, /ERP Read Model/)
  assert.match(html, /Operations \/ Device/)
  assert.match(html, /Market Read Model/)
  assert.match(html, /ActionIntent/)
  assert.match(html, /Delivery Outbox/)
  assert.match(html, /写回关闭/)
  assert.match(html, /Domain Connector/)
  assert.match(html, /能力治理/)
  assert.match(html, /Capability Release \/ Binding \/ Override/)
  assert.match(html, /真 3D · 协议就绪/)
  assert.match(html, /2\.5D 纵深诊断/)
  assert.match(html, /class="page-view architecture-page on" data-page-view="architecture"/)
  assert.match(html, /class="page-view runtime-page" data-page-view="runtime"/)
  assert.match(html, /class="page-view approval-page" data-page-view="approvals"/)
  assert.match(html, /data-page-tab="architecture"/)
  assert.match(html, /data-page-tab="runtime"/)
  assert.match(html, /data-page-tab="approvals"/)
  assert.match(html, /系统审批中心/)
  assert.match(html, /当前为工程模拟模式/)
  assert.match(html, /模拟完成也不会转为生产批准/)
  assert.match(html, /\/admin\/api\/company-ontology\/approvals/)
  assert.match(html, /APPLY_ENGINEERING_RECOMMENDATIONS/)
  assert.match(html, /RESET_ENGINEERING_SIMULATION/)
  assert.match(html, /function setDashboardView\(view\)/)
  assert.match(html, /setDashboardView\(\['#runtime','#approvals'\]\.includes\(location\.hash\)\?location\.hash\.slice\(1\):'architecture'\)/)
  assert.match(html, /data-wb-focus-node="company-brain"/)
  assert.match(html, /data-wb-action="focus-lock"/)
  assert.match(html, /function wbUnlockFocus\(\)/)
  assert.match(html, /function wbEffectiveCenter\(\)/)
  assert.match(html, /wbFocusSelected\(true\)/)
  assert.match(html, /event\.ctrlKey\|\|event\.metaKey/)
  assert.match(html, /左键点击卡片 · 双指平移 · 右键拖动画布/)
  assert.match(html, /addEventListener\('contextmenu',function\(event\)\{event\.preventDefault\(\)\}\)/)
  assert.match(html, /if\(event\.button!==2\)return;event\.preventDefault\(\);wbUnlockFocus\(\);WB_PAN=/)
  assert.doesNotMatch(html, /event\.button!==0[^\n]+WB_PAN=/)
  assert.match(html, /wbUnlockFocus\(\);WB_TRANSFORM\.x-=event\.deltaX/)
  assert.match(html, /event\.key==='Escape'&&!viewport\.contains\(event\.target\)/)
  assert.match(html, /\.wb-overview-lines\{[^}]+pointer-events:none/)
  assert.match(html, /\.wb-edge-halo\{[^}]+stroke-width:10/)
  assert.match(html, /\.wb-plane\{[^}]+pointer-events:none/)
  assert.match(html, /\.wb-plane \.wb-node\{[^}]+pointer-events:auto/)
  assert.match(html, /\.wb-viewport\{[^}]+cursor:default/)
  assert.match(html, /\.wb-node\{[^}]+min-width:180px[^}]+cursor:pointer/)
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])
  assert.ok(scripts.length > 0)
  for (const script of scripts) assert.doesNotThrow(() => new Function(script))
})

test('company ontology whitebox registry is internally consistent', () => {
  const registry = companyOntologyWhiteboxRegistry()
  const nodeIds = COMPANY_WHITEBOX_NODES.map((item) => item.id)
  const uniqueNodeIds = new Set(nodeIds)

  assert.equal(uniqueNodeIds.size, nodeIds.length)
  assert.equal(registry.focusPolicy, 'effective-viewport-center')
  assert.equal(registry.inputPolicy, 'left-click-nodes-right-drag-canvas-trackpad-pan')
  assert.deepEqual(registry.depthPlanes.map((plane) => plane.depth), [0, 1, 2, 3, 4])
  assert.ok(uniqueNodeIds.has('company-brain'))
  assert.ok(uniqueNodeIds.has('h-engine'))
  assert.ok(uniqueNodeIds.has('capability-governance'))

  for (const [from, to] of COMPANY_WHITEBOX_EDGES) {
    assert.ok(uniqueNodeIds.has(from), `missing whitebox edge source: ${from}`)
    assert.ok(uniqueNodeIds.has(to), `missing whitebox edge target: ${to}`)
  }
})

test('control plane serves favicon without a browser console 404', async () => {
  const server = await fs.readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /p === '\/favicon\.ico'/)
  assert.match(server, /writeHead\(204/)
})
