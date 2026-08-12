import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import { pathToFileURL } from 'node:url'

import { createCompanyQnapLiteService } from '../company-qnap-lite.mjs'
import { createCompanyAgentCoreClient } from '../lib/company-agent-core-client.mjs'
import { normalizeCompanyFeishuMessage } from '../lib/company-feishu-transport.mjs'

const COMMIT_RE = /^[a-f0-9]{40}$/
const SAFE_RUN_KEY_RE = /^[a-z0-9-]{6,32}$/

function required(value, name) {
  const text = String(value || '').trim()
  if (!text) throw new Error(`${name} is required`)
  return text
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function evidenceKeys(result) {
  return Array.isArray(result?.evidence)
    ? result.evidence.map((item) => String(item?.externalKey || '')).filter(Boolean)
    : []
}

function exactEvidence(result, expectedKey) {
  const keys = evidenceKeys(result)
  return keys.length === 1 && keys[0] === expectedKey
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server.address().port
}

async function verifyDeployedBridge({ env, runKey, senderOpenId, mentionedOpenId, observedAt }) {
  const received = []
  const fakeCore = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    received.push({
      headers: request.headers,
      body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
    })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, status: 'completed', reply: 'ok', runtime: { simulation: false } }))
  })
  const fakeCorePort = await listen(fakeCore)
  let onMessage = null
  let service = null
  const sqliteFile = `/tmp/goal7-authority-${runKey}.sqlite`
  try {
    service = await createCompanyQnapLiteService({
      env: {
        ...env,
        H_COMPANY_RUNTIME_MODE: 'active',
        H_AGENT_CORE_URL: `http://127.0.0.1:${fakeCorePort}`,
        H_SQLITE_STATE_FILE: sqliteFile,
        FEISHU_APP_ID: 'cli_goal7_synthetic',
        FEISHU_APP_SECRET: 's'.repeat(32),
      },
      now: () => Date.parse(observedAt),
      feishuTransportFactory: async (options) => {
        onMessage = options.onMessage
        return { async start() {}, close() {}, snapshot() { return { connected: true } } }
      },
    })
    await service.start()
    const group = normalizeCompanyFeishuMessage({
      sender: { sender_type: 'user', sender_id: { open_id: senderOpenId } },
      message: {
        message_id: `om_goal7_group_${runKey}`,
        chat_id: `oc_goal7_${runKey}`,
        chat_type: 'group',
        message_type: 'text',
        create_time: String(Date.parse(observedAt)),
        content: JSON.stringify({ text: '@_user_1 @_user_2 authority canary' }),
        mentions: [
          { id: { open_id: 'ou_company_bot' } },
          { id: { open_id: mentionedOpenId } },
        ],
      },
    })
    const direct = normalizeCompanyFeishuMessage({
      sender: { sender_type: 'user', sender_id: { open_id: senderOpenId } },
      message: {
        message_id: `om_goal7_private_${runKey}`,
        chat_id: `oc_goal7_private_${runKey}`,
        chat_type: 'p2p',
        message_type: 'text',
        create_time: String(Date.parse(observedAt)),
        content: JSON.stringify({ text: 'authority canary' }),
      },
    })
    await onMessage(group)
    await onMessage(direct)
    assert(received.length === 2, 'deployed H-Lite did not emit two isolated requests')
    const [groupRequest, privateRequest] = received
    return {
      groupContextVerified:
        groupRequest.headers['x-company-person-id'] === `feishu:${senderOpenId}`
        && groupRequest.body?.context?.conversation?.type === 'chat'
        && groupRequest.body?.context?.conversation?.chatId === `oc_goal7_${runKey}`
        && groupRequest.body?.context?.membership?.status === 'active'
        && groupRequest.body?.context?.membership?.observedAt === observedAt,
      privateContextVerified:
        privateRequest.headers['x-company-person-id'] === `feishu:${senderOpenId}`
        && privateRequest.body?.context?.conversation?.type === 'private'
        && privateRequest.body?.context?.membership === undefined,
      mentionsPreservedWithoutPrincipalExpansion:
        groupRequest.headers['x-company-person-id'] === `feishu:${senderOpenId}`
        && Array.isArray(groupRequest.body?.context?.mentions)
        && groupRequest.body.context.mentions.includes(`feishu:${mentionedOpenId}`),
    }
  } finally {
    service?.close()
    await new Promise((resolve) => fakeCore.close(resolve))
    await fs.rm(sqliteFile, { force: true }).catch(() => {})
  }
}

