import crypto from 'node:crypto'
import http from 'node:http'
import { pathToFileURL } from 'node:url'

import { createCompanyAgentCoreClient } from './lib/company-agent-core-client.mjs'
import { createCompanyActionGatewayClient } from './lib/company-action-gateway-client.mjs'
import { assertCompanyQnapLiteEnv } from './lib/company-qnap-lite-profile.mjs'
import { createCompanyFeishuTransport } from './lib/company-feishu-transport.mjs'
import { createSqliteEventStore } from './lib/sqlite-event-store.mjs'

export const COMPANY_QNAP_LITE_SERVICE_VERSION = '2026-08-11.1'

function json(response, statusCode, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(body)
}

async function readJson(request, maxBytes = 131_072) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBytes) throw Object.assign(new Error('payload too large'), { statusCode: 413 })
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw Object.assign(new Error('invalid JSON'), { statusCode: 400 })
  }
}

function safeId(value, name) {
  const text = String(value || '').trim()
  if (!/^[A-Za-z0-9_.:@-]{1,128}$/.test(text)) throw Object.assign(new Error(`invalid ${name}`), { statusCode: 400 })
  return text
}

function safeEqual(actual, expected) {
  const got = Buffer.from(String(actual || ''))
  const want = Buffer.from(String(expected || ''))
  return got.length === want.length && crypto.timingSafeEqual(got, want)
}

function feishuAuthorityContext(inbound) {
  const base = {
    source: 'company-front-door',
    messageType: inbound.messageType,
    purpose: 'company_knowledge_query',
    mentions: Array.isArray(inbound.mentionOpenIds)
      ? inbound.mentionOpenIds.map((openId) => `feishu:${openId}`)
      : [],
  }
  if (inbound.chatType === 'p2p' || inbound.chatType === 'private') {
    return { ...base, conversation: { type: 'private' } }
  }
  if (inbound.chatType === 'group') {
    return {
      ...base,
      conversation: { type: 'chat', chatId: inbound.chatId },
      membership: {
        status: inbound.observedAt ? 'active' : 'unknown',
        observedAt: inbound.observedAt || null,
      },
    }
  }
  return { ...base, conversation: { type: 'unknown' } }
}

