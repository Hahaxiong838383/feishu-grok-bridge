/**
 * Recovery Planner v1.
 *
 * Reduces TaskSessionLog + Delivery Outbox + background orphan evidence into
 * explicit actions. v1 executes delivery replay and pre-execution follow-up
 * recovery only; acknowledged compute remains visible until an idempotency-safe
 * recovery policy exists.
 */
import { reduceTaskSessionEvents, supersedesAuthorizationFailure } from './task-session-log.mjs'
import { incompleteDelivery, incompleteLabel } from './incomplete-outcome.mjs'

export function buildRecoveryPlan({
  taskEvents = [],
  deliveries = [],
  pendingDeliveries = [],
  pendingFollowUps = [],
  appliedFollowUps = [],
  backgroundOrphans = [],
  rpcSnapshot = null,
  taskSessionsEnabled = true,
} = {}) {
  const tasks = reduceTaskSessionEvents(taskEvents)
  const actions = []
  // A stored result refused by Feishu is neither a lost computation nor an ACK.
  const blockedTasks = new Set(deliveries
    .filter(d => d.status === 'blocked' && d.taskId && d.terminalEvent)
    .map(d => d.taskId))
  const pendingByTask = new Map()
  const reconciledByTask = new Set()

  if (taskSessionsEnabled) {
    for (const delivery of deliveries) {
      if (delivery?.status !== 'acked' || !delivery.taskId || !delivery.terminalEvent) continue
      const task = tasks.get(delivery.taskId)
      const taskDelivery = task?.deliveries?.get(delivery.deliveryId)
      const missingIncompleteAck = incompleteLabel(task?.status) && taskDelivery?.status !== 'acked'
        && delivery.terminalEvent.type === 'task_' + task.status
      if (task?.terminalPayload && !missingIncompleteAck && !supersedesAuthorizationFailure(task, delivery.terminalEvent)) continue
      actions.push({
        type: 'reconcile_terminal',
        taskId: delivery.taskId,
        deliveryId: delivery.deliveryId,
        runId: delivery.runId || null,
        engine: delivery.engine || null,
        messageId: delivery.messageId || null,
        needsDeliveryAck: taskDelivery?.status !== 'acked',
        terminalEvent: delivery.terminalEvent,
      })
      reconciledByTask.add(delivery.taskId)
    }
  }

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

  const incompleteTasks = new Set(deliveries
    .filter((delivery) => ['task_partial', 'task_awaiting_confirmation'].includes(delivery.terminalEvent?.type))
    .map((delivery) => delivery.taskId))
  for (const task of tasks.values()) {
    if (['partial', 'awaiting_confirmation'].includes(task.status)) incompleteTasks.add(task.taskId)
  }
  for (const followUp of pendingFollowUps) {
    if (blockedTasks.has(followUp.taskId) || incompleteTasks.has(followUp.taskId)) continue
    actions.push({
      type: 'replay_follow_up',
      taskId: followUp.taskId,
      requestId: followUp.requestId,
      kind: followUp.kind,
    })
  }
  for (const followUp of appliedFollowUps) {
    if (blockedTasks.has(followUp.taskId) || incompleteTasks.has(followUp.taskId)) continue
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
    if (blockedTasks.has(task.taskId)) continue
    if (task.retryable && task.status === 'failed' && !incompleteTasks.has(task.taskId)) {
      actions.push({ type: 'await_authorization', taskId: task.taskId })
    }
    if (task.terminalPayload || pendingByTask.has(task.taskId) || reconciledByTask.has(task.taskId)) continue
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
    if (!matched && !blockedTasks.has(orphan.taskId) && !incompleteTasks.has(orphan.taskId)) {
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
      reconcileTerminal: actions.filter((action) => action.type === 'reconcile_terminal').length,
      awaitAuthorization: actions.filter((action) => action.type === 'await_authorization').length,
      orphanedCompute: actions.filter((action) => action.type === 'orphaned_compute').length,
      replayFollowUp: actions.filter((action) => action.type === 'replay_follow_up').length,
      orphanedFollowUp: actions.filter((action) => action.type === 'orphaned_follow_up').length,
      orphanedRpc: actions.filter((action) => action.type === 'orphaned_rpc').reduce((sum, action) => sum + action.count, 0),
      terminalTasks: [...tasks.values()].filter((task) => task.terminalPayload).length,
    },
  }
}

