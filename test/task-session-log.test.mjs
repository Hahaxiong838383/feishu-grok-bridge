import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createTaskSessionLog, reduceTaskSessionEvents } from '../lib/task-session-log.mjs'

async function tempRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'h-task-log-'))
}

test('TaskSessionLog v1 同用户并发 append 保持连续 seq 且可重启续写', async () => {
  const root = await tempRoot()
  const log1 = createTaskSessionLog({ usersRoot: root })
  const task = await log1.accept({
    uid: 'u1',
    engine: 'kimi',
    taskMode: { mode: 'full', reason: 'test' },
    promptChars: 12,
  })
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      task.event('delivery_started', { deliveryId: `d-${i}`, channel: 'feishu' }),
    ),
  )
  const first = await log1.read('u1')
  assert.deepEqual(first.map((e) => e.seq), Array.from({ length: 21 }, (_, i) => i + 1))
  assert.equal((await fs.stat(log1.fileOf('u1'))).mode & 0o777, 0o600)

  const log2 = createTaskSessionLog({ usersRoot: root })
  await log2.append('u1', {
    taskId: task.taskId,
    runId: task.runId,
    engine: 'kimi',
    type: 'task_completed',
    payload: { durationMs: 10 },
  })
  const second = await log2.read('u1')
  assert.equal(second.at(-1).seq, 22)
  assert.equal(reduceTaskSessionEvents(second).get(task.taskId).status, 'completed')
})

test('TaskSessionLog v1 去除敏感字段、容忍坏尾行并识别恢复候选', async () => {
  const root = await tempRoot()
  const taskLog = createTaskSessionLog({ usersRoot: root })
  const task = await taskLog.accept({ uid: 'u2', engine: 'grok' })
  await task.event('delivery_started', {
    deliveryId: 'delivery-1',
    token: 'must-not-land',
    nested: { authorization: 'must-not-land', safe: 'must-not-land' },
    url: 'https://example.invalid/private',
  })
  const file = taskLog.fileOf('u2')
  await fs.appendFile(file, '{bad-tail')
  const text = await fs.readFile(file, 'utf8')
  assert.doesNotMatch(text, /must-not-land/)
  assert.doesNotMatch(text, /example\.invalid/)
  const recovery = await taskLog.recovery('u2')
  assert.equal(recovery.unfinished.length, 1)
  assert.deepEqual(recovery.unackedDeliveries, [{ taskId: task.taskId, deliveryId: 'delivery-1' }])

  const restarted = createTaskSessionLog({ usersRoot: root })
  await restarted.append('u2', {
    taskId: task.taskId,
    runId: task.runId,
    engine: 'grok',
    type: 'task_completed',
    payload: { durationMs: 10 },
  })
  const afterRestart = await restarted.read('u2')
  assert.equal(afterRestart.at(-1).seq, 3)
  assert.equal(reduceTaskSessionEvents(afterRestart).get(task.taskId).status, 'completed')
})

test('owner/无 uid 为旁路 no-op，不创建用户日志', async () => {
  const root = await tempRoot()
  const taskLog = createTaskSessionLog({ usersRoot: root })
  const task = await taskLog.accept({ uid: '', engine: 'grok' })
  assert.equal(task.enabled, false)
  assert.equal(await task.event('task_completed', {}), false)
  assert.deepEqual(await fs.readdir(root), [])
})

test('主动任务可提供稳定 taskId/runId 和来源', async () => {
  const root = await tempRoot()
  const taskLog = createTaskSessionLog({ usersRoot: root })
  const task = await taskLog.accept({
    uid: 'u3',
    engine: 'grok',
    taskId: 'base-task-1',
    runId: 'base-run-1',
    source: 'base_intake',
  })
  assert.equal(task.taskId, 'base-task-1')
  assert.equal(task.runId, 'base-run-1')
  const events = await taskLog.read('u3')
  assert.equal(events[0].taskId, 'base-task-1')
  assert.equal(events[0].runId, 'base-run-1')
  assert.equal(events[0].payload.source, 'base_intake')
})

test('同一任务并发终态与同一送达 ACK 都只落一条', async () => {
  const root = await tempRoot()
  const taskLog = createTaskSessionLog({ usersRoot: root })
  const task = await taskLog.accept({ uid: 'u4', engine: 'grok' })
  await Promise.all([
    task.event('delivery_acked', { deliveryId: 'delivery-1', messageId: 'om-1', inline: false }),
    task.event('delivery_acked', { deliveryId: 'delivery-1', messageId: 'om-1', inline: false }),
  ])
  await Promise.all([
    task.event('task_completed', { durationMs: 10, replyChars: 2 }),
    task.event('task_completed', { durationMs: 10, replyChars: 2 }),
    task.event('task_failed', { durationMs: 10, partialChars: 2 }),
  ])
  const events = await taskLog.read('u4')
  assert.equal(events.filter((event) => event.type === 'delivery_acked').length, 1)
  assert.equal(events.filter((event) => ['task_completed', 'task_failed', 'task_cancelled'].includes(event.type)).length, 1)
  assert.equal(events.find((event) => ['task_completed', 'task_failed', 'task_cancelled'].includes(event.type)).type, 'task_completed')
})
