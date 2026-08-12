import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'

import { createCompanyQnapLiteService } from '../company-qnap-lite.mjs'
import { normalizeCompanyFeishuMessage } from '../lib/company-feishu-transport.mjs'
import { runGoal7AuthorityCanary } from '../ops/goal7-authority-canary.mjs'

test('H-Lite 镜像允许非 root 运行用户读取应用源码', async () => {
  const dockerfile = await fs.readFile(new URL('../deploy/company-qnap-lite/Dockerfile', import.meta.url), 'utf8')
  assert.match(dockerfile, /node:22\.19\.0-bookworm-slim@sha256:[a-f0-9]{64}/)
  assert.match(dockerfile, /chmod -R a\+rX \/app/)
  assert.match(dockerfile, /USER 10002:10002/)
})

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

test('公司飞书消息标准化保留消息时间和多人艾特 Principal', () => {
  const inbound = normalizeCompanyFeishuMessage({
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_sender' } },
    message: {
      message_id: 'om_authority_001',
      chat_id: 'oc_authority_001',
      chat_type: 'group',
      message_type: 'text',
      create_time: '1786435200000',
      content: JSON.stringify({ text: '@_user_1 @_user_2 查询产品资料' }),
      mentions: [
        { id: { open_id: 'ou_bot' } },
        { id: { open_id: 'ou_other' } },
        { id: { open_id: 'ou_other' } },
      ],
    },
  })
  assert.equal(inbound.observedAt, '2026-08-11T08:00:00.000Z')
  assert.deepEqual(inbound.mentionOpenIds, ['ou_bot', 'ou_other'])
  assert.equal(inbound.text, '查询产品资料')
})