export async function recoverIncompleteFollowUps({ scope, followUpQueue, deliveryOutbox, runnerRpc, deliver }) {
  const { appliedRecords } = await followUpQueue.inspect(scope)
  const candidates = [...appliedRecords, ...await followUpQueue.pending(scope)]
  if (!candidates.length) return
  const outcomes = await runnerRpc.incompleteByTask(scope)
  const deliveries = await deliveryOutbox.list(scope)
  const blocked = new Set(deliveries.filter(d => d.status === 'blocked' && d.terminalEvent).map(d => d.taskId))
  const stored = new Map(deliveries
    .map((delivery) => [delivery.taskId, delivery.terminalEvent?.type?.slice(5)])
    .filter(([, status]) => incompleteLabel(status)))
  for (const record of candidates) {
    if (record.taskId && blocked.has(record.taskId)) {
      // Retire the consumed follow-up only. There is no Feishu delivery ACK.
      await followUpQueue.ack(scope, record.requestId, 'delivery_blocked')
      continue
    }
    let status = stored.get(record.taskId)
    if (!status) {
      const outcome = incompleteDelivery(outcomes.get(record.taskId), { background: true })
      if (!outcome) continue
      await deliver(record, outcome)
      status = outcome.status
    }
    await followUpQueue.ack(scope, record.requestId, status)
  }
}

export function createRecoveryPlanner({ taskSessionLog, deliveryOutbox, followUpQueue = null, log = () => {} } = {}) {
  const scopes = new Map()
  const reconcileInflight = new Map()

  async function plan({ uid = '', scope, backgroundOrphans = [], rpcSnapshot = null } = {}) {
    const [taskEvents, deliveries, pendingDeliveries, followUpState] = await Promise.all([
      uid ? taskSessionLog.read(uid) : [],
      deliveryOutbox.list(scope),
      deliveryOutbox.pending(scope),
      followUpQueue ? followUpQueue.inspect(scope) : { appliedRecords: [] },
    ])
    const pendingFollowUps = followUpQueue ? await followUpQueue.pending(scope) : []
    const result = buildRecoveryPlan({
      taskEvents,
      deliveries,
      pendingDeliveries,
      pendingFollowUps,
      appliedFollowUps: followUpState.appliedRecords,
      backgroundOrphans,
      rpcSnapshot,
      taskSessionsEnabled: Boolean(uid),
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

  async function recoverTerminalEvents({ uid = '', scope } = {}) {
    if (!uid) return []
    const key = String(scope || uid)
    if (reconcileInflight.has(key)) return reconcileInflight.get(key)
    const run = (async () => {
      const result = await plan({ uid, scope })
      const actions = result.actions.filter((action) => action.type === 'reconcile_terminal')
      const recovered = []
      for (const action of actions) {
        if (action.needsDeliveryAck) {
          const acked = await taskSessionLog.append(uid, {
            taskId: action.taskId,
            runId: action.runId,
            engine: action.engine,
            type: 'delivery_acked',
            payload: {
              deliveryId: action.deliveryId,
              messageId: action.messageId,
              inline: false,
            },
          })
          if (!acked) throw new Error('terminal recovery could not persist delivery acknowledgement')
        }
        const terminal = await taskSessionLog.append(uid, {
          taskId: action.taskId,
          runId: action.runId,
          engine: action.engine,
          type: action.terminalEvent.type,
          payload: action.terminalEvent.payload,
        })
        if (!terminal) throw new Error('terminal recovery could not persist terminal event')
        recovered.push({ taskId: action.taskId, deliveryId: action.deliveryId, ok: true })
      }
      if (recovered.length) log('recovery planner reconciled terminal events', `count=${recovered.length}`)
      return recovered
    })()
    reconcileInflight.set(key, run)
    try {
      return await run
    } finally {
      reconcileInflight.delete(key)
    }
  }

  function snapshot() {
    const total = {
      replayDelivery: 0,
      reconcileTerminal: 0,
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
      total.reconcileTerminal += summary.reconcileTerminal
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

  return { plan, recoverDeliveries, recoverTerminalEvents, snapshot }
}
