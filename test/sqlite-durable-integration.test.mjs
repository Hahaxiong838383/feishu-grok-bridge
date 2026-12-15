import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createDeliveryOutbox } from '../lib/delivery-outbox.mjs'
import { createDurableFollowUpQueue } from '../lib/durable-follow-up.mjs'
import { createRunnerRpc } from '../lib/runner-rpc.mjs'
import { createSqliteEventStore } from '../lib/sqlite-event-store.mjs'
import { createTaskSessionLog } from '../lib/task-session-log.mjs'

test('TaskSessionLog、Outbox、follow-up 与 Runner RPC 共用 SQLite 并保留 JSONL 镜像', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-sqlite-integration-'))
  const store = await createSqliteEventStore({ file: path.join(root, 'state.sqlite'), required: true })
  const taskLog = createTaskSessionLog({ usersRoot: path.join(root, 'users'), eventStore: store })
  const outbox = createDeliveryOutbox({ root: path.join(root, 'outbox'), eventStore: store })
  const followUps = createDurableFollowUpQueue({ root: path.join(root, 'follow-ups'), eventStore: store })
  let rpcCalls = 0
  const rpcWorker = {
    execute: async (_method, args) => {
      rpcCalls += 1
      return `完成:${args.prompt}`
    },
  }
  const runnerRpc = createRunnerRpc({ root: path.join(root, 'runner-rpc'), eventStore: store, worker: rpcWorker })
  const journal = await taskLog.accept({ uid: 'u1', engine: 'kimi', taskMode: { mode: 'full', reason: 'test' }, promptChars: 10 })
  await outbox.enqueue('app:u1', {
    deliveryId: 'd1', taskId: journal.taskId, runId: journal.runId, engine: 'kimi', receiveId: 'chat', payload: { kind: 'card', title: 'ok', body: 'private' },
  })
  await followUps.enqueue('app:u1', {
    requestId: 'f1', taskId: journal.taskId, prompt: '继续执行', kind: 'follow_up',
  })
  assert.equal(await runnerRpc.call('app:u1', {
    requestId: 'r1', taskId: journal.taskId, method: 'runText', args: { prompt: '执行任务' },
  }), '完成:执行任务')
  assert.equal(store.count('task-session', 'u1'), 1)
  assert.equal(store.count('delivery-outbox', 'app:u1'), 1)
  assert.equal(store.count('follow-ups', 'app:u1'), 1)
  assert.equal(store.count('runner-rpc', 'app:u1'), 3)
  assert.match(await fs.readFile(taskLog.fileOf('u1'), 'utf8'), /task_accepted/)
  assert.match(await fs.readFile(outbox.fileOf('app:u1'), 'utf8'), /delivery_enqueued/)
  assert.match(await fs.readFile(followUps.fileOf('app:u1'), 'utf8'), /follow_up_enqueued/)
  assert.match(await fs.readFile(runnerRpc.fileOf('app:u1'), 'utf8'), /rpc_result/)
  const restartedTask = createTaskSessionLog({ usersRoot: path.join(root, 'users'), eventStore: store })
  const restartedOutbox = createDeliveryOutbox({ root: path.join(root, 'outbox'), eventStore: store })
  const restartedFollowUps = createDurableFollowUpQueue({ root: path.join(root, 'follow-ups'), eventStore: store })
  const restartedRpc = createRunnerRpc({ root: path.join(root, 'runner-rpc'), eventStore: store, worker: rpcWorker })
  assert.equal((await restartedTask.read('u1')).length, 1)
  assert.equal((await restartedOutbox.pending('app:u1')).length, 1)
  assert.equal((await restartedFollowUps.pending('app:u1')).length, 1)
  assert.equal(await restartedRpc.call('app:u1', {
    requestId: 'r1', taskId: journal.taskId, method: 'runText', args: { prompt: '重复执行' },
  }), '完成:执行任务')
  assert.equal(rpcCalls, 1)
  store.close()
})

test('SQLite 模式下同一任务终态与同一送达 ACK 保持幂等', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-sqlite-terminal-idempotency-'))
  const store = await createSqliteEventStore({ file: path.join(root, 'state.sqlite'), required: true })
  const taskLog = createTaskSessionLog({ usersRoot: path.join(root, 'users'), eventStore: store })
  const journal = await taskLog.accept({ uid: 'u-idempotent', engine: 'grok' })
  await Promise.all([
    journal.event('delivery_acked', { deliveryId: 'delivery-1', messageId: 'om-1', inline: false }),
    journal.event('delivery_acked', { deliveryId: 'delivery-1', messageId: 'om-1', inline: false }),
  ])
  await Promise.all([
    journal.event('task_completed', { durationMs: 10, replyChars: 2 }),
    journal.event('task_completed', { durationMs: 10, replyChars: 2 }),
    journal.event('task_failed', { durationMs: 10, partialChars: 2 }),
  ])
  const events = await taskLog.read('u-idempotent')
  assert.equal(events.filter((event) => event.type === 'delivery_acked').length, 1)
  assert.equal(events.filter((event) => ['task_completed', 'task_failed', 'task_cancelled'].includes(event.type)).length, 1)
  assert.equal(store.count('task-session', 'u-idempotent'), 3)
  store.close()
})

test('已有重试遇到 230013 后，SQLite 和 JSONL 都保留原文、停止重发且不生成 ACK', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-outbox-blocked-'))
  const file = path.join(root, 'state.sqlite')
  const store = await createSqliteEventStore({ file, required: true })
  t.after(async () => { store.close(); await fs.rm(root, {recursive:true,force:true}) })
  let now = 0
  const options = {root:path.join(root,'outbox'),eventStore:store,now:()=>now}
  const outbox = createDeliveryOutbox(options)
  const item = await outbox.enqueue('bot:user', {
    deliveryId:'daily', taskId:'sched-daily', receiveIdType:'open_id', receiveId:'ou_fixture',
    payload:{kind:'card',body:'private',title:'daily'}, terminalEvent:{type:'task_completed',payload:{}},
  })
  await outbox.attempt('bot:user', item.deliveryId, async () => { throw new Error('400') })
  now = 600_000
  await outbox.replay('bot:user', async () => { throw Object.assign(new Error('reject'),{code:230013}) })
  const log = store.read('delivery-outbox', 'bot:user')
  assert.equal(log.at(-1).feishuCode, 230013)
  assert.equal(log.filter(x=>x.type==='delivery_acked').length,0)
  assert.equal(log.at(-1).type,'delivery_cancelled')
  for (const eventStore of [store, null]) {
    const fresh = createDeliveryOutbox({...options,eventStore})
    const [d] = await fresh.list('bot:user')
    assert.equal(d.status,'blocked')
    assert.equal(d.attempts,2)
    assert.equal(d.payload.body,'private')
    assert.equal(d.messageId,null)
    assert.deepEqual(await fresh.pending('bot:user'),[])
    await assert.rejects(fresh.ack('bot:user',item.deliveryId,'fake'))
  }
})
