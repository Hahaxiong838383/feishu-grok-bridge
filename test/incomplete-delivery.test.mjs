import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRunnerAdapter } from '../lib/runner-adapter.mjs'
import { createRunnerRpc, createRunnerRpcWorker } from '../lib/runner-rpc.mjs'
import { createRunnerWorkerServer, createRunnerWorkerClient } from '../lib/runner-worker-ipc.mjs'
import { createDeliveryOutbox } from '../lib/delivery-outbox.mjs'
import { createRecoveryPlanner, recoverIncompleteFollowUps } from '../lib/recovery-planner.mjs'
import { createTaskSessionLog, reduceTaskSessionEvents } from '../lib/task-session-log.mjs'
import { createDurableFollowUpQueue } from '../lib/durable-follow-up.mjs'
import { createSqliteEventStore } from '../lib/sqlite-event-store.mjs'
import { incompleteDelivery } from '../lib/incomplete-outcome.mjs'
import { createBackgroundRegistry } from '../lib/background-tasks.mjs'
import { buildBgTasksPanel } from '../lib/feishu-card.mjs'
import { deliverIncompleteCard } from '../lib/task-delivery.mjs'
import { createStreamCard } from '../lib/stream-card.mjs'
import { createFeishuSender } from '../lib/feishu-send.mjs'
import { createScheduler } from '../lib/schedule-runner.mjs'

const cases = [
  ['GROK_PARTIAL', 'partial', 'continue_exhausted', '任务未完成'],
  ['H_AWAITING_CONFIRMATION', 'awaiting_confirmation', 'termination_unknown', '结果待确认'],
]

async function temporaryRoot(context) {
  const root = await fs.mkdtemp('/tmp/h-incomplete-')
  context.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}

