import crypto from 'node:crypto'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function requiredText(value, name, maxLength = 256) {
  const text = String(value || '').trim()
  if (!text) throw new Error(`${name} is required`)
  if (text.length > maxLength) throw new Error(`${name} is too long`)
  return text
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

export function buildCompanyAgentCoreSignature({
  body,
  timestamp,
  requestId,
  tenantId,
  personId,
  idempotencyKey,
  secret,
}) {
  const canonical = [timestamp, requestId, tenantId, personId, idempotencyKey, sha256(body)].join('\n')
  return `v1=${crypto.createHmac('sha256', secret).update(canonical).digest('hex')}`
}

export function createCompanyAgentCoreClient({
  baseUrl,
  secret,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30_000,
  now = () => Date.now(),
} = {}) {
  const url = new URL(requiredText(baseUrl, 'baseUrl', 2048))
  const signingSecret = requiredText(secret, 'secret', 4096)
  if (signingSecret.length < 32) throw new Error('secret must contain at least 32 characters')
  if (typeof fetchImpl !== 'function') throw new Error('fetch implementation is required')

  async function request(pathname, { method = 'GET', body = '', headers = {} } = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    try {
      const response = await fetchImpl(new URL(pathname, url), {
        method,
        body: body || undefined,
        headers,
        signal: controller.signal,
      })
      const text = await response.text()
      let payload = null
      try {
        payload = text ? JSON.parse(text) : null
      } catch {
        payload = { ok: false, status: 'invalid_response', message: text.slice(0, 500) }
      }
      return { response, payload }
    } finally {
      clearTimeout(timer)
    }
  }

  async function signedPost(pathname, input = {}, payload = {}) {
    const tenantId = requiredText(input.tenantId, 'tenantId', 64)
    if (!UUID_RE.test(tenantId)) throw new Error('tenantId must be a UUID')
    const personId = requiredText(input.personId, 'personId', 128)
    const requestId = requiredText(input.requestId || crypto.randomUUID(), 'requestId', 128)
    const idempotencyKey = requiredText(input.idempotencyKey || requestId, 'idempotencyKey', 128)
    const timestamp = String(now())
    const body = JSON.stringify(payload)
    const signature = buildCompanyAgentCoreSignature({
      body,
      timestamp,
      requestId,
      tenantId,
      personId,
      idempotencyKey,
      secret: signingSecret,
    })
    const { response, payload: result } = await request(pathname, {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/json',
        'x-company-timestamp': timestamp,
        'x-company-request-id': requestId,
        'x-company-tenant-id': tenantId,
        'x-company-person-id': personId,
        'x-company-idempotency-key': idempotencyKey,
        'x-company-signature': signature,
      },
    })
    if (!response.ok) {
      const error = new Error(String(result?.message || result?.status || `agent core HTTP ${response.status}`))
      error.code = String(result?.status || 'AGENT_CORE_REQUEST_FAILED')
      error.status = response.status
      error.retryable = response.status >= 500 || response.status === 429
      error.result = result
      throw error
    }
    return result
  }

  async function turn(input = {}) {
    const requestId = input.requestId || crypto.randomUUID()
    return signedPost('/v1/turns', { ...input, requestId }, {
      conversationId: requiredText(input.conversationId || requestId, 'conversationId', 128),
      message: requiredText(input.message, 'message', 120_000),
      intent: String(input.intent || 'query').trim().slice(0, 64),
      channel: String(input.channel || 'h-lite-shadow').trim().slice(0, 64),
      context: input.context && typeof input.context === 'object' ? input.context : {},
    })
  }

  const retrieve = (input = {}) => signedPost('/v1/retrieve', input, {
    query: input.query,
    limit: input.limit,
    purpose: input.purpose,
    context: input.context && typeof input.context === 'object' ? input.context : {},
  })
  const proposeDecision = (input = {}) => signedPost('/v1/decisions/propose', input, {
    decisionExternalKey: input.decisionExternalKey,
    p2ExternalKey: input.p2ExternalKey,
    conversationId: input.conversationId,
    question: input.question,
    purpose: input.purpose,
    riskLevel: input.riskLevel,
    evidenceReferences: input.evidenceReferences,
    alternatives: input.alternatives,
  })
  const approveDecision = (input = {}) => signedPost('/v1/decisions/approve', input, {
    decisionExternalKey: input.decisionExternalKey,
    selectedAlternativeExternalKey: input.selectedAlternativeExternalKey,
    rationale: input.rationale,
    approvalEvidenceReferences: input.approvalEvidenceReferences,
    expectedOutcome: input.expectedOutcome,
  })
  const compileP2 = (input = {}) => signedPost('/v1/p2/compile', input, {
    p2ExternalKey: input.p2ExternalKey,
    decisionExternalKey: input.decisionExternalKey,
    assigneePersonIds: input.assigneePersonIds,
    assigneeCount: input.assigneeCount,
  })
  const transitionTask = (input = {}) => signedPost('/v1/tasks/transition', input, {
    taskExternalKey: input.taskExternalKey,
    action: input.action,
    resultText: input.resultText,
  })
  const ackDemoDeliveries = (input = {}) => signedPost('/v1/delivery/demo-ack', input, {})
  const listP2Tasks = (input = {}) => signedPost('/v1/p2/tasks', input, { p2ExternalKey: input.p2ExternalKey })
  const proposeAction = (input = {}) => signedPost('/v1/actions/propose', input, {
    targetSystem: input.targetSystem,
    actionType: input.actionType,
    payload: input.payload,
    riskLevel: input.riskLevel,
    decisionExternalKey: input.decisionExternalKey,
    taskExternalKey: input.taskExternalKey,
  })
  const recordLearning = (input = {}) => signedPost('/v1/learnings/record', input, {
    decisionExternalKey: input.decisionExternalKey,
    verificationId: input.verificationId,
    finding: input.finding,
    causeCategory: input.causeCategory,
    recommendedChange: input.recommendedChange,
    changeScope: input.changeScope,
  })
  const myData = (input = {}) => signedPost('/v1/privacy/my-data', input, {})
  const syncDirectory = (input = {}) => signedPost('/v1/identity/sync', input, {
    people: Array.isArray(input.people) ? input.people : [],
  })

  async function ready() {
    const { response, payload } = await request('/readyz')
    return { ok: response.ok, status: response.status, payload }
  }

  return { turn, retrieve, proposeDecision, approveDecision, compileP2, transitionTask, ackDemoDeliveries, listP2Tasks, proposeAction, recordLearning, myData, syncDirectory, ready }
}

