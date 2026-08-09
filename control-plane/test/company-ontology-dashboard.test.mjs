import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'

import {
  collectCompanyOntologyStatus,
  companyOntologyDashboardPage,
} from '../lib/company-ontology-dashboard.mjs'

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

test('company ontology status aggregates and sanitizes production health', async () => {
  const payloads = new Map([
    ['/healthz', { status: 'ok', internalPath: '/share/private' }],
    ['/ontology/status/agent-core', { ok: true, status: 'ready', productionReady: true, contractVersion: '2026-08-09.1', database: { ready: true, dsn: 'secret' }, runtime: { ready: true, productionReady: true, mode: 'remote', engineProvider: 'cpa-openai-compatible', model: 'grok-4.5', credentialMode: 'cpa-api-key', apiKey: 'must-not-leak' }, admission: { active: 1, queued: 2, maxConcurrency: 4, maxQueue: 32 } }],
    ['/ontology/status/h-lite', { ok: true, status: 'active_ready', subscriptionEnabled: true, feishu: { connected: true, lastError: 'private detail' } }],
    ['/ontology/status/registry', { ok: true, status: 'in_sync', version: '2026-08-08.1', local: { schemaVersion: '3.1.0', contentHash: '117074b5e6b0ace0d8dfdde853e313b6f7f8b09fab63789702e92515ddf3f244', counts: { object_type: 46, link_type: 24, function_type: 5, action_type: 2, policy_type: 5, constraint_type: 8 }, definition: { secret: true } }, active: { schemaVersion: '3.1.0', contentHash: '117074b5e6b0ace0d8dfdde853e313b6f7f8b09fab63789702e92515ddf3f244', sourceCommit: '72055c38c', approvedBy: 'must-not-leak', migrationPlan: { secret: true } }, database: { ready: true, password: 'secret' } }],
    ['/ontology/status/work-protocol', { ok: true, status: 'active', protocolVersion: '1.0.0', ontologySchemaVersion: '3.1.0', counts: { completed: 2 }, secretPrompt: 'must-not-leak', recentCases: [{ caseId: '11111111-2222-4333-8444-555555555555', workMode: 'answer_query', status: 'completed', processingMode: 'active', evidenceCount: 2, confidenceLevel: 'medium', deterministicConclusionAllowed: true, responseValidationStatus: 'valid', startedAt: '2026-08-09T01:00:00Z', completedAt: '2026-08-09T01:00:01Z', requestSummary: 'must-not-leak', stages: [{ sequenceNo: 0, stageType: 'intake', status: 'completed', hiddenReasoning: 'must-not-leak' }, { sequenceNo: 7, stageType: 'decision', status: 'contract_only' }] }], activeStages: ['intake', 'scope', 'authority', 'context', 'evidence', 'synthesis', 'response'], contractOnlyStages: ['decision', 'plan', 'execution', 'verification', 'learning'] }],
    ['/ontology/status/knowledge', { ok: true, status: 'live', version: '2026-08-08.2', lastRun: { at: '2026-08-08T10:00:00Z', stats: { indexed: 0, skipped: 1, failed: 0, skipReasons: { acl_unknown: 1 }, sourceUrls: ['secret'] } } }],
    ['/ontology/status/action', { ok: true, status: 'ready', version: '2026-08-07.1', database: { ready: true, password: 'secret' } }],
  ])
  const status = await collectCompanyOntologyStatus({
    fetchImpl: async (url) => response(payloads.get(new URL(url).pathname)),
    now: () => new Date('2026-08-08T10:30:00Z'),
  })

  assert.equal(status.ok, true)
  assert.equal(status.overall.state, 'ready')
  assert.equal(status.components.hEngine.provider, 'H Engine')
  assert.equal(status.components.hEngine.model, 'grok-4.5')
  assert.equal(status.components.registry.state, 'ready')
  assert.equal(status.components.registry.elements, 90)
  assert.equal(status.components.registry.contentHash, '117074b5e6b0')
  assert.equal(status.components.knowledge.aclBlocked, 1)
  assert.equal(status.components.workProtocol.state, 'ready')
  assert.equal(status.components.workProtocol.recentCases[0].evidenceCount, 2)
  assert.equal(status.components.workProtocol.recentCases[0].stages[1].status, 'contract_only')
  assert.equal(status.milestones.find((item) => item.id === 'p0-epi').done, true)
  assert.equal(status.milestones.find((item) => item.id === 'ontology-registry').done, true)
  assert.equal(status.milestones.find((item) => item.id === 'knowledge-acl').done, false)
  const serialized = JSON.stringify(status)
  assert.doesNotMatch(serialized, /must-not-leak|private detail|sourceUrls|password|\/share\/private/)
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
  assert.match(html, /Goal 5/)
})

test('control plane serves favicon without a browser console 404', async () => {
  const server = await fs.readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /p === '\/favicon\.ico'/)
  assert.match(server, /writeHead\(204/)
})
