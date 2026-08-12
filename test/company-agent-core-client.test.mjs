import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'

import {
  buildCompanyAgentCoreSignature,
  createCompanyAgentCoreAdapter,
  createCompanyAgentCoreClient,
} from '../lib/company-agent-core-client.mjs'

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return `http://127.0.0.1:${address.port}`
}

test('Company Agent Core client 发送签名 scope 和幂等键', async (t) => {
  const secret = 's'.repeat(48)
  const tenantId = '11111111-1111-4111-8111-111111111111'
  let received = null
  const server = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString('utf8')
    received = { body, headers: request.headers }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: 'completed', requestId: request.headers['x-company-request-id'], reply: '完成' }))
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const baseUrl = await listen(server)
  const client = createCompanyAgentCoreClient({ baseUrl, secret, now: () => 1_800_000_000_000 })
  const result = await client.turn({
    tenantId,
    personId: 'person-001',
    requestId: 'request-001',
    idempotencyKey: 'idem-001',
    conversationId: 'conversation-001',
    message: '查询本周任务',
  })
  assert.equal(result.reply, '完成')
  const expected = buildCompanyAgentCoreSignature({
    body: received.body,
    timestamp: received.headers['x-company-timestamp'],
    requestId: 'request-001',
    tenantId,
    personId: 'person-001',
    idempotencyKey: 'idem-001',
    secret,
  })
  assert.equal(received.headers['x-company-signature'], expected)
  assert.equal(JSON.parse(received.body).channel, 'h-lite-shadow')
})

test('Company Agent Core client 使用服务身份同步最小人员目录', async (t) => {
  let received = null
  const server = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    received = { url: request.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8')), headers: request.headers }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: 'completed', syncedPeople: 1, createdPeople: 1, updatedPeople: 0 }))
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const client = createCompanyAgentCoreClient({
    baseUrl: await listen(server),
    secret: 's'.repeat(48),
    now: () => 1_800_000_000_000,
  })
  const result = await client.syncDirectory({
    tenantId: '11111111-1111-4111-8111-111111111111',
    personId: 'company-directory-sync',
    requestId: 'directory-sync-001',
    idempotencyKey: 'directory-sync-001',
    people: [{ personId: 'feishu:ou_test', displayName: '测试员工', departmentKey: 'od_test', attributes: { departmentIds: ['od_test'] } }],
  })
  assert.equal(result.syncedPeople, 1)
  assert.equal(received.url, '/v1/identity/sync')
  assert.equal(received.headers['x-company-person-id'], 'company-directory-sync')
  assert.equal(received.body.people[0].displayName, '测试员工')
})

test('Company Agent Core client 检索保留用途和会话授权上下文', async (t) => {
  let received = null
  const server = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    received = { url: request.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: 'completed', evidence: [] }))
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const client = createCompanyAgentCoreClient({
    baseUrl: await listen(server),
    secret: 's'.repeat(48),
    now: () => 1_800_000_000_000,
  })
  const context = {
    conversation: { type: 'chat', chatId: 'oc_current' },
    membership: { status: 'active', observedAt: '2026-08-11T08:00:00.000Z' },
    mentions: ['feishu:ou_other'],
  }
  await client.retrieve({
    tenantId: '11111111-1111-4111-8111-111111111111',
    personId: 'feishu:ou_sender',
    requestId: 'retrieve-authority-001',
    idempotencyKey: 'retrieve-authority-001',
    query: '产品资料',
    limit: 5,
    purpose: 'decision_support',
    context,
  })
  assert.equal(received.url, '/v1/retrieve')
  assert.deepEqual(received.body, { query: '产品资料', limit: 5, purpose: 'decision_support', context })
})

test('Company Agent Core client 保留 Decision/P2/Action/Learning 绑定字段', async (t) => {
  const received = []
  const server = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    received.push({ url: request.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: 'completed' }))
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const client = createCompanyAgentCoreClient({ baseUrl: await listen(server), secret: 's'.repeat(48), now: () => 1_800_000_000_000 })
  const scope = {
    tenantId: '11111111-1111-4111-8111-111111111111',
    personId: 'goal5-dri',
    requestId: 'goal5-request',
    idempotencyKey: 'goal5-idempotency',
  }
  await client.compileP2({ ...scope, p2ExternalKey: 'goal5-p2', decisionExternalKey: 'goal5-decision:approved', assigneePersonIds: ['goal5-dri'] })
  await client.proposeAction({ ...scope, targetSystem: 'feishu-demo', actionType: 'feishu_task_status_demo', decisionExternalKey: 'goal5-decision:approved', taskExternalKey: 'goal5-task', payload: { taskExternalKey: 'goal5-task', desiredStatus: 'done' } })
  await client.recordLearning({ ...scope, decisionExternalKey: 'goal5-decision:approved', verificationId: 'verification-1', finding: 'keep levels separate', changeScope: 'process' })
  assert.deepEqual(received[0], { url: '/v1/p2/compile', body: { p2ExternalKey: 'goal5-p2', decisionExternalKey: 'goal5-decision:approved', assigneePersonIds: ['goal5-dri'] } })
  assert.equal(received[1].body.decisionExternalKey, 'goal5-decision:approved')
  assert.equal(received[1].body.taskExternalKey, 'goal5-task')
  assert.equal(received[2].body.verificationId, 'verification-1')
})

test('Company Agent Core adapter 不暴露写回能力并保留运行元数据', async () => {
  const calls = []
  const adapter = createCompanyAgentCoreAdapter({
    tenantId: '11111111-1111-4111-8111-111111111111',
    personId: (options) => options.personId,
    client: {
      turn: async (input) => {
        calls.push(input)
        return { requestId: 'request-002', status: 'completed', reply: '结论', runtime: { provider: 'grok-build-cli' } }
      },
    },
  })
  const result = await adapter.runText('给我建议', {
    runnerTaskId: crypto.randomUUID(),
    sessionKey: 'session-001',
    personId: 'person-002',
    taskMode: { mode: 'full' },
    conversation: { type: 'chat', chatId: 'oc_current' },
    membership: { status: 'active', observedAt: '2026-08-11T08:00:00.000Z' },
    mentions: ['feishu:ou_other'],
    purpose: 'decision_support',
  })
  assert.equal(result.text, '结论')
  assert.equal(result.meta.agentCoreStatus, 'completed')
  assert.equal(calls[0].context.taskMode, 'full')
  assert.equal(calls[0].context.executionSite, 'qnap')
  assert.deepEqual(calls[0].context.conversation, { type: 'chat', chatId: 'oc_current' })
  assert.equal(calls[0].context.membership.status, 'active')
  assert.deepEqual(calls[0].context.mentions, ['feishu:ou_other'])
  assert.equal(calls[0].context.purpose, 'decision_support')
  assert.equal(calls[0].context.allowActions, undefined)
})