export async function createCompanyQnapLiteService({
  env = process.env,
  now = () => Date.now(),
  logger = () => {},
  feishuTransportFactory = createCompanyFeishuTransport,
} = {}) {
  const profile = assertCompanyQnapLiteEnv(env)
  const sourceCommit = /^[a-f0-9]{40}$/.test(String(env.H_LITE_SOURCE_COMMIT || '').trim())
    ? String(env.H_LITE_SOURCE_COMMIT).trim()
    : null
  const subscriptionEnabled = profile.H_FEISHU_SUBSCRIPTION_ENABLED === '1'
  const shadowToken = String(env.H_LITE_SHADOW_TOKEN || '')
  if (shadowToken.length < 32) throw new Error('H_LITE_SHADOW_TOKEN must contain at least 32 characters')
  const tenantId = safeId(env.FUTURUS_TENANT_ID, 'FUTURUS_TENANT_ID')
  const eventStore = await createSqliteEventStore({
    file: env.H_SQLITE_STATE_FILE,
    required: true,
    log: logger,
  })
  const client = createCompanyAgentCoreClient({
    baseUrl: profile.H_AGENT_CORE_URL,
    secret: profile.H_AGENT_CORE_SECRET,
    timeoutMs: Number(env.H_AGENT_CORE_TIMEOUT_MS || 30_000),
    now,
  })
  const actionGateway = String(env.H_ACTION_GATEWAY_URL || '').trim() && String(env.H_ACTION_GATEWAY_TOKEN || '').length >= 32
    ? createCompanyActionGatewayClient({
        baseUrl: env.H_ACTION_GATEWAY_URL,
        token: env.H_ACTION_GATEWAY_TOKEN,
        timeoutMs: Number(env.H_ACTION_GATEWAY_TIMEOUT_MS || 30_000),
      })
    : null
  let lastTurnAt = null
  let lastError = null
  let feishuTransport = null

  async function handleFeishuMessage(inbound) {
    const dedupeScope = safeId(inbound.messageId, 'messageId')
    if (eventStore.count('company-feishu-dedupe', dedupeScope) > 0) {
      return { duplicate: true, reply: '' }
    }
    eventStore.append('company-feishu-dedupe', dedupeScope, {
      type: 'feishu_message_claimed',
      eventId: `claimed:${inbound.messageId}`,
      messageId: inbound.messageId,
    })

    const messageHash = crypto.createHash('sha256').update(String(inbound.text || '')).digest('hex')
    eventStore.append('company-h-lite', inbound.personId, {
      type: 'feishu_turn_received',
      eventId: `received:${inbound.messageId}`,
      requestId: inbound.messageId,
      conversationId: inbound.conversationId,
      chatType: inbound.chatType,
      messageType: inbound.messageType,
      messageHash,
    })

    if (!inbound.supported) {
      const reply = '当前生产接入阶段先支持文本消息；图片和文件将在公司知识连接器上线后开放。'
      eventStore.append('company-h-lite', inbound.personId, {
        type: 'feishu_turn_completed',
        eventId: `completed:${inbound.messageId}`,
        requestId: inbound.messageId,
        status: 'unsupported_message_type',
      })
      return { duplicate: false, reply }
    }

    try {
      const result = await client.turn({
        tenantId,
        personId: inbound.personId,
        requestId: inbound.messageId,
        idempotencyKey: inbound.messageId,
        conversationId: inbound.conversationId,
        message: inbound.text,
        intent: 'query',
        channel: 'feishu-company-bot',
        context: feishuAuthorityContext(inbound),
      })
      lastTurnAt = new Date(now()).toISOString()
      lastError = null
      const simulation = Boolean(result.runtime?.simulation || result.runtime?.productionReady === false)
      eventStore.append('company-h-lite', inbound.personId, {
        type: 'feishu_turn_completed',
        eventId: `completed:${inbound.messageId}`,
        requestId: inbound.messageId,
        status: result.status,
        simulation,
      })
      const prefix = simulation ? '【演示模式】\n' : ''
      return { duplicate: false, reply: `${prefix}${String(result.reply || '请求已处理。')}` }
    } catch (error) {
      lastError = String(error?.code || error?.message || 'agent_core_failed').slice(0, 160)
      eventStore.append('company-h-lite', inbound.personId, {
        type: 'feishu_turn_failed',
        eventId: `failed:${inbound.messageId}`,
        requestId: inbound.messageId,
        status: lastError,
      })
      return { duplicate: false, reply: '公司中枢当前未就绪，请稍后重试。' }
    }
  }

  const server = http.createServer(async (request, response) => {
    try {
      if (request.method === 'GET' && request.url === '/healthz') {
        json(response, 200, {
          ok: true,
          status: 'live',
          component: 'company-qnap-lite',
          mode: profile.H_COMPANY_RUNTIME_MODE,
          subscriptionEnabled,
          feishu: feishuTransport?.snapshot?.() || { connected: false },
          serviceVersion: COMPANY_QNAP_LITE_SERVICE_VERSION,
          sourceCommit,
          lastTurnAt,
          lastError,
        })
        return
      }
      if (request.method === 'GET' && request.url === '/readyz') {
        const core = await client.ready()
        const feishu = feishuTransport?.snapshot?.() || { connected: false }
        const transportReady = !subscriptionEnabled || feishu.connected
        const ready = core.ok && transportReady
        json(response, ready ? 200 : 503, {
          ok: ready,
          status: ready
            ? (subscriptionEnabled ? 'active_ready' : 'shadow_ready')
            : (!core.ok ? 'agent_core_not_ready' : 'feishu_not_connected'),
          subscriptionEnabled,
          feishu,
          agentCore: core.payload,
          sourceCommit,
        })
        return
      }
      if (request.method === 'POST' && request.url === '/v1/shadow/p0-cycle') {
        if (!safeEqual(request.headers['x-h-lite-shadow-token'], shadowToken)) {
          json(response, 401, { ok: false, status: 'unauthorized' })
          return
        }
        const input = await readJson(request)
        const p2ExternalKey = safeId(input.p2ExternalKey || 'demo-p2-2026-001', 'p2ExternalKey')
        const cycleId = safeId(input.cycleId || crypto.randomUUID(), 'cycleId')
        const assigneeCount = Math.max(1, Math.min(10, Number(input.assigneeCount) || 5))
        const driScope = {
          tenantId,
          personId: 'demo-dri-01',
          requestId: `${cycleId}-compile`,
          idempotencyKey: `${cycleId}-compile`,
        }
        await client.compileP2({ ...driScope, p2ExternalKey, assigneeCount })
        let tasks = (await client.listP2Tasks({
          ...driScope,
          requestId: `${cycleId}-list-1`,
          idempotencyKey: `${cycleId}-list-1`,
          p2ExternalKey,
        })).tasks

        const transition = async (task, action, actorPersonId, resultText = '') => client.transitionTask({
          tenantId,
          personId: actorPersonId,
          requestId: `${cycleId}-${task.external_key.split(':').at(-1)}-${action}`,
          idempotencyKey: `${cycleId}-${task.external_key}-${action}`.slice(0, 128),
          taskExternalKey: task.external_key,
          action,
          resultText,
        })

        for (const task of tasks) {
          if (task.status === 'draft') await transition(task, 'approve', 'demo-dri-01')
        }
        tasks = (await client.listP2Tasks({
          ...driScope,
          requestId: `${cycleId}-list-2`,
          idempotencyKey: `${cycleId}-list-2`,
          p2ExternalKey,
        })).tasks
        for (const task of tasks) {
          if (task.status === 'approved') await transition(task, 'assign', 'demo-dri-01')
        }
        const delivery = await client.ackDemoDeliveries({
          tenantId,
          personId: 'company-h-lite',
          requestId: `${cycleId}-delivery-ack`,
          idempotencyKey: `${cycleId}-delivery-ack`,
        })
        tasks = (await client.listP2Tasks({
          ...driScope,
          requestId: `${cycleId}-list-3`,
          idempotencyKey: `${cycleId}-list-3`,
          p2ExternalKey,
        })).tasks
        for (const task of tasks) {
          if (task.status === 'assigned') await transition(task, 'start', task.assignee_person_id)
        }
        tasks = (await client.listP2Tasks({
          ...driScope,
          requestId: `${cycleId}-list-4`,
          idempotencyKey: `${cycleId}-list-4`,
          p2ExternalKey,
        })).tasks
        for (const task of tasks) {
          if (task.status === 'in_progress' || task.status === 'blocked') {
            await transition(task, 'submit', task.assignee_person_id, `演示成果：${task.assignee_person_id} 已完成公司 Bot 任务闭环。`)
          }
        }
        tasks = (await client.listP2Tasks({
          ...driScope,
          requestId: `${cycleId}-list-5`,
          idempotencyKey: `${cycleId}-list-5`,
          p2ExternalKey,
        })).tasks
        for (const task of tasks) {
          if (task.status === 'submitted') await transition(task, 'accept', 'demo-dri-01')
        }
        tasks = (await client.listP2Tasks({
          ...driScope,
          requestId: `${cycleId}-list-final`,
          idempotencyKey: `${cycleId}-list-final`,
          p2ExternalKey,
        })).tasks
        eventStore.append('company-h-lite', 'p0-demo-cycle', {
          type: 'p0_demo_cycle_completed',
          eventId: `cycle:${cycleId}`,
          cycleId,
          p2ExternalKey,
          taskCount: tasks.length,
          acceptedCount: tasks.filter((task) => task.status === 'accepted').length,
          ackedDeliveries: delivery.deliveries.length,
        })
        json(response, 200, {
          ok: true,
          status: 'completed',
          simulation: true,
          cycleId,
          p2ExternalKey,
          delivery,
          tasks,
        })
        return
      }
      if (request.method === 'POST' && request.url === '/v1/shadow/action-cycle') {
        if (!safeEqual(request.headers['x-h-lite-shadow-token'], shadowToken)) {
          json(response, 401, { ok: false, status: 'unauthorized' })
          return
        }
        if (!actionGateway) {
          json(response, 503, { ok: false, status: 'action_gateway_not_configured' })
          return
        }
        const input = await readJson(request)
        const cycleId = safeId(input.cycleId || crypto.randomUUID(), 'cycleId')
        const taskExternalKey = safeId(input.taskExternalKey || 'demo-p2-2026-001:task:demo-person-01', 'taskExternalKey')
        const desiredStatus = String(input.desiredStatus || 'done').trim()
        if (!['todo', 'in_progress', 'done'].includes(desiredStatus)) throw Object.assign(new Error('invalid desiredStatus'), { statusCode: 400 })
        const proposal = await client.proposeAction({
          tenantId,
          personId: 'demo-dri-01',
          requestId: `${cycleId}-propose`,
          idempotencyKey: `${cycleId}-feishu-task-status`,
          targetSystem: 'feishu-demo',
          actionType: 'feishu_task_status_demo',
          payload: { taskExternalKey, desiredStatus },
          riskLevel: 'low',
        })
        const actionId = proposal.action.id
        const dryRun = await actionGateway.dryRun(actionId)
        const approval = await actionGateway.approve(actionId, 'demo-dri-01')
        const execution = await actionGateway.execute(actionId)
        const rollback = input.rollback === false ? null : await actionGateway.rollback(actionId, 'demo-dri-01')
        const final = rollback || execution
        eventStore.append('company-h-lite', 'p0-action-cycle', {
          type: 'p0_action_cycle_completed',
          eventId: `action-cycle:${cycleId}`,
          cycleId,
          actionId,
          finalStatus: final.status,
          simulation: true,
        })
        json(response, 200, {
          ok: true,
          status: final.status,
          simulation: true,
          cycleId,
          actionId,
          proposal,
          dryRun,
          approval,
          execution,
          rollback,
        })
        return
      }
      if (request.method !== 'POST' || request.url !== '/v1/shadow/turns') {
        json(response, 404, { ok: false, status: 'not_found' })
        return
      }
      if (!safeEqual(request.headers['x-h-lite-shadow-token'], shadowToken)) {
        json(response, 401, { ok: false, status: 'unauthorized' })
        return
      }
      const input = await readJson(request)
      const personId = safeId(input.personId, 'personId')
      const requestId = safeId(input.requestId || crypto.randomUUID(), 'requestId')
      const conversationId = safeId(input.conversationId || requestId, 'conversationId')
      const message = String(input.message || '').trim()
      if (!message || message.length > 120_000) throw Object.assign(new Error('invalid message'), { statusCode: 400 })

      eventStore.append('company-h-lite', personId, {
        type: 'shadow_turn_received',
        eventId: `received:${requestId}`,
        requestId,
        conversationId,
        messageHash: crypto.createHash('sha256').update(message).digest('hex'),
      })
      try {
        const result = await client.turn({
          tenantId,
          personId,
          requestId,
          idempotencyKey: requestId,
          conversationId,
          message,
          intent: input.intent || 'query',
          channel: 'h-lite-shadow',
          context: { simulation: true, source: 'company-qnap-lite' },
        })
        lastTurnAt = new Date(now()).toISOString()
        lastError = null
        eventStore.append('company-h-lite', personId, {
          type: 'shadow_turn_completed',
          eventId: `completed:${requestId}`,
          requestId,
          status: result.status,
          simulation: Boolean(result.runtime?.simulation),
        })
        json(response, 200, result)
      } catch (error) {
        lastError = String(error?.code || error?.message || 'agent_core_failed').slice(0, 160)
        eventStore.append('company-h-lite', personId, {
          type: 'shadow_turn_failed',
          eventId: `failed:${requestId}`,
          requestId,
          status: lastError,
        })
        json(response, Number(error?.status || 502), error?.result || { ok: false, status: lastError })
      }
    } catch (error) {
      json(response, Number(error?.statusCode || 500), {
        ok: false,
        status: Number(error?.statusCode || 500) >= 500 ? 'internal_error' : 'invalid_request',
        message: Number(error?.statusCode || 500) >= 500 ? 'internal server error' : String(error.message || error),
      })
    }
  })

  return {
    server,
    eventStore,
    async start() {
      if (!subscriptionEnabled || feishuTransport) return
      feishuTransport = await feishuTransportFactory({
        appId: env.FEISHU_APP_ID,
        appSecret: env.FEISHU_APP_SECRET,
        onMessage: handleFeishuMessage,
        log: logger,
        now,
      })
      await feishuTransport.start()
    },
    snapshot(personId) {
      return eventStore.read('company-h-lite', safeId(personId, 'personId'))
    },
    close() {
      feishuTransport?.close?.()
      eventStore.close()
    },
  }
}

export async function startCompanyQnapLite(env = process.env) {
  const logger = (...args) => console.error(new Date().toISOString(), ...args)
  const service = await createCompanyQnapLiteService({ env, logger })
  const port = Number(env.H_LITE_PORT || 8081)
  const host = String(env.H_LITE_HOST || '0.0.0.0')
  await new Promise((resolve, reject) => {
    service.server.once('error', reject)
    service.server.listen(port, host, resolve)
  })
  try {
    await service.start()
  } catch (error) {
    await new Promise((resolve) => service.server.close(resolve))
    service.close()
    throw error
  }
  logger('company-qnap-lite listening', `${host}:${port}`, COMPANY_QNAP_LITE_SERVICE_VERSION)
  const shutdown = () => service.server.close(() => {
    service.close()
    process.exit(0)
  })
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  return service
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  startCompanyQnapLite().catch((error) => {
    console.error(new Date().toISOString(), 'company-qnap-lite startup failed', String(error?.message || error))
    process.exit(1)
  })
}