test('Goal 7 合成 Canary 编译七项权限证据且公开输出不含原始运行标识', async (t) => {
  const runKey = 'abcdef1234567890'
  const sourceCommit = 'a'.repeat(40)
  const externalKeys = {
    private: `goal7-${runKey}-private`,
    chat: `goal7-${runKey}-chat`,
    purpose: `goal7-${runKey}-purpose`,
  }
  const markers = Object.fromEntries(Object.entries(externalKeys).map(([key, value]) => [key, value.replaceAll('-', '_').toUpperCase()]))
  const agentCore = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    const membership = input.context?.membership || {}
    const observedAtMs = Date.parse(String(membership.observedAt || ''))
    const stale = Number.isFinite(observedAtMs) && Date.now() - observedAtMs > 60_000
    const decision = input.context?.conversation?.type === 'private'
      ? 'allow'
      : membership.status === 'inactive' ? 'deny' : stale ? 'unknown' : 'allow'
    let evidence = []
    if (input.query === markers.private && decision === 'allow') evidence = [{ externalKey: externalKeys.private }]
    if (input.query === markers.chat && decision === 'allow') evidence = [{ externalKey: externalKeys.chat }]
    if (input.query === markers.purpose && input.purpose === 'decision_support') evidence = [{ externalKey: externalKeys.purpose }]
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({
      ok: true,
      status: 'completed',
      authoritySnapshot: {
        decision,
        purpose: input.purpose,
        mentionsAffectAuthority: false,
      },
      evidence,
    }))
  })
  const agentPort = await listen(agentCore)
  t.after(() => new Promise((resolve) => agentCore.close(resolve)))
  const evidence = await runGoal7AuthorityCanary({
    H_AGENT_CORE_URL: `http://127.0.0.1:${agentPort}`,
    H_AGENT_CORE_SECRET: 'a'.repeat(48),
    H_LITE_SHADOW_TOKEN: 'b'.repeat(48),
    H_LITE_SOURCE_COMMIT: 'b'.repeat(40),
    FUTURUS_TENANT_ID: '11111111-1111-4111-8111-111111111111',
    GOAL7_SOURCE_COMMIT: sourceCommit,
    GOAL7_RUN_ID: 'private-goal7-run-id',
    GOAL7_RUN_KEY: runKey,
  })
  assert.equal(evidence.counts.passedCount, 7)
  assert.equal(evidence.hLiteSourceCommit, 'b'.repeat(40))
  assert.equal(evidence.counts.unauthorizedEvidenceCount, 0)
  assert.equal(evidence.publicOutputContainsSensitiveData, false)
  assert.doesNotMatch(JSON.stringify(evidence), /private-goal7-run-id|goal7-sender|goal7-mentioned/)
})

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
  const receivedTurns = []
  const agentCore = http.createServer(async (request, response) => {
    if (request.url === '/readyz') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, status: 'demo_ready', productionReady: false }))
      return
    }
    turnCalls += 1
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    receivedTurns.push({
      headers: request.headers,
      body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
    })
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
  const sentReplies = []
  const service = await createCompanyQnapLiteService({
    env: {
      H_COMPANY_RUNTIME_MODE: 'active',
      H_AGENT_CORE_URL: `http://127.0.0.1:${agentPort}`,
      H_AGENT_CORE_SECRET: 'a'.repeat(48),
      H_LITE_SHADOW_TOKEN: 'b'.repeat(48),
      H_LITE_SOURCE_COMMIT: 'c'.repeat(40),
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
        async sendText(chatId, text, requestId) { sentReplies.push({ chatId, text, requestId }) },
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
    observedAt: '2026-08-11T08:00:00.000Z',
    mentionOpenIds: ['ou_company_bot', 'ou_privileged_user'],
  }
  const sendText = async (chatId, text, requestId) => sentReplies.push({ chatId, text, requestId })
  const first = await onMessage(inbound, { sendText })
  const duplicate = await onMessage(inbound, { sendText })
  assert.equal(first.reply, '【演示模式】\n已收到')
  assert.equal(duplicate.duplicate, true)
  assert.equal(turnCalls, 1)
  assert.equal(sentReplies.length, 1)
  assert.equal(receivedTurns[0].headers['x-company-person-id'], 'feishu:ou_employee_001')
  assert.deepEqual(receivedTurns[0].body.context, {
    source: 'company-front-door',
    messageType: 'text',
    purpose: 'company_knowledge_query',
    mentions: ['feishu:ou_company_bot', 'feishu:ou_privileged_user'],
    conversation: { type: 'chat', chatId: 'oc_company_001' },
    membership: { status: 'active', observedAt: '2026-08-11T08:00:00.000Z' },
  })

  const privateResult = await onMessage({
    ...inbound,
    messageId: 'om_company_002',
    chatId: 'oc_private_001',
    chatType: 'p2p',
    conversationId: 'feishu:dm:ou_employee_001',
    observedAt: null,
    mentionOpenIds: [],
  }, { sendText })
  assert.equal(privateResult.reply, '【演示模式】\n已收到')
  assert.equal(turnCalls, 2)
  assert.deepEqual(receivedTurns[1].body.context, {
    source: 'company-front-door',
    messageType: 'text',
    purpose: 'company_knowledge_query',
    mentions: [],
    conversation: { type: 'private' },
  })

  const health = await request(port, { path: '/healthz' })
  assert.equal(health.payload.mode, 'active')
  assert.equal(health.payload.subscriptionEnabled, true)
  assert.equal(health.payload.feishu.connected, true)
  assert.equal(health.payload.sourceCommit, 'c'.repeat(40))
  const ready = await request(port, { path: '/readyz' })
  assert.equal(ready.status, 200)
  assert.equal(ready.payload.status, 'active_ready')
})

