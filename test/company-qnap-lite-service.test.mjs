import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'

import { createCompanyQnapLiteService } from '../company-qnap-lite.mjs'

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server.address().port
}

function request(port, { path: pathname, method = 'GET', body = '', headers = {} }) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolve({
        status: response.statusCode,
        payload: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }))
    })
    request.on('error', reject)
    if (body) request.write(body)
    request.end()
  })
}

test('QNAP H-Lite shadow 不连接飞书并使用 SQLite 记录 Agent Core 闭环', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'company-qnap-lite-'))
  const agentCore = http.createServer(async (request, response) => {
    if (request.url === '/readyz') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, status: 'demo_ready', productionReady: false }))
      return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({
      ok: true,
      status: 'completed',
      requestId: request.headers['x-company-request-id'],
      reply: '演示完成',
      runtime: { provider: 'h-engine', mode: 'demo', simulation: true },
    }))
  })
  const agentPort = await listen(agentCore)
  t.after(() => new Promise((resolve) => agentCore.close(resolve)))
  const env = {
    H_AGENT_CORE_URL: `http://127.0.0.1:${agentPort}`,
    H_AGENT_CORE_SECRET: 'a'.repeat(48),
    H_LITE_SHADOW_TOKEN: 'b'.repeat(48),
    H_SQLITE_STATE_FILE: path.join(root, 'state.sqlite'),
    FUTURUS_TENANT_ID: '11111111-1111-4111-8111-111111111111',
  }
  const service = await createCompanyQnapLiteService({ env, now: () => 1_800_000_000_000 })
  const port = await listen(service.server)
  t.after(() => new Promise((resolve) => service.server.close(() => { service.close(); resolve() })))

  const health = await request(port, { path: '/healthz' })
  assert.equal(health.payload.mode, 'shadow')
  assert.equal(health.payload.subscriptionEnabled, false)
  const ready = await request(port, { path: '/readyz' })
  assert.equal(ready.status, 200)
  assert.equal(ready.payload.status, 'shadow_ready')
  const body = JSON.stringify({ personId: 'demo-person-01', requestId: 'demo-request-01', message: '查询本周任务' })
  const result = await request(port, {
    path: '/v1/shadow/turns',
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', 'x-h-lite-shadow-token': 'b'.repeat(48) },
  })
  assert.equal(result.status, 200)
  assert.equal(result.payload.reply, '演示完成')
  assert.deepEqual(service.snapshot('demo-person-01').map((event) => event.type), [
    'shadow_turn_received',
    'shadow_turn_completed',
  ])
})

test('QNAP H-Lite active 接收飞书消息、隔离会话并去重', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'company-qnap-lite-active-'))
  let turnCalls = 0
  const agentCore = http.createServer(async (request, response) => {
    if (request.url === '/readyz') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, status: 'demo_ready', productionReady: false }))
      return
    }
    turnCalls += 1
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({
      ok: true,
      status: 'completed',
      reply: '已收到',
      runtime: { provider: 'h-engine', mode: 'demo', simulation: true, productionReady: false },
    }))
  })
  const agentPort = await listen(agentCore)
  t.after(() => new Promise((resolve) => agentCore.close(resolve)))
  let onMessage
  const service = await createCompanyQnapLiteService({
    env: {
      H_COMPANY_RUNTIME_MODE: 'active',
      H_AGENT_CORE_URL: `http://127.0.0.1:${agentPort}`,
      H_AGENT_CORE_SECRET: 'a'.repeat(48),
      H_LITE_SHADOW_TOKEN: 'b'.repeat(48),
      H_SQLITE_STATE_FILE: path.join(root, 'state.sqlite'),
      FUTURUS_TENANT_ID: '11111111-1111-4111-8111-111111111111',
      FEISHU_APP_ID: 'cli_company',
      FEISHU_APP_SECRET: 'c'.repeat(32),
    },
    now: () => 1_800_000_000_000,
    feishuTransportFactory: async (options) => {
      onMessage = options.onMessage
      return {
        async start() {},
        close() {},
        snapshot() { return { connected: true } },
      }
    },
  })
  const port = await listen(service.server)
  await service.start()
  t.after(() => new Promise((resolve) => service.server.close(() => { service.close(); resolve() })))

  const inbound = {
    messageId: 'om_company_001',
    chatId: 'oc_company_001',
    chatType: 'group',
    senderOpenId: 'ou_employee_001',
    personId: 'feishu:ou_employee_001',
    conversationId: 'feishu:group:oc_company_001:ou_employee_001',
    messageType: 'text',
    text: '查询本周任务',
    supported: true,
  }
  const first = await onMessage(inbound)
  const duplicate = await onMessage(inbound)
  assert.equal(first.reply, '【演示模式】\n已收到')
  assert.equal(duplicate.duplicate, true)
  assert.equal(turnCalls, 1)

  const health = await request(port, { path: '/healthz' })
  assert.equal(health.payload.mode, 'active')
  assert.equal(health.payload.subscriptionEnabled, true)
  assert.equal(health.payload.feishu.connected, true)
  const ready = await request(port, { path: '/readyz' })
  assert.equal(ready.status, 200)
  assert.equal(ready.payload.status, 'active_ready')
})

