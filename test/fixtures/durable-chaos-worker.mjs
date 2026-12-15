import fs from 'node:fs/promises'
import path from 'node:path'

import { createDeliveryOutbox } from '../../lib/delivery-outbox.mjs'
import { createRecoveryPlanner } from '../../lib/recovery-planner.mjs'
import { createRunnerRpc } from '../../lib/runner-rpc.mjs'
import { createSqliteEventStore } from '../../lib/sqlite-event-store.mjs'
import { createTaskSessionLog } from '../../lib/task-session-log.mjs'

const [phase, root] = process.argv.slice(2)
const scope = 'chaos-scope'
const uid = 'chaos-user'
const metaFile = path.join(root, 'meta.json')
const recipientFile = path.join(root, 'recipient.json')
const sideEffectFile = path.join(root, 'side-effect.txt')

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (err) {
    if (err?.code === 'ENOENT') return fallback
    throw err
  }
}

async function writeJson(file, value) {
  const next = `${file}.next`
  await fs.writeFile(next, JSON.stringify(value), { mode: 0o600 })
  await fs.rename(next, file)
}

async function fakeSend(delivery) {
  const ledger = await readJson(recipientFile, { requests: 0, messages: {} })
  ledger.requests += 1
  if (!ledger.messages[delivery.requestUuid]) {
    ledger.messages[delivery.requestUuid] = `message-${Object.keys(ledger.messages).length + 1}`
  }
  await writeJson(recipientFile, ledger)
  return ledger.messages[delivery.requestUuid]
}

const store = await createSqliteEventStore({ file: path.join(root, 'state.sqlite'), required: true })
const taskLog = createTaskSessionLog({ usersRoot: path.join(root, 'users'), eventStore: store })
const outbox = createDeliveryOutbox({
  root: path.join(root, 'outbox'),
  eventStore: store,
  now: () => 1700000000000 + Number(process.argv[4] || 0),
  retryBaseMs: 500,
  retryMaxMs: 500,
})
const planner = createRecoveryPlanner({ taskSessionLog: taskLog, deliveryOutbox: outbox })