test('QNAP H-Lite 在 reply_ready 后发送失败，重启后只重投回复不重复调用 Agent Core', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'company-qnap-lite-reply-recovery-'))
  let turnCalls = 0
  const agentCore = http.createServer(async (request, response) => {
    if (request.url === '/readyz') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, status: 'ready', productionReady: true }))
      return
    }
    for await (const _chunk of request) void _chunk
    turnCalls += 1
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: 'completed', reply: '可恢复回复', runtime: { productionReady: true } }))
  })
  const agentPort = await listen(agentCore)
  t.after(() => new Promise((resolve) => agentCore.close(resolve)))
  const env = {
    H_COMPANY_RUNTIME_MODE: 'active',
    H_AGENT_CORE_URL: `http://127.0.0.1:${agentPort}`,
    H_AGENT_CORE_SECRET: 'a'.repeat(48),
    H_LITE_SHADOW_TOKEN: 'b'.repeat(48),
    H_SQLITE_STATE_FILE: path.join(root, 'state.sqlite'),
    FUTURUS_TENANT_ID: '11111111-1111-4111-8111-111111111111',
    FEISHU_APP_ID: 'cli_company',
    FEISHU_APP_SECRET: 'c'.repeat(32),
  }
  const inbound = {
    messageId: 'om_recover_reply_001',
    chatId: 'oc_recover_reply_001',
    chatType: 'p2p',
    senderOpenId: 'ou_recover_reply_001',
    personId: 'feishu:ou_recover_reply_001',
    conversationId: 'feishu:dm:ou_recover_reply_001',
    messageType: 'text',
    text: '请给我恢复后的回复',
    supported: true,
    observedAt: null,
    mentionOpenIds: [],
  }
  let firstHandler
  const first = await createCompanyQnapLiteService({
    env,
    feishuTransportFactory: async (options) => {
      firstHandler = options.onMessage
      return { async start() {}, async close() {}, async sendText() { throw new Error('connection reset') }, snapshot() { return { connected: true } } }
    },
  })
  await first.start()
  await assert.rejects(
    firstHandler(inbound, { sendText: async () => { throw new Error('connection reset') } }),
    (error) => error.code === 'delivery_pending',
  )
  assert.equal(first.recoverySnapshot().pendingDeliveries, 1)
  first.close()

  const sent = []
  const second = await createCompanyQnapLiteService({
    env,
    feishuTransportFactory: async () => ({
      async start() {},
      async close() {},
      async sendText(chatId, text, requestId) { sent.push({ chatId, text, requestId }) },
      snapshot() { return { connected: true } },
    }),
  })
  await second.start()
  assert.equal(turnCalls, 1)
  assert.deepEqual(sent, [{ chatId: inbound.chatId, text: '可恢复回复', requestId: inbound.messageId }])
  assert.equal(second.recoverySnapshot().pendingDeliveries, 0)
  second.close()
})

test('QNAP H-Lite 从 claimed 状态恢复处理并在 delivered 后才去重', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'company-qnap-lite-claimed-recovery-'))
  let turnCalls = 0
  const agentCore = http.createServer(async (request, response) => {
    if (request.url === '/readyz') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, status: 'ready', productionReady: true }))
      return
    }
    for await (const _chunk of request) void _chunk
    turnCalls += 1
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: 'completed', reply: '恢复完成', runtime: { productionReady: true } }))
  })
  const agentPort = await listen(agentCore)
  t.after(() => new Promise((resolve) => agentCore.close(resolve)))
  const env = {
    H_COMPANY_RUNTIME_MODE: 'active',
    H_AGENT_CORE_URL: `http://127.0.0.1:${agentPort}`,
    H_AGENT_CORE_SECRET: 'a'.repeat(48),
    H_LITE_SHADOW_TOKEN: 'b'.repeat(48),
    H_SQLITE_STATE_FILE: path.join(root, 'state.sqlite'),
    FUTURUS_TENANT_ID: '11111111-1111-4111-8111-111111111111',
    FEISHU_APP_ID: 'cli_company',
    FEISHU_APP_SECRET: 'c'.repeat(32),
  }
  const inbound = {
    messageId: 'om_recover_claimed_001',
    chatId: 'oc_recover_claimed_001',
    chatType: 'group',
    senderOpenId: 'ou_recover_claimed_001',
    personId: 'feishu:ou_recover_claimed_001',
    conversationId: 'feishu:group:oc_recover_claimed_001:ou_recover_claimed_001',
    messageType: 'text',
    text: '继续处理',
    supported: true,
    observedAt: '2026-08-12T12:00:00.000Z',
    mentionOpenIds: [],
  }
  const seed = await createCompanyQnapLiteService({ env })
  seed.eventStore.append('company-feishu-dedupe', inbound.messageId, {
    type: 'feishu_message_claimed',
    eventId: `claimed:${inbound.messageId}`,
    messageId: inbound.messageId,
    inbound,
  })
  seed.close()

  const sent = []
  let handler
  const recovered = await createCompanyQnapLiteService({
    env,
    feishuTransportFactory: async (options) => {
      handler = options.onMessage
      return {
        async start() {},
        async close() {},
        async sendText(chatId, text, requestId) { sent.push({ chatId, text, requestId }) },
        snapshot() { return { connected: true } },
      }
    },
  })
  await recovered.start()
  assert.equal(turnCalls, 1)
  assert.equal(sent.length, 1)
  const duplicate = await handler(inbound, { sendText: async () => assert.fail('delivered duplicate must not resend') })
  assert.equal(duplicate.duplicate, true)
  recovered.close()
})

