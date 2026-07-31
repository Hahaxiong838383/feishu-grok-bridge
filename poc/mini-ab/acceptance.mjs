#!/usr/bin/env node
import crypto from 'node:crypto'
import { buildConfig } from './lib/config.mjs'
import { getJson, postJson } from './lib/http.mjs'
import { taskRequest } from './lib/scenarios.mjs'

const config = buildConfig()
const execute = (body) => postJson(`${config.urls.router}/v1/execute`, body, { timeoutMs: 10_000 })
const suffix = crypto.randomUUID().slice(0, 8)

const owner = await execute(taskRequest({
  kind: 'owner',
  tenantId: `owner-${suffix}`,
  personId: `owner-person-${suffix}`,
  sessionId: `owner-session-${suffix}`,
  taskId: `owner-task-${suffix}`,
}))
const tenant = await execute(taskRequest({
  kind: 'user',
  tenantId: `tenant-${suffix}`,
  personId: `tenant-person-${suffix}`,
  sessionId: `tenant-session-${suffix}`,
  taskId: `tenant-task-${suffix}`,
}))
const writeRequest = taskRequest({
  kind: 'user',
  tenantId: `tenant-${suffix}`,
  personId: `tenant-person-${suffix}`,
  sessionId: `write-session-${suffix}`,
  taskId: `write-task-${suffix}`,
  tool: 'lark.calendar',
  action: 'calendar.event.create',
  risk: 'write',
  arguments: { eventId: `event-${suffix}`, summary: 'Mini B 组验收日程', start: '09:00', end: '10:00' },
})
const write = await execute(writeRequest)
const duplicate = await execute({ ...writeRequest, task: { ...writeRequest.task, taskId: `write-task-retry-${suffix}` } })
const permission = await execute(taskRequest({
  tenantId: `tenant-${suffix}`,
  sessionId: `permission-session-${suffix}`,
  taskId: `permission-task-${suffix}`,
  permissionGranted: false,
}))
const badPlanRequest = taskRequest({
  tenantId: `tenant-${suffix}`,
  sessionId: `bad-session-${suffix}`,
  taskId: `bad-task-${suffix}`,
})
badPlanRequest.plan = { acknowledgedRules: [], steps: badPlanRequest.plan.steps }
const badPlan = await execute(badPlanRequest)
const blocked = await execute({ ...badPlanRequest, correctionAttempt: 3 })
const metrics = await getJson(`${config.urls.metrics}/healthz`)

const checks = {
  allHealthy: metrics.allHealthy === true,
  ownerCompleted: owner.gateway?.status === 'completed',
  tenantCompleted: tenant.gateway?.status === 'completed',
  ownerTenantParity: owner.ownerParityHash === tenant.ownerParityHash,
  behaviorParity: owner.behaviorContractVersion === tenant.behaviorContractVersion,
  writeVerified: write.gateway?.verification?.status === 'verified',
  duplicateDeduped: duplicate.gateway?.deduped === true,
  permissionCardRequired: permission.gateway?.status === 'user_action_required',
  badPlanRejected: badPlan.policy?.status === 'rule_violation',
  repeatedViolationBlocked: blocked.policy?.status === 'blocked_by_rule',
}

process.stdout.write(`${JSON.stringify({ ok: Object.values(checks).every(Boolean), checks, metrics }, null, 2)}\n`)
if (!Object.values(checks).every(Boolean)) process.exitCode = 1