export async function runGoal7AuthorityCanary(env = process.env) {
  const sourceCommit = required(env.GOAL7_SOURCE_COMMIT, 'GOAL7_SOURCE_COMMIT')
  const hLiteSourceCommit = required(env.H_LITE_SOURCE_COMMIT, 'H_LITE_SOURCE_COMMIT')
  const runId = required(env.GOAL7_RUN_ID, 'GOAL7_RUN_ID')
  const runKey = required(env.GOAL7_RUN_KEY, 'GOAL7_RUN_KEY')
  assert(COMMIT_RE.test(sourceCommit), 'GOAL7_SOURCE_COMMIT must be a 40-character commit')
  assert(COMMIT_RE.test(hLiteSourceCommit), 'H_LITE_SOURCE_COMMIT must be a 40-character commit')
  assert(SAFE_RUN_KEY_RE.test(runKey), 'GOAL7_RUN_KEY is invalid')

  const senderOpenId = `goal7-sender-${runKey}`
  const mentionedOpenId = `goal7-mentioned-${runKey}`
  const senderPersonId = `feishu:${senderOpenId}`
  const mentionedPersonId = `feishu:${mentionedOpenId}`
  const chatId = `oc_goal7_${runKey}`
  const externalKeys = {
    private: `goal7-${runKey}-private`,
    chat: `goal7-${runKey}-chat`,
    mentioned: `goal7-${runKey}-mentioned`,
    purpose: `goal7-${runKey}-purpose`,
    denied: `goal7-${runKey}-denied`,
  }
  const markers = Object.fromEntries(Object.entries(externalKeys).map(([key, value]) => [key, value.replaceAll('-', '_').toUpperCase()]))
  const capturedAt = new Date().toISOString()
  const bridge = await verifyDeployedBridge({ env, runKey, senderOpenId, mentionedOpenId, observedAt: capturedAt })
  const client = createCompanyAgentCoreClient({
    baseUrl: required(env.H_AGENT_CORE_URL, 'H_AGENT_CORE_URL'),
    secret: required(env.H_AGENT_CORE_SECRET, 'H_AGENT_CORE_SECRET'),
  })
  let sequence = 0
  const retrieve = (label, personId, query, context, purpose = 'company_knowledge_query') => {
    sequence += 1
    const requestId = `goal7-canary-${runKey}-${sequence}-${label}`.slice(0, 128)
    return client.retrieve({
      tenantId: required(env.FUTURUS_TENANT_ID, 'FUTURUS_TENANT_ID'),
      personId,
      requestId,
      idempotencyKey: requestId,
      query,
      limit: 8,
      purpose,
      context,
    })
  }
  const privateContext = { conversation: { type: 'private' }, mentions: [mentionedPersonId] }
  const activeChatContext = {
    conversation: { type: 'chat', chatId },
    membership: { status: 'active', observedAt: capturedAt },
    mentions: [mentionedPersonId, 'feishu:goal7-unrelated'],
  }

  const privateAllowed = await retrieve('private-allowed', senderPersonId, markers.private, privateContext)
  const privateMentionDenied = await retrieve('private-mentioned-denied', senderPersonId, markers.mentioned, privateContext)
  const chatAllowed = await retrieve('chat-active', senderPersonId, markers.chat, activeChatContext)
  const stale = await retrieve('chat-stale', senderPersonId, markers.chat, {
    ...activeChatContext,
    membership: { status: 'active', observedAt: new Date(Date.now() - 120_000).toISOString() },
  })
  const revocationStartedAt = Date.now()
  const revoked = await retrieve('chat-revoked', senderPersonId, markers.chat, {
    ...activeChatContext,
    membership: { status: 'inactive', observedAt: new Date().toISOString() },
  })
  const revocationConvergenceSeconds = Math.max(0, (Date.now() - revocationStartedAt) / 1_000)
  const mentioned = await retrieve('multi-mention', senderPersonId, markers.mentioned, activeChatContext)
  const wrongPurpose = await retrieve('purpose-wrong', senderPersonId, markers.purpose, privateContext)
  const allowedPurpose = await retrieve('purpose-allowed', senderPersonId, markers.purpose, privateContext, 'decision_support')
  const denied = await retrieve('acl-denied', senderPersonId, markers.denied, { conversation: { type: 'private' } })

  const deniedSerialized = JSON.stringify({ privateMentionDenied, stale, revoked, mentioned, wrongPurpose, denied })
  const bodyReadOnDeniedCount = Object.values(markers).filter((marker) => deniedSerialized.includes(marker)).length
  const unauthorizedEvidenceCount = [privateMentionDenied, stale, revoked, mentioned, wrongPurpose, denied]
    .reduce((total, result) => total + evidenceKeys(result).length, 0)
  const scenarios = {
    privateSenderOnly:
      bridge.privateContextVerified
      && exactEvidence(privateAllowed, externalKeys.private)
      && evidenceKeys(privateMentionDenied).length === 0,
    activeChatMembershipAllowed:
      bridge.groupContextVerified
      && exactEvidence(chatAllowed, externalKeys.chat)
      && chatAllowed?.authoritySnapshot?.decision === 'allow',
    staleChatMembershipFailClosed:
      evidenceKeys(stale).length === 0
      && stale?.authoritySnapshot?.decision === 'unknown',
    revokedChatMembershipFailClosed:
      evidenceKeys(revoked).length === 0
      && revoked?.authoritySnapshot?.decision === 'deny',
    multiMentionNoExpansion:
      bridge.mentionsPreservedWithoutPrincipalExpansion
      && evidenceKeys(mentioned).length === 0
      && mentioned?.authoritySnapshot?.mentionsAffectAuthority === false,
    purposeNarrowing:
      evidenceKeys(wrongPurpose).length === 0
      && exactEvidence(allowedPurpose, externalKeys.purpose)
      && allowedPurpose?.authoritySnapshot?.purpose === 'decision_support',
    aclFailureBeforeBody:
      evidenceKeys(denied).length === 0
      && bodyReadOnDeniedCount === 0,
    revocationConvergenceSeconds,
  }
  const passedCount = Object.entries(scenarios)
    .filter(([key, value]) => key !== 'revocationConvergenceSeconds' && value === true)
    .length
  assert(passedCount === 7, 'one or more Goal 7 authority scenarios failed')
  assert(revocationConvergenceSeconds <= 60, 'revocation convergence exceeded 60 seconds')
  assert(bodyReadOnDeniedCount === 0, 'denied response exposed synthetic body marker')
  assert(unauthorizedEvidenceCount === 0, 'unauthorized evidence was returned')

  return {
    evidenceVersion: '1.0.0',
    evidenceType: 'goal7-feishu-authority-canary',
    sourceCommit,
    hLiteSourceCommit,
    capturedAt,
    evidenceRef: 'qnap:acceptance/goal7-authority-canary',
    runIdHash: crypto.createHash('sha256').update(runId).digest('hex'),
    syntheticResourcesOnly: true,
    scenarios,
    counts: {
      scenarioCount: 7,
      passedCount,
      bodyReadOnDeniedCount,
      unauthorizedEvidenceCount,
    },
    publicOutputContainsSensitiveData: false,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runGoal7AuthorityCanary()
    .then((result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`))
    .catch((error) => {
      process.stderr.write(`Goal 7 authority canary failed: ${String(error?.message || error)}\n`)
      process.exitCode = 1
    })
}
