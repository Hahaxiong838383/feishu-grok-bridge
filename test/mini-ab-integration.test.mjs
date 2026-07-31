import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startMiniAbStack } from '../poc/mini-ab/lib/stack.mjs'
import { getJson, postJson } from '../poc/mini-ab/lib/http.mjs'
import { taskRequest } from '../poc/mini-ab/lib/scenarios.mjs'

async function withStack(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-mini-ab-test-'))
  const stack = await startMiniAbStack({ runtimeRoot: root })
  try {
    await run(stack)
  } finally {
    await stack.cleanup()
  }
}

test('Mini AB 全服务健康，owner 与租户完成链保持一致', async () => withStack(async (stack) => {
  const health = await getJson(`${stack.urls.metrics}/healthz`)
  assert.equal(health.allHealthy, true)
  const owner = await postJson(`${stack.urls.router}/v1/execute`, taskRequest({
    kind: 'owner', tenantId: 'owner-a', personId: 'owner-person', sessionId: 'owner-session', taskId: 'owner-task',
  }))
  const tenant = await postJson(`${stack.urls.router}/v1/execute`, taskRequest({
    kind: 'user', tenantId: 'tenant-a', personId: 'tenant-person', sessionId: 'tenant-session', taskId: 'tenant-task',
  }))
  assert.equal(owner.gateway.status, 'completed')
  assert.equal(tenant.gateway.status, 'completed')
  assert.equal(owner.ownerParityHash, tenant.ownerParityHash)
  assert.equal(owner.ruleManifestHash, tenant.ruleManifestHash)
  assert.equal(owner.behaviorContractVersion, tenant.behaviorContractVersion)
  assert.equal(owner.policyDecision.isolationLevel, tenant.policyDecision.isolationLevel)
}))

test('不合规计划必须纠正，多次失败进入 blocked_by_rule', async () => withStack(async (stack) => {
  const request = taskRequest({ tenantId: 'tenant-b', sessionId: 'bad-session', taskId: 'bad-task' })
  request.plan = { acknowledgedRules: [], steps: request.plan.steps }
  const rejected = await postJson(`${stack.urls.router}/v1/execute`, request)
  assert.equal(rejected.policy.status, 'rule_violation')
  assert.ok(rejected.policy.ruleViolation.ruleId)
  assert.ok(rejected.policy.ruleViolation.requiredCorrection)
  const blocked = await postJson(`${stack.urls.router}/v1/execute`, { ...request, correctionAttempt: 3 })
  assert.equal(blocked.policy.status, 'blocked_by_rule')
}))

test('权限不足必须返回卡片动作，不能进入工具执行', async () => withStack(async (stack) => {
  const result = await postJson(`${stack.urls.router}/v1/execute`, taskRequest({
    tenantId: 'tenant-c', sessionId: 'permission-session', taskId: 'permission-task', permissionGranted: false,
  }))
  assert.equal(result.gateway.status, 'user_action_required')
  assert.equal(result.gateway.requiredAction, 'send_scope_specific_permission_card')
  const tools = await getJson(`${stack.urls.tools}/healthz`)
  assert.equal(tools.store.sideEffects, 0)
}))

test('缺 ACK 不得完成；重试使用同一幂等键不重复副作用', async () => withStack(async (stack) => {
  const base = taskRequest({
    tenantId: 'tenant-d',
    sessionId: 'write-session',
    taskId: 'write-task-1',
    tool: 'lark.calendar',
    action: 'calendar.event.create',
    risk: 'write',
    arguments: { eventId: 'event-1', summary: 'test', start: '09:00', end: '10:00' },
    idempotencyKey: 'calendar-idempotency-1',
    deliveryAck: false,
  })
  const pending = await postJson(`${stack.urls.router}/v1/execute`, base)
  assert.equal(pending.gateway.status, 'rule_violation')
  assert.equal(pending.gateway.ruleViolation.ruleId, 'H-DELIVERY-ACK')
  const retry = await postJson(`${stack.urls.router}/v1/execute`, {
    ...base,
    task: { ...base.task, taskId: 'write-task-2' },
    completionEvidence: { deliveryAck: true },
  })
  assert.equal(retry.gateway.status, 'completed')
  assert.equal(retry.gateway.deduped, true)
  assert.equal(retry.gateway.sideEffectCount, 1)
}))

test('写后回读不一致时 Completion Gate 拒绝成功', async () => withStack(async (stack) => {
  const result = await postJson(`${stack.urls.router}/v1/execute`, taskRequest({
    tenantId: 'tenant-e',
    sessionId: 'mismatch-session',
    taskId: 'mismatch-task',
    tool: 'lark.calendar',
    action: 'calendar.event.create',
    risk: 'write',
    arguments: { eventId: 'event-mismatch', summary: 'test' },
    simulateMismatch: true,
  }))
  assert.equal(result.gateway.status, 'rule_violation')
  assert.equal(result.gateway.ruleViolation.ruleId, 'H-WRITE-READBACK')
}))

test('输出脱敏且不同租户相同幂等键互不影响', async () => withStack(async (stack) => {
  const common = {
    tool: 'lark.calendar',
    action: 'calendar.event.create',
    risk: 'write',
    arguments: { eventId: 'event-redact', summary: 'ou_1234567890abcdef Bearer abcdefghijklmnop' },
    idempotencyKey: 'same-key',
  }
  const first = await postJson(`${stack.urls.router}/v1/execute`, taskRequest({
    ...common, tenantId: 'tenant-f1', sessionId: 'session-f1', taskId: 'task-f1',
  }))
  const second = await postJson(`${stack.urls.router}/v1/execute`, taskRequest({
    ...common, tenantId: 'tenant-f2', sessionId: 'session-f2', taskId: 'task-f2',
  }))
  assert.equal(first.gateway.status, 'completed')
  assert.match(first.gateway.result.summary, /REDACTED/)
  assert.equal(second.gateway.status, 'completed')
  assert.equal(second.gateway.deduped, false)
  const tools = await getJson(`${stack.urls.tools}/healthz`)
  assert.equal(tools.store.tenants, 2)
  assert.equal(tools.store.sideEffects, 2)
}))

test('Fake Tool 不能被绕过 Gateway 直接调用', async () => withStack(async (stack) => {
  await assert.rejects(
    () => postJson(`${stack.urls.tools}/v1/execute`, { intent: { action: 'contact.whoami' } }),
    (error) => error.statusCode === 401 && error.response?.code === 'token_shape',
  )
}))
