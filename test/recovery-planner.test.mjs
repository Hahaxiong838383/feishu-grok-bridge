import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createDeliveryOutbox } from '../lib/delivery-outbox.mjs'
import { createRecoveryPlanner, buildRecoveryPlan } from '../lib/recovery-planner.mjs'
import { createTaskSessionLog } from '../lib/task-session-log.mjs'

async function tempRoot(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

function event(seq, taskId, type, payload = {}) {
  return { v: 1, seq, taskId, runId: `run-${taskId}`, engine: 'kimi', type, ts: new Date().toISOString(), payload }
}

test('planner 分类 pending delivery、待授权、孤儿与 terminal', () => {
  const plan = buildRecoveryPlan({
    taskEvents: [
      event(1, 't1', 'task_accepted'),
      event(2, 't1', 'background_yielded', { handle: 'bg1' }),
      event(3, 't2', 'task_accepted'),
      event(4, 't2', 'task_failed', { retryable: true }),
      event(5, 't3', 'task_accepted'),
      event(6, 't3', 'task_completed'),
      event(7, 't4', 'task_accepted'),
    ],
    pendingDeliveries: [{ taskId: 't4', deliveryId: 'd4' }],
    backgroundOrphans: [{ handle: 'bg1', chatId: 'chat-1' }],
  })
  assert.deepEqual(plan.summary, {
    replayDelivery: 1,
    reconcileTerminal: 0,
    awaitAuthorization: 1,
    orphanedCompute: 1,
    replayFollowUp: 0,
    orphanedFollowUp: 0,
    orphanedRpc: 0,
    terminalTasks: 2,
  })
  assert.ok(plan.actions.some((action) => action.type === 'replay_delivery' && action.deliveryId === 'd4'))
  assert.ok(plan.actions.some((action) => action.type === 'await_authorization' && action.taskId === 't2'))
  assert.ok(plan.actions.some((action) => action.type === 'orphaned_compute' && action.chatId === 'chat-1'))
})

test('planner 识别 ACK 已落盘但 terminal event 缺失的安全补记', () => {
  const plan = buildRecoveryPlan({
    taskEvents: [event(1, 't1', 'task_accepted')],
    deliveries: [{
      deliveryId: 'd1',
      taskId: 't1',
      status: 'acked',
      messageId: 'm1',
      terminalEvent: { type: 'task_completed', payload: { durationMs: 12, replyChars: 3 } },
    }],
  })
  assert.equal(plan.summary.reconcileTerminal, 1)
  assert.ok(plan.actions.some((action) => action.type === 'reconcile_terminal' && action.needsDeliveryAck))
  assert.equal(plan.summary.orphanedCompute, 0)
})

test('owner 未启用 TaskSessionLog 时不产生无法收敛的 terminal 补记', () => {
  const plan = buildRecoveryPlan({
    taskSessionsEnabled: false,
    deliveries: [{
      deliveryId: 'd-owner',
      taskId: 't-owner',
      status: 'acked',
      messageId: 'm-owner',
      terminalEvent: { type: 'task_completed', payload: { durationMs: 12, replyChars: 3 } },
    }],
  })
  assert.equal(plan.summary.reconcileTerminal, 0)
  assert.equal(plan.actions.length, 0)
})

test('planner 纳入 durable follow-up 与 orphaned RPC', () => {
  const plan = buildRecoveryPlan({
    pendingFollowUps: [{ requestId: 'r1', taskId: 't1', kind: 'follow_up' }],
    appliedFollowUps: [{ requestId: 'r2', taskId: 't2', runnerTaskId: 'runner-2', kind: 'steer' }],
    rpcSnapshot: { orphaned: 2 },
  })
  assert.equal(plan.summary.replayFollowUp, 1)
  assert.equal(plan.summary.reconcileTerminal, 0)
  assert.equal(plan.summary.orphanedFollowUp, 1)
  assert.equal(plan.summary.orphanedRpc, 2)
  assert.ok(plan.actions.some((action) => action.type === 'replay_follow_up'))
  assert.ok(plan.actions.some((action) => action.type === 'orphaned_follow_up'))
  assert.ok(plan.actions.some((action) => action.type === 'orphaned_rpc'))
})

test('recoverDeliveries 发送后写 delivery_acked 与 terminal event', async () => {
  const usersRoot = await tempRoot('h-recovery-users-')
  const outboxRoot = await tempRoot('h-recovery-outbox-')
  const taskSessionLog = createTaskSessionLog({ usersRoot })
  const task = await taskSessionLog.accept({ uid: 'u1', engine: 'grok' })
  const deliveryOutbox = createDeliveryOutbox({ root: outboxRoot })
  await deliveryOutbox.enqueue('scope', {
    deliveryId: 'd1',
    taskId: task.taskId,
    runId: task.runId,
    engine: 'grok',
    receiveId: 'chat-1',
    payload: { kind: 'card', title: '完成', body: '正文' },
    terminalEvent: { type: 'task_completed', payload: { durationMs: 10, replyChars: 2 } },
  })
  const planner = createRecoveryPlanner({ taskSessionLog, deliveryOutbox })
  const result = await planner.recoverDeliveries({
    uid: 'u1',
    scope: 'scope',
    send: async () => 'message-1',
  })
  assert.equal(result[0].ok, true)
  const events = await taskSessionLog.read('u1')
  assert.equal(events.at(-2).type, 'delivery_acked')
  assert.equal(events.at(-1).type, 'task_completed')
  assert.equal(planner.snapshot().lastPlannedAt, null)
})

test('recoverTerminalEvents 幂等补齐 delivery_acked 与 task_completed，不重发消息', async () => {
  const usersRoot = await tempRoot('h-recovery-terminal-users-')
  const outboxRoot = await tempRoot('h-recovery-terminal-outbox-')
  const taskSessionLog = createTaskSessionLog({ usersRoot })
  const task = await taskSessionLog.accept({ uid: 'u1', engine: 'grok' })
  const deliveryOutbox = createDeliveryOutbox({ root: outboxRoot })
  await deliveryOutbox.enqueue('scope', {
    deliveryId: 'd1',
    taskId: task.taskId,
    runId: task.runId,
    engine: 'grok',
    receiveId: 'chat-1',
    payload: { kind: 'card', title: '完成', body: '正文' },
    terminalEvent: { type: 'task_completed', payload: { durationMs: 10, replyChars: 2 } },
  })
  await deliveryOutbox.ack('scope', 'd1', 'message-1')
  const planner = createRecoveryPlanner({ taskSessionLog, deliveryOutbox })
  assert.equal((await planner.recoverTerminalEvents({ uid: 'u1', scope: 'scope' })).length, 1)
  assert.equal((await planner.recoverTerminalEvents({ uid: 'u1', scope: 'scope' })).length, 0)
  const events = await taskSessionLog.read('u1')
  assert.equal(events.filter((item) => item.type === 'delivery_acked').length, 1)
  assert.equal(events.filter((item) => item.type === 'task_completed').length, 1)
})

test('明确拒收的回执无须重算或重投，不能补记为已送达', () => {
  const plan = buildRecoveryPlan({
    taskEvents: [event(1, 't1', 'task_accepted'), event(2, 't2', 'task_accepted')],
    appliedFollowUps: [{taskId:'t1', requestId:'r1'}],
    deliveries: [{status:'blocked', taskId:'t1', deliveryId:'d1', terminalEvent:{type:'task_completed'}}],
  })
  assert.deepEqual(plan.actions.map(a => [a.type,a.taskId]), [['orphaned_compute','t2']])
  assert.equal(plan.summary.terminalTasks, 0)
})

test('拒收状态写盘后进程退出，启动恢复只结清对应跟进任务，不再次生成结果', async () => {
  const { recoverIncompleteFollowUps } = await import('../lib/recovery-planner.mjs')
  const acks = []
  await recoverIncompleteFollowUps({
    scope:'owner',
    followUpQueue:{
      inspect:async () => ({appliedRecords:[{taskId:'t1',requestId:'r1'}]}),
      pending:async () => [{taskId:'other',requestId:'r2'}],
      ack:async (...args) => acks.push(args),
    },
    runnerRpc:{incompleteByTask:async () => new Map()},
    deliveryOutbox:{list:async () => [{taskId:'t1',status:'blocked',terminalEvent:{type:'task_completed'}}]},
    deliver:async () => assert.fail('unexpected redelivery'),
  })
  assert.deepEqual(acks, [['owner','r1','delivery_blocked']])
})