for (const [code, status, incompleteReason, label] of cases) {
  test(status + ': 双向 IPC、RPC 重放、补发与 ACK 后恢复均不再派发', async (context) => {
    const root = await temporaryRoot(context)
    const socketPath = path.join(root, 'ipc.sock')
    const scope = 'app:alice'
    const uid = 'alice'
    const taskId = 'task'
    const request = { requestId: 'rpc', taskId, args: { prompt: '一次任务', options: { runnerTaskId: taskId } } }
    const fields = { code, incompleteReason, partialOutput: '第一部分', retryable: true }
    if (code === 'H_AWAITING_CONFIRMATION') Object.assign(fields, { uncertainOutcome: true, terminationState: 'unknown' })
    let calls = 0
    let callbackCalls = 0
    const adapter = createRunnerAdapter({ runner: { async run(_prompt, options) {
      calls++
      if (code === 'H_AWAITING_CONFIRMATION') {
        await options.onUserActionRequired({ kind: 'confirmation' })
        assert.fail('同步 callback 错误应跨 IPC 返回')
      }
      throw Object.assign(new Error('not finished'), fields)
    } } })
    const server = await createRunnerWorkerServer({ socketPath, createAppExecutor: () => createRunnerRpcWorker({ adapter }) })
    const client = createRunnerWorkerClient({ socketPath })
    const store = await createSqliteEventStore({ file: path.join(root, 'state.sqlite'), required: true })
    try {
      await client.registerApp('bot', {})
      const worker = client.forApp('bot')
      const rpc = () => createRunnerRpc({ root: path.join(root, 'rpc'), eventStore: store, worker })
      const log = () => createTaskSessionLog({ usersRoot: path.join(root, 'users'), eventStore: store })
      const outbox = () => createDeliveryOutbox({ root: path.join(root, 'outbox'), eventStore: store })
      const queue = () => createDurableFollowUpQueue({ root: path.join(root, 'follow'), eventStore: store })
      const journal = await log().accept({ uid, taskId, engine: 'grok' })
      const followUp = { taskId, requestId: 'follow', prompt: '一次任务', receiveId: 'chat' }
      await queue().enqueue(scope, followUp)
      await queue().markApplied(scope, followUp.requestId, taskId)

      function verify(error) {
        for (const field of ['code', 'incompleteReason', 'partialOutput']) assert.equal(error[field], fields[field])
        assert.equal(error.status, status)
        assert.equal(error.retryable, false)
        if (fields.uncertainOutcome) assert.equal(error.uncertainOutcome, true)
        return true
      }
      await assert.rejects(rpc().call(scope, request, { volatileArgs: {
        prompt: request.args.prompt, options: { runnerTaskId: taskId, onUserActionRequired() {
          callbackCalls++
          throw Object.assign(new Error('confirm first'), fields)
        } },
      } }), verify)
      assert.equal(adapter.lifecycle(taskId).status, status)
      assert.equal((await worker.execute('status', { taskId })).status, status)
      assert.equal(worker.snapshot().counts[status], 1)
      assert.equal(worker.snapshot().counts.completed, 0)
      assert.equal(callbackCalls, code === 'H_AWAITING_CONFIRMATION' ? 1 : 0)
      await assert.rejects(rpc().call(scope, request), verify)
      assert.deepEqual(await rpc().orphans(scope), [])
      assert.deepEqual(await rpc().recover(scope), [])

      let enqueued = 0
      async function recover() {
        await recoverIncompleteFollowUps({
          scope, deliveryOutbox: outbox(), followUpQueue: queue(), runnerRpc: rpc(),
          async deliver(record, outcome) {
            enqueued++
            await outbox().enqueue(scope, {
              taskId, runId: journal.runId, deliveryId: 'receipt', receiveId: record.receiveId,
              payload: outcome.card, terminalEvent: outcome.terminalEvent,
            })
          },
        })
      }
      await recover()
      await recover()
      assert.equal(enqueued, 1)
      assert.equal((await queue().inspect(scope)).acked, 1)
      const planner = () => createRecoveryPlanner({ taskSessionLog: log(), deliveryOutbox: outbox(), followUpQueue: queue() })
      assert.deepEqual((await planner().plan({ uid, scope })).actions.map(action => action.type), ['replay_delivery'])
      let sends = 0
      const send = async delivery => {
        sends++
        assert.match(delivery.payload.title, new RegExp(label))
        assert.equal(delivery.payload.template, 'orange')
        assert.match(delivery.payload.body, /第一部分/)
        return 'om_receipt'
      }
      if (status === 'partial') {
        assert.equal((await outbox().attempt(scope, 'receipt', send)).ok, true)
        await planner().recoverTerminalEvents({ uid, scope })
      } else {
        await planner().recoverDeliveries({ uid, scope, send })
      }
      await planner().recoverDeliveries({ uid, scope, send })
      await planner().recoverTerminalEvents({ uid, scope })
      await journal.event('task_completed', {})
      await journal.event('background_yielded', { handle: 'late' })
      const events = await log().read(uid)
      const task = reduceTaskSessionEvents(events).get(taskId)
      assert.equal(task.status, status)
      assert.equal(task.terminalPayload.incompleteReason, incompleteReason)
      assert.equal(task.deliveries.get('receipt').status, 'acked')
      assert.equal(events.filter(event => event.type === 'task_completed').length, 0)
      assert.deepEqual((await planner().plan({ uid, scope })).actions, [])
      assert.equal(sends, 1)
      assert.equal(calls, 1)
    } finally {
      await client.close()
      await server.close()
      store.close()
    }
  })

  test(status + ': 实际流式卡、后台新消息、任务面板重启回读', async (context) => {
    const root = await temporaryRoot(context)
    await fs.mkdir(path.join(root, 'alice'))
    const chatId = 'chat'
    const updates = []
    const messages = []
    const client = {
      cardkit: { v1: { card: {
        create: async () => ({ code: 0, data: { card_id: 'card' } }),
        update: async request => { updates.push(JSON.parse(request.data.card.data)); return { code: 0 } },
      } } },
      im: { message: { create: async request => {
        messages.push(JSON.parse(request.data.content))
        return { code: 0, data: { message_id: 'om_' + messages.length } }
      } } },
    }
    const sender = createFeishuSender()
    const registry = createBackgroundRegistry({ usersRoot: root })
    const handle = await registry.register({ uid: 'alice', chatId, taskId: 'task' })
    const outcome = incompleteDelivery({ code, incompleteReason, partialOutput: '片段' })
    for (const backgroundHandle of [null, handle]) {
      const streamCard = createStreamCard({ client, chatId })
      assert.equal(await streamCard.start(), true)
      const receipt = await deliverIncompleteCard({ receiveId: chatId, payload: outcome.card }, {
        streaming: true, streamCard, backgroundHandle, sendStored: delivery => sender.sendStoredDelivery(client, delivery),
      })
      assert.equal(receipt.deliveredInline, !backgroundHandle)
      assert.match(updates.at(-1).header.title.content, new RegExp(label))
      assert.equal(updates.at(-1).header.template, 'orange')
    }
    assert.equal(messages.length, 3)
    assert.equal(messages.at(-1).header.template, 'orange')
    assert.match(JSON.stringify(messages.at(-1)), /片段/)
    registry.recordResult(handle, { status, reply: outcome.card.body })
    await registry.end(handle)
    const restored = createBackgroundRegistry({ usersRoot: root })
    assert.deepEqual(await restored.recoverOrphans('alice'), [])
    assert.equal(restored.get(handle).status, status)
    assert.equal(restored.get(handle).result.ok, false)
    assert.match(JSON.stringify(buildBgTasksPanel(restored.listByChat(chatId))), new RegExp(label))
  })
}