if (phase === 'enqueue') {
  const task = await taskLog.accept({ uid, engine: 'grok' })
  const deliveryId = 'delivery-enqueue'
  await outbox.enqueue(scope, {
    deliveryId,
    taskId: task.taskId,
    runId: task.runId,
    engine: 'grok',
    receiveId: 'private-recipient',
    payload: { kind: 'card', title: '完成', body: '隔离验收' },
    terminalEvent: { type: 'task_completed', payload: { durationMs: 1, replyChars: 4 } },
  })
  await writeJson(metaFile, { enqueueTaskId: task.taskId })
} else if (phase === 'replay-enqueue') {
  await planner.recoverDeliveries({ uid, scope, send: fakeSend })
} else if (phase === 'send-then-crash') {
  const task = await taskLog.accept({ uid, engine: 'grok' })
  await outbox.enqueue(scope, {
    deliveryId: 'delivery-send-gap',
    taskId: task.taskId,
    runId: task.runId,
    engine: 'grok',
    receiveId: 'private-recipient',
    payload: { kind: 'card', title: '完成', body: '隔离验收' },
    terminalEvent: { type: 'task_completed', payload: { durationMs: 2, replyChars: 4 } },
  })
  const [delivery] = await outbox.list(scope, { statuses: ['pending'] })
  await outbox.markAttempt(scope, delivery.deliveryId)
  await fakeSend(delivery)
  process.exit(73)
} else if (phase === 'replay-send-gap') {
  await planner.recoverDeliveries({ uid, scope, send: fakeSend })
} else if (phase === 'ack-then-crash') {
  const task = await taskLog.accept({ uid, engine: 'grok' })
  const deliveryId = 'delivery-terminal-gap'
  await outbox.enqueue(scope, {
    deliveryId,
    taskId: task.taskId,
    runId: task.runId,
    engine: 'grok',
    receiveId: 'private-recipient',
    payload: { kind: 'card', title: '完成', body: '隔离验收' },
    terminalEvent: { type: 'task_completed', payload: { durationMs: 3, replyChars: 4 } },
  })
  const delivery = (await outbox.list(scope)).find((item) => item.deliveryId === deliveryId)
  await outbox.markAttempt(scope, deliveryId)
  const messageId = await fakeSend(delivery)
  await outbox.ack(scope, deliveryId, messageId)
  process.exit(74)
} else if (phase === 'reconcile-terminal') {
  await planner.recoverTerminalEvents({ uid, scope })
} else if (phase === 'rate-limit') {
  const task = await taskLog.accept({ uid, engine: 'grok' })
  const deliveryId = 'delivery-rate-limit'
  await outbox.enqueue(scope, {
    deliveryId,
    taskId: task.taskId,
    runId: task.runId,
    engine: 'grok',
    receiveId: 'private-recipient',
    payload: { kind: 'card', title: '完成', body: '隔离验收' },
    terminalEvent: { type: 'task_completed', payload: { durationMs: 4, replyChars: 4 } },
  })
  await outbox.attempt(scope, deliveryId, async () => {
    const error = new Error('429 rate limited')
    error.status = 429
    throw error
  })
} else if (phase === 'replay-rate-limit') {
  await planner.recoverDeliveries({ uid, scope, send: fakeSend })
} else if (phase === 'network-fail') {
  const task = await taskLog.accept({ uid, engine: 'grok' })
  const deliveryId = 'delivery-network'
  await outbox.enqueue(scope, {
    deliveryId,
    taskId: task.taskId,
    runId: task.runId,
    engine: 'grok',
    receiveId: 'private-recipient',
    payload: { kind: 'card', title: '完成', body: '隔离验收' },
    terminalEvent: { type: 'task_completed', payload: { durationMs: 5, replyChars: 4 } },
  })
  await outbox.attempt(scope, deliveryId, async () => {
    const error = new Error('socket disconnected')
    error.code = 'ECONNRESET'
    throw error
  })
} else if (phase === 'replay-network') {
  await planner.recoverDeliveries({ uid, scope, send: fakeSend })
} else if (phase === 'rpc-side-effect-crash') {
  const worker = {
    async execute() {
      await fs.appendFile(sideEffectFile, 'applied\n')
      process.exit(75)
    },
  }
  const rpc = createRunnerRpc({ root: path.join(root, 'rpc'), eventStore: store, worker })
  await rpc.call(scope, { requestId: 'rpc-side-effect', taskId: 'rpc-task', method: 'runText', args: { prompt: 'private' } })
} else if (phase === 'rpc-retry') {
  const worker = {
    async execute() {
      await fs.appendFile(sideEffectFile, 'applied-again\n')
      return 'unexpected'
    },
  }
  const rpc = createRunnerRpc({ root: path.join(root, 'rpc'), eventStore: store, worker })
  try {
    await rpc.call(scope, { requestId: 'rpc-side-effect', taskId: 'rpc-task', method: 'runText', args: { prompt: 'private' } })
    process.exitCode = 90
  } catch (err) {
    if (err?.code !== 'RUNNER_RPC_ORPHANED') throw err
  }
} else if (phase === 'inspect') {
  const deliveries = await outbox.list(scope)
  const events = await taskLog.read(uid)
  const ledger = await readJson(recipientFile, { requests: 0, messages: {} })
  const sideEffects = await fs.readFile(sideEffectFile, 'utf8').catch(() => '')
  process.stdout.write(JSON.stringify({
    deliveries: deliveries.map((item) => ({
      deliveryId: item.deliveryId,
      status: item.status,
      attempts: item.attempts,
      requestUuid: item.requestUuid,
    })),
    events: events.map((item) => ({ taskId: item.taskId, type: item.type })),
    recipient: { requests: ledger.requests, uniqueMessages: Object.keys(ledger.messages).length },
    sideEffects: sideEffects.trim().split('\n').filter(Boolean),
  }))
} else {
  throw new Error(`unknown chaos phase: ${phase}`)
}

store.close()
