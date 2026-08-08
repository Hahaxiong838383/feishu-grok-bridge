import assert from 'node:assert/strict'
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
    ['/ontology/status/agent-core', { ok: true, status: 'ready', productionReady: true, contractVersion: '2026-08-08.4', database: { ready: true, dsn: 'secret' }, runtime: { ready: true, productionReady: true, mode: 'remote', engineProvider: 'cpa-openai-compatible', model: 'grok-4.5', credentialMode: 'cpa-api-key', apiKey: 'must-not-leak' }, admission: { active: 1, queued: 2, maxConcurrency: 4, maxQueue: 32 } }],
    ['/ontology/status/h-lite', { ok: true, status: 'active_ready', subscriptionEnabled: true, feishu: { connected: true, lastError: 'private detail' } }],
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
  assert.equal(status.components.knowledge.aclBlocked, 1)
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
})
