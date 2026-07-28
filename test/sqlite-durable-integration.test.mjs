import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createDeliveryOutbox } from '../lib/delivery-outbox.mjs'
import { createSqliteEventStore } from '../lib/sqlite-event-store.mjs'
import { createTaskSessionLog } from '../lib/task-session-log.mjs'

test('TaskSessionLog 与 DeliveryOutbox 使用同一 SQLite 事务库并保留 JSONL 回滚镜像', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-sqlite-integration-'))
  const store = await createSqliteEventStore({ file: path.join(root, 'state.sqlite'), required: true })
  const taskLog = createTaskSessionLog({ usersRoot: path.join(root, 'users'), eventStore: store })
  const outbox = createDeliveryOutbox({ root: path.join(root, 'outbox'), eventStore: store })
  const journal = await taskLog.accept({ uid: 'u1', engine: 'kimi', taskMode: { mode: 'full', reason: 'test' }, promptChars: 10 })
  await outbox.enqueue('app:u1', {
    deliveryId: 'd1', taskId: journal.taskId, runId: journal.runId, engine: 'kimi', receiveId: 'chat', payload: { kind: 'card', title: 'ok', body: 'private' },
  })
  assert.equal(store.count('task-session', 'u1'), 1)
  assert.equal(store.count('delivery-outbox', 'app:u1'), 1)
  assert.match(await fs.readFile(taskLog.fileOf('u1'), 'utf8'), /task_accepted/)
  assert.match(await fs.readFile(outbox.fileOf('app:u1'), 'utf8'), /delivery_enqueued/)
  const restartedTask = createTaskSessionLog({ usersRoot: path.join(root, 'users'), eventStore: store })
  const restartedOutbox = createDeliveryOutbox({ root: path.join(root, 'outbox'), eventStore: store })
  assert.equal((await restartedTask.read('u1')).length, 1)
  assert.equal((await restartedOutbox.pending('app:u1')).length, 1)
  store.close()
})