export function createCompanyAgentCoreAdapter({ client, tenantId, personId } = {}) {
  if (!client?.turn) throw new Error('Company Agent Core adapter requires client.turn')
  return {
    async runText(prompt, options = {}) {
      const resolvedPersonId = typeof personId === 'function' ? personId(options) : personId
      const context = options.context && typeof options.context === 'object' && !Array.isArray(options.context)
        ? { ...options.context }
        : {}
      if (options.conversation && typeof options.conversation === 'object') context.conversation = options.conversation
      if (options.membership && typeof options.membership === 'object') context.membership = options.membership
      if (Array.isArray(options.mentions)) context.mentions = [...options.mentions]
      if (options.purpose) context.purpose = options.purpose
      context.taskMode = options.taskMode?.mode || options.taskMode || 'short'
      context.executionSite = 'qnap'
      const result = await client.turn({
        tenantId,
        personId: resolvedPersonId || options.personId,
        requestId: options.requestId || options.runnerTaskId,
        idempotencyKey: options.idempotencyKey || options.runnerTaskId,
        conversationId: options.sessionKey || options.chatId,
        message: prompt,
        intent: options.intent || 'query',
        channel: options.channel || 'h-lite',
        context,
      })
      return {
        text: String(result?.reply || ''),
        meta: {
          agentCoreRequestId: result?.requestId || null,
          agentCoreStatus: result?.status || null,
          runtime: result?.runtime || null,
        },
      }
    },
  }
}
