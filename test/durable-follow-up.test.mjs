import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { classifyFollowUp, createDurableFollowUpQueue } from '../lib/durable-follow-up.mjs'
import { createSqliteEventStore } from '../lib/sqlite-event-store.mjs'

test('follow-up 分类只在有活动任务时识别继续与改方向', () => {
  assert.deepEqual(classifyFollowUp('继续把测试跑完', { activeTaskId: 't1' }), { kind: 'follow_up', parentTaskId: 't1' })
  assert.deepEqual(classifyFollowUp('改成只输出表格', { backgroundTaskId: 't2' }), { kind: 'steer', parentTaskId: 't2' })
  assert.deepEqual(classifyFollowUp('继续把测试跑完'), { kind: 'new_task', parentTaskId: null })
})

test('durable follow-up SQLite 主存 + JSONL 回滚镜像，重启可恢复 pending', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-follow-up-'))
  const store = await createSqliteEventStore({ file: path.join(root, 'state.sqlite'), required: true })
  const queue = createDurableFollowUpQueue({ root: path.join(root, 'queue'), eventStore: store })
  await Promise.all(Array.from({ length: 20 }, (_, index) => queue.enqueue('app:user', {
    requestId: `r-${index}`,
    taskId: `t-${index}`,
    prompt: `任务 ${index}`,
    kind: index % 2 ? 'follow_up' : 'new_task',
  })))
  await queue.markApplied('app:user', 'r-1', 'runner-1')
  await queue.ack('app:user', 'r-1')
  await queue.markApplied('app:user', 'r-2', 'runner-2')
  const restarted = createDurableFollowUpQueue({ root: path.join(root, 'queue'), eventStore: store })
  assert.equal((await restarted.pending('app:user')).length, 18)
  const state = await restarted.inspect('app:user')
  assert.equal(state.applied, 1)
  assert.equal(state.appliedRecords[0].runnerTaskId, 'runner-2')
  const mirror = await fs.readFile(queue.fileOf('app:user'), 'utf8')
  assert.match(mirror, /follow_up_enqueued/)
  assert.doesNotMatch(path.basename(queue.fileOf('app:user')), /app|user/)
  store.close()
})

test('durable follow-up 重复 requestId 幂等且不接受空任务', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-follow-up-idem-'))
  const queue = createDurableFollowUpQueue({ root })
  const first = await queue.enqueue('scope', { requestId: 'same', taskId: 'task', prompt: '原任务' })
  const second = await queue.enqueue('scope', { requestId: 'same', taskId: 'task', prompt: '重复任务' })
  assert.equal(first.prompt, '原任务')
  assert.equal(second.prompt, '原任务')
  await assert.rejects(() => queue.enqueue('scope', { requestId: 'bad', taskId: '', prompt: '' }))
})