test('QNAP H-Lite 兼容旧版只有 claimed 的记录并在飞书重投时补齐入站快照', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'company-qnap-lite-legacy-claimed-'))
  let turnCalls = 0
  const agentCore = http.createServer(async (request, response) => {
    if (request.url === '/readyz') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, status: 'ready', productionReady: true }))
      return
    }
    for await (const _chunk of request) void _chunk
    turnCalls += 1
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: 'completed', reply: '旧记录已恢复', runtime: { productionReady: true } }))
  })
  const agentPort = await listen(agentCore)
  t.after(() => new Promise((resolve) => agentCore.close(resolve)))
  const env = {
    H_COMPANY_RUNTIME_MODE: 'active', H_AGENT_CORE_URL: `http://127.0.0.1:${agentPort}`,
    H_AGENT_CORE_SECRET: 'a'.repeat(48), H_LITE_SHADOW_TOKEN: 'b'.repeat(48),
    H_SQLITE_STATE_FILE: path.join(root, 'state.sqlite'), FUTURUS_TENANT_ID: '11111111-1111-4111-8111-111111111111',
    FEISHU_APP_ID: 'cli_company', FEISHU_APP_SECRET: 'c'.repeat(32),
  }
  const inbound = {
    messageId: 'om_legacy_claimed_001', chatId: 'oc_legacy_claimed_001', chatType: 'p2p', senderOpenId: 'ou_legacy_claimed_001',
    personId: 'feishu:ou_legacy_claimed_001', conversationId: 'feishu:dm:ou_legacy_claimed_001', messageType: 'text',
    text: '恢复旧版中断请求', supported: true, observedAt: null, mentionOpenIds: [],
  }
  const seed = await createCompanyQnapLiteService({ env })
  seed.eventStore.append('company-feishu-dedupe', inbound.messageId, {
    type: 'feishu_message_claimed', eventId: `claimed:${inbound.messageId}`, messageId: inbound.messageId,
  })
  assert.equal(seed.recoverySnapshot().pendingDeliveries, 0)
  seed.close()

  let handler
  const sent = []
  const service = await createCompanyQnapLiteService({
    env,
    feishuTransportFactory: async (options) => {
      handler = options.onMessage
      return { async start() {}, async close() {}, async sendText() {}, snapshot() { return { connected: true } } }
    },
  })
  await service.start()
  const result = await handler(inbound, { sendText: async (chatId, text, requestId) => sent.push({ chatId, text, requestId }) })
  assert.equal(result.delivered, true)
  assert.equal(turnCalls, 1)
  assert.deepEqual(sent, [{ chatId: inbound.chatId, text: '旧记录已恢复', requestId: inbound.messageId }])
  assert.equal(service.recoverySnapshot().pendingDeliveries, 0)
  service.close()
})