test('QNAP H-Lite 可编排十人 P2 演示闭环并记录汇总事件', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'company-qnap-lite-cycle-'))
  let tasks = []
  const deliveries = []
  const agentCore = http.createServer(async (request, response) => {
    if (request.url === '/readyz') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, status: 'demo_ready', productionReady: false }))
      return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    let payload
    if (request.url === '/v1/p2/compile') {
      if (tasks.length === 0) {
        tasks = Array.from({ length: input.assigneeCount }, (_, index) => ({
          external_key: `demo-p2-2026-001:task:demo-person-${String(index + 1).padStart(2, '0')}`,
          assignee_person_id: `demo-person-${String(index + 1).padStart(2, '0')}`,
          dri_person_id: 'demo-dri-01',
          status: 'draft',
          version: 1,
        }))
      }
      payload = { ok: true, status: 'draft', tasks }
    } else if (request.url === '/v1/tasks/transition') {
      const task = tasks.find((item) => item.external_key === input.taskExternalKey)
      const next = { approve: 'approved', assign: 'assigned', start: 'in_progress', submit: 'submitted', accept: 'accepted' }[input.action]
      task.status = next
      task.version += 1
      if (input.action === 'assign') deliveries.push({ id: `delivery-${deliveries.length + 1}` })
      payload = { ok: true, status: task.status, task }
    } else if (request.url === '/v1/delivery/demo-ack') {
      payload = { ok: true, status: 'acked', deliveries: deliveries.map((item) => ({ ...item, provider_message_id: `demo:${item.id}` })) }
    } else if (request.url === '/v1/p2/tasks') {
      payload = { ok: true, status: 'completed', tasks }
    } else {
      payload = { ok: false, status: 'not_found' }
    }
    response.writeHead(payload.ok ? 200 : 404, { 'content-type': 'application/json' })
    response.end(JSON.stringify(payload))
  })
  const agentPort = await listen(agentCore)
  t.after(() => new Promise((resolve) => agentCore.close(resolve)))
  const env = {
    H_AGENT_CORE_URL: `http://127.0.0.1:${agentPort}`,
    H_AGENT_CORE_SECRET: 'a'.repeat(48),
    H_LITE_SHADOW_TOKEN: 'b'.repeat(48),
    H_SQLITE_STATE_FILE: path.join(root, 'state.sqlite'),
    FUTURUS_TENANT_ID: '11111111-1111-4111-8111-111111111111',
  }
  const service = await createCompanyQnapLiteService({ env, now: () => 1_800_000_000_000 })
  const port = await listen(service.server)
  t.after(() => new Promise((resolve) => service.server.close(() => { service.close(); resolve() })))
  const body = JSON.stringify({ cycleId: 'cycle-10-person', assigneeCount: 10 })
  const result = await request(port, {
    path: '/v1/shadow/p0-cycle',
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', 'x-h-lite-shadow-token': 'b'.repeat(48) },
  })
  assert.equal(result.status, 200)
  assert.equal(result.payload.simulation, true)
  assert.equal(result.payload.tasks.length, 10)
  assert.equal(result.payload.tasks.every((task) => task.status === 'accepted'), true)
  assert.equal(result.payload.delivery.deliveries.length, 10)
  assert.deepEqual(service.snapshot('p0-demo-cycle').map((event) => event.type), ['p0_demo_cycle_completed'])
})

test('QNAP H-Lite 通过 Action Gateway 完成提案、审批、执行、读回和回滚', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'company-qnap-lite-action-'))
  const actionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const agentCore = http.createServer(async (request, response) => {
    if (request.url === '/readyz') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, status: 'demo_ready', productionReady: false }))
      return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: 'proposed', simulation: true, action: { id: actionId, status: 'proposed' } }))
  })
  let actionStatus = 'proposed'
  const gatewayCalls = []
  const actionGateway = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    assert.equal(input.intentId, actionId)
    const next = {
      '/v1/actions/dry-run': 'dry_run_ready',
      '/v1/actions/approve': 'approved',
      '/v1/actions/execute': 'verified',
      '/v1/actions/rollback': 'rolled_back',
    }[request.url]
    gatewayCalls.push(request.url)
    actionStatus = next
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: actionStatus, simulation: true, action: { id: actionId, status: actionStatus } }))
  })
  const agentPort = await listen(agentCore)
  const gatewayPort = await listen(actionGateway)
  t.after(() => new Promise((resolve) => agentCore.close(resolve)))
  t.after(() => new Promise((resolve) => actionGateway.close(resolve)))
  const env = {
    H_AGENT_CORE_URL: `http://127.0.0.1:${agentPort}`,
    H_AGENT_CORE_SECRET: 'a'.repeat(48),
    H_ACTION_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
    H_ACTION_GATEWAY_TOKEN: 'c'.repeat(48),
    H_LITE_SHADOW_TOKEN: 'b'.repeat(48),
    H_SQLITE_STATE_FILE: path.join(root, 'state.sqlite'),
    FUTURUS_TENANT_ID: '11111111-1111-4111-8111-111111111111',
  }
  const service = await createCompanyQnapLiteService({ env, now: () => 1_800_000_000_000 })
  const port = await listen(service.server)
  t.after(() => new Promise((resolve) => service.server.close(() => { service.close(); resolve() })))
  const result = await request(port, {
    path: '/v1/shadow/action-cycle',
    method: 'POST',
    body: JSON.stringify({ cycleId: 'action-cycle-01', desiredStatus: 'done' }),
    headers: { 'content-type': 'application/json', 'x-h-lite-shadow-token': 'b'.repeat(48) },
  })
  assert.equal(result.status, 200)
  assert.equal(result.payload.status, 'rolled_back')
  assert.deepEqual(gatewayCalls, [
    '/v1/actions/dry-run',
    '/v1/actions/approve',
    '/v1/actions/execute',
    '/v1/actions/rollback',
  ])
  assert.deepEqual(service.snapshot('p0-action-cycle').map((event) => event.type), ['p0_action_cycle_completed'])
})
