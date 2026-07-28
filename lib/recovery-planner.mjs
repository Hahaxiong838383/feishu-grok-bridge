/**
 * Recovery Planner v1.
 *
 * Reduces TaskSessionLog + Delivery Outbox + background orphan evidence into
 * explicit actions. v1 executes delivery replay and pre-execution follow-up
 * recovery only; acknowledged compute remains visible until an idempotency-safe
 * recovery policy exists.
 */
import { reduceTaskSessionEvents } from './task-session-log.mjs'

const TERMINAL = new Set(['completed', 'failed', 'cancelled'])

export function buildRecoveryPlan({
  taskEvents = [],
  pendingDeliveries = [],
  pendingFollowUps = [],
  appliedFollowUps = [],
  backgroundOrphans = [],
  rpcSnapshot = null,
} = {}) {
  const tasks = reduceTaskSessionEvents(taskEvents)
  const actions = []
  const pendingByTask = new Map()

  for (const delivery of pendingDeliveries) {
    actions.push({
      type: 'replay_delivery',
      taskId: delivery.taskId,
      deliveryId: delivery.deliveryId,
    })
    const list = pendingByTask.get(delivery.taskId) || []
    list.push(delivery.deliveryId)
    pendingByTask.set(delivery.taskId, list)
  }

  for (const followUp of pendingFollowUps) {
    actions.push({
      type: 'replay_follow_up',
      taskId: followUp.taskId,
      requestId: followUp.requestId,
      kind: followUp.kind,
    })
  }
  for (const followUp of appliedFollowUps) {
    actions.push({
      type: 'orphaned_follow_up',
      taskId: followUp.taskId,
      requestId: followUp.requestId,
      runnerTaskId: followUp.runnerTaskId || null,
      kind: followUp.kind,
    })
  }
  if (Number(rpcSnapshot?.orphaned || 0) > 0) {
    actions.push({ type: 'orphaned_rpc', count: Number(rpcSnapshot.orphaned) })
  }

  const orphanHandles = new Map(
    backgroundOrphans
      .filter((orphan) => orphan?.handle)
      .map((orphan) => [String(orphan.handle), orphan]),
  )

  for (const task of tasks.values()) {
    if (task.retryable && task.status === 'failed') {
      actions.push({ type: 'await_authorization', taskId: task.taskId })
    }
    if (TERMINAL.has(task.status) || pendingByTask.has(task.taskId)) continue
    const orphan = task.backgroundHandle ? orphanHandles.get(String(task.backgroundHandle)) : null
    actions.push({
      type: 'orphaned_compute',
      taskId: task.taskId,
      backgroundHandle: task.backgroundHandle,
      chatId: orphan?.chatId || null,
      status: task.status,
    })
  }

  for (const orphan of backgroundOrphans) {
    const matched = [...tasks.values()].some(
      (task) => task.backgroundHandle && String(task.backgroundHandle) === String(orphan.handle),
    )
    if (!matched) {
      actions.push({
        type: 'orphaned_compute',
        taskId: null,
        backgroundHandle: String(orphan.handle || ''),
        chatId: orphan.chatId || null,
        status: 'background',
      })
    }
  }

  return {
    actions,
    summary: {
      replayDelivery: actions.filter((action) => action.type === 'replay_delivery').length,
      awaitAuthorization: actions.filter((action) => action.type === 'await_authorization').length,
      orphanedCompute: actions.filter((action) => action.type === 'orphaned_compute').length,
      replayFollowUp: actions.filter((action) => action.type === 'replay_follow_up').length,
      orphanedFollowUp: actions.filter((action) => action.type === 'orphaned_follow_up').length,
      orphanedRpc: actions.filter((action) => action.type === 'orphaned_rpc').reduce((sum, action) => sum + action.count, 0),
      terminalTasks: [...tasks.values()].filter((task) => TERMINAL.has(task.status)).length,
    },
  }
}

export function createRecoveryPlanner({ taskSessionLog, deliveryOutbox, followUpQueue = null, log = () => {} } = {}) {
  const scopes = new Map()

  async function plan({ uid = '', scope, backgroundOrphans = [], rpcSnapshot = null } = {}) {
    const [taskEvents, pendingDeliveries, followUpState] = await Promise.all([
      uid ? taskSessionLog.read(uid) : [],
      deliveryOutbox.pending(scope),
      followUpQueue ? followUpQueue.inspect(scope) : { appliedRecords: [] },
    ])
    const pendingFollowUps = followUpQueue ? await followUpQueue.pending(scope) : []
    const result = buildRecoveryPlan({
      taskEvents,
      pendingDeliveries,
      pendingFollowUps,
      appliedFollowUps: followUpState.appliedRecords,
      backgroundOrphans,
      rpcSnapshot,
    })
    scopes.set(String(scope || uid || 'anonymous'), {
      ...result.summary,
      lastPlannedAt: new Date().toISOString(),
    })
    return result
  }

  async function recoverDeliveries({ uid = '', scope, send } = {}) {
    const results = await deliveryOutbox.replay(scope, send, {
      onAck: async (delivery) => {
        if (uid) {
          await taskSessionLog.append(uid, {
            taskId: delivery.taskId,
            runId: delivery.runId,
            engine: delivery.engine,
            type: 'delivery_acked',
            payload: {
              deliveryId: delivery.deliveryId,
              messageId: delivery.messageId,
              inline: false,
            },
          })
          if (delivery.terminalEvent) {
            await taskSessionLog.append(uid, {
              taskId: delivery.taskId,
              runId: delivery.runId,
              engine: delivery.engine,
              type: delivery.terminalEvent.type,
              payload: delivery.terminalEvent.payload,
            })
          }
        }
      },
    })
    const delivered = results.filter((result) => result.ok).length
    if (delivered) log('recovery planner delivered', `count=${delivered}`)
    return results
  }

  function snapshot() {
    const total = {
      replayDelivery: 0,
      awaitAuthorization: 0,
      orphanedCompute: 0,
      replayFollowUp: 0,
      orphanedFollowUp: 0,
      orphanedRpc: 0,
      terminalTasks: 0,
      scopes: scopes.size,
      lastPlannedAt: null,
    }
    for (const summary of scopes.values()) {
      total.replayDelivery += summary.replayDelivery
      total.awaitAuthorization += summary.awaitAuthorization
      total.orphanedCompute += summary.orphanedCompute
      total.replayFollowUp += summary.replayFollowUp
      total.orphanedFollowUp += summary.orphanedFollowUp
      total.orphanedRpc += summary.orphanedRpc
      total.terminalTasks += summary.terminalTasks
      if (!total.lastPlannedAt || summary.lastPlannedAt > total.lastPlannedAt) {
        total.lastPlannedAt = summary.lastPlannedAt
      }
    }
    return total
  }

  return { plan, recoverDeliveries, snapshot }
}