test('QNAP H-Lite drain 拒绝新请求、超时失败关闭并可恢复接单', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'company-qnap-lite-drain-'))
  let releaseTurn
  let coreCalls = 0
  const agentCore = http.createServer(async (request, response) => {
    if (request.url === '/readyz') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, status: 'ready', productionReady: true }))
      return
    }
    for await (const _chunk of request) void _chunk
    coreCalls += 1
    if (coreCalls === 1) await new Promise((resolve) => { releaseTurn = resolve })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: 'completed', reply: '完成', runtime: { productionReady: true } }))
  })
  const agentPort = await listen(agentCore)
  t.after(() => new Promise((resolve) => agentCore.close(resolve)))
  let handler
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
    feishuTransportFactory: async (options) => {
      handler = options.onMessage
      return { async start() {}, async close() {}, async sendText() {}, snapshot() { return { connected: true } } }
    },
  })
  const port = await listen(service.server)
  await service.start()
  t.after(() => new Promise((resolve) => service.server.close(() => { service.close(); resolve() })))
  const inbound = {
    messageId: 'om_drain_001', chatId: 'oc_drain_001', chatType: 'p2p', senderOpenId: 'ou_drain_001',
    personId: 'feishu:ou_drain_001', conversationId: 'feishu:dm:ou_drain_001', messageType: 'text',
    text: '长任务', supported: true, observedAt: null, mentionOpenIds: [],
  }
  const active = handler(inbound, { sendText: async () => {} })
  while (!releaseTurn) await new Promise((resolve) => setTimeout(resolve, 1))
  const drain = await service.beginDrain({ timeoutMs: 10 })
  assert.equal(drain.drained, false)
  assert.equal(drain.inFlight, 1)
  const readyDuringDrain = await request(port, { path: '/readyz' })
  assert.equal(readyDuringDrain.status, 503)
  assert.equal(readyDuringDrain.payload.status, 'draining')
  await assert.rejects(
    handler({ ...inbound, messageId: 'om_drain_002' }, { sendText: async () => {} }),
    (error) => error.code === 'delivery_pending',
  )
  releaseTurn()
  await active
  const resumed = await service.resume()
  assert.equal(resumed.resumed, true)
  const readyAfterResume = await request(port, { path: '/readyz' })
  assert.equal(readyAfterResume.status, 200)
})

test('QNAP H-Lite 管理 drain 可选择停止飞书订阅供安全降级', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'company-qnap-lite-admin-drain-'))
  let closeOptions = null
  let transportStarts = 0
  const agentCore = http.createServer(async (request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: 'ready', productionReady: true }))
  })
  const agentPort = await listen(agentCore)
  t.after(() => new Promise((resolve) => agentCore.close(resolve)))
  const service = await createCompanyQnapLiteService({
    env: {
      H_COMPANY_RUNTIME_MODE: 'active', H_AGENT_CORE_URL: `http://127.0.0.1:${agentPort}`,
      H_AGENT_CORE_SECRET: 'a'.repeat(48), H_LITE_SHADOW_TOKEN: 'b'.repeat(48),
      H_SQLITE_STATE_FILE: path.join(root, 'state.sqlite'), FUTURUS_TENANT_ID: '11111111-1111-4111-8111-111111111111',
      FEISHU_APP_ID: 'cli_company', FEISHU_APP_SECRET: 'c'.repeat(32),
    },
    feishuTransportFactory: async () => {
      let connected = false
      return {
        async start() { connected = true; transportStarts += 1 },
        async close(options) { connected = false; closeOptions = options },
        async sendText() {}, snapshot() { return { connected } },
      }
    },
  })
  const port = await listen(service.server)
  await service.start()
  t.after(() => new Promise((resolve) => service.server.close(() => { service.close(); resolve() })))
  const drained = await request(port, {
    path: '/v1/admin/drain', method: 'POST',
    headers: { 'x-h-lite-shadow-token': 'b'.repeat(48), 'x-h-lite-stop-transport': '1' },
  })
  assert.equal(drained.status, 200)
  assert.equal(drained.payload.status, 'drained')
  assert.deepEqual(closeOptions, { force: false })
  const resumed = await request(port, {
    path: '/v1/admin/resume', method: 'POST', headers: { 'x-h-lite-shadow-token': 'b'.repeat(48) },
  })
  assert.equal(resumed.status, 200)
  assert.equal(resumed.payload.status, 'resumed')
  assert.equal(transportStarts, 2)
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