test('发送失败只退避重发；已知终态且 ACK 补记缺失不会挂成孤儿', async (context) => {
  const root = await temporaryRoot(context)
  let now = Date.now()
  const scope = 'app:u'
  const uid = 'u'
  const log = createTaskSessionLog({ usersRoot: root })
  const taskJournal = await log.accept({ uid })
  const outcome = incompleteDelivery({ code: 'GROK_PARTIAL', partialOutput: '片段' }, { authRetry: true })
  const outbox = createDeliveryOutbox({ root: path.join(root, 'outbox'), now: () => now })
  const planner = createRecoveryPlanner({ taskSessionLog: log, deliveryOutbox: outbox })
  const record = await outbox.enqueue(scope, {
    taskId: taskJournal.taskId, deliveryId: 'receipt', receiveId: 'chat', payload: outcome.card, terminalEvent: outcome.terminalEvent,
  })
  await taskJournal.event('task_failed', { retryable: true })
  await taskJournal.event('delivery_started', { deliveryId: record.deliveryId })
  await taskJournal.event(record.terminalEvent.type, record.terminalEvent.payload)
  const uuids = []
  const failed = await outbox.attempt(scope, 'receipt', async delivery => {
    uuids.push(delivery.requestUuid)
    throw new Error('offline')
  })
  assert.equal(failed.ok, false)
  assert.equal(reduceTaskSessionEvents(await log.read(uid)).get(taskJournal.taskId).status, 'partial')
  assert.deepEqual((await planner.plan({ uid, scope })).actions.map(action => action.type), ['replay_delivery'])
  now += 60_000
  await outbox.attempt(scope, 'receipt', async delivery => {
    uuids.push(delivery.requestUuid)
    return 'om_retry'
  })
  assert.equal(uuids.length, 2)
  assert.equal(uuids[0], uuids[1])
  assert.equal((await planner.recoverTerminalEvents({ uid, scope })).length, 1)
  assert.deepEqual(await planner.recoverTerminalEvents({ uid, scope }), [])
  assert.deepEqual((await log.recovery(uid)).unackedDeliveries, [])
  assert.deepEqual((await planner.plan({ uid, scope })).actions, [])
})

test('定时任务在 RPC 终态后、调度清账前重启，沿用原请求，不被 watchdog 再派发', async (context) => {
  const root = await temporaryRoot(context)
  const stateFile = path.join(root, 'scheduler.json')
  const startedAt = Date.parse('2026-11-27T09:01:00+08:00')
  let now = startedAt
  const def = { uid: 'alice', appId: 'bot', openId: 'target', kind: 'daily', name: '晨报', hhmm: '09:00',
    defHash: 'hash', prompt: '晨报', enabled: true, expectDelivery: true }
  let calls = 0
  let interruptedState
  const requestIds = []
  const worker = createRunnerRpcWorker({ adapter: createRunnerAdapter({ runner: { async run() {
    calls++
    throw Object.assign(new Error('unknown'), { code: 'H_AWAITING_CONFIRMATION', incompleteReason: 'unknown_effect' })
  } } }) })
  function scheduler() {
    const rpc = createRunnerRpc({ root: path.join(root, 'rpc'), worker })
    return createScheduler({
      stateFile, now: () => now, deliveryAudit: { auditDir: root },
      fetchDefs: async () => ({ schedules: [def] }),
      getHandle: () => ({ client: {}, async runProactiveTask({ taskId, requestUuid, prompt }) {
        interruptedState ??= await fs.readFile(stateFile)
        requestIds.push(requestUuid)
        return rpc.call('bot', { taskId, requestId: requestUuid, args: { prompt } })
      } }),
      sendCard: () => assert.fail('不应发送成功回执'),
    })
  }
  now -= 2 * 60_000
  const first = scheduler()
  await first.tickOnce()
  now = startedAt
  await first.tickOnce()
  await fs.writeFile(stateFile, interruptedState)
  now += 10 * 60_000
  const rebooted = scheduler()
  await rebooted.tickOnce()
  now += 10 * 60_000
  await rebooted.tickOnce()
  assert.equal(requestIds.length, 2)
  assert.equal(requestIds[0], requestIds[1])
  assert.equal(calls, 1)
})

test('普通成功和带片段的普通失败都不依赖正文判定状态', async () => {
  const text = 'GROK_PARTIAL，结果待确认'
  const adapter = createRunnerAdapter({ runner: { async run(_prompt, options) {
    if (options.runnerTaskId === 'ok') return text
    throw Object.assign(new Error(text), { partialOutput: '片段' })
  } } })
  assert.equal(await adapter.runText('任务', { runnerTaskId: 'ok' }), text)
  assert.equal(adapter.lifecycle('ok').status, 'completed')
  await assert.rejects(adapter.runText('任务', { runnerTaskId: 'fail' }), error => incompleteDelivery(error) === null)
  assert.equal(adapter.lifecycle('fail').status, 'failed')
})
