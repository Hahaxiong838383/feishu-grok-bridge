import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createDeliveryOutbox } from '../lib/delivery-outbox.mjs'
import { createTaskSessionLog } from '../lib/task-session-log.mjs'
import { verifyB3 } from '../scripts/verify-b3-long-task.mjs'

test('B3 验收器只在真实入站、120 秒转后台、新消息 ACK 和 Outbox 清零时通过', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b3-verify-'))
  const usersRoot = path.join(root, 'users')
  const usersFile = path.join(root, 'users.json')
  const outboxRoot = path.join(root, 'outbox')
  const uid = 'u-test'
  const appId = 'cli_test'
  await fs.writeFile(usersFile, `${JSON.stringify({ users: [{ uid, appId }] })}\n`)
  const taskLog = createTaskSessionLog({ usersRoot })
  const journal = await taskLog.accept({ uid, engine: 'grok', source: 'feishu' })
  await journal.event('background_yielded', { handle: 'abcd', elapsedMs: 120_100 })
  const deliveryId = 'delivery-b3'
  await journal.event('delivery_started', { deliveryId, channel: 'feishu', kind: 'success', background: true })
  const outbox = createDeliveryOutbox({ root: outboxRoot })
  const scope = `${appId}:${uid}`
  await outbox.enqueue(scope, {
    deliveryId,
    taskId: journal.taskId,
    runId: journal.runId,
    engine: 'grok',
    receiveId: 'chat-redacted',
    payload: { kind: 'card', title: '完成', body: '结果' },
  })
  await outbox.attempt(scope, deliveryId, async () => 'om_test_message')
  await journal.event('delivery_acked', { deliveryId, messageId: 'om_test_message', inline: false })
  await journal.event('task_completed', { durationMs: 130_000, replyChars: 10, background: true })

  const result = await verifyB3({ uid, taskId: journal.taskId, usersRoot, usersFile, outboxRoot })
  assert.equal(result.ok, true)
  assert.equal(result.checks.freshCompletionMessage, true)
  assert.equal(result.checks.messageIdConsistent, true)
  assert.equal(result.checks.singleTerminalEvent, true)
  assert.equal(result.evidence.outboxStatus, 'acked')
  assert.equal(result.evidence.scopePending, 0)
  assert.equal(JSON.stringify(result).includes(appId), false)
  assert.equal(JSON.stringify(result).includes(uid), false)
  assert.equal(JSON.stringify(result).includes('om_test_message'), false)
})

test('B3 验收器拒绝 ACK 与恢复线程竞态造成的重复终态', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b3-duplicate-terminal-'))
  const usersRoot = path.join(root, 'users')
  const usersFile = path.join(root, 'users.json')
  const outboxRoot = path.join(root, 'outbox')
  const uid = 'u-test'
  const appId = 'cli_test'
  await fs.writeFile(usersFile, `${JSON.stringify({ users: [{ uid, appId }] })}\n`)
  const taskLog = createTaskSessionLog({ usersRoot })
  const journal = await taskLog.accept({ uid, engine: 'grok', source: 'feishu' })
  await journal.event('background_yielded', { handle: 'abcd', elapsedMs: 120_100 })
  const deliveryId = 'delivery-b3-duplicate-terminal'
  await journal.event('delivery_started', { deliveryId, channel: 'feishu', kind: 'success', background: true })
  const outbox = createDeliveryOutbox({ root: outboxRoot })
  const scope = `${appId}:${uid}`
  await outbox.enqueue(scope, {
    deliveryId,
    taskId: journal.taskId,
    runId: journal.runId,
    engine: 'grok',
    receiveId: 'chat-redacted',
    payload: { kind: 'card', title: '完成', body: '结果' },
  })
  await outbox.attempt(scope, deliveryId, async () => 'om_duplicate_terminal')
  await journal.event('delivery_acked', { deliveryId, messageId: 'om_duplicate_terminal', inline: false })
  const terminal = { durationMs: 130_000, replyChars: 10, background: true }
  await journal.event('task_completed', terminal)
  const taskFile = taskLog.fileOf(uid)
  const events = (await fs.readFile(taskFile, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  const duplicate = {
    ...events.at(-1),
    eventId: 'duplicate-terminal-event',
    seq: events.at(-1).seq + 1,
  }
  await fs.appendFile(taskFile, `${JSON.stringify(duplicate)}\n`)

  const result = await verifyB3({ uid, taskId: journal.taskId, usersRoot, usersFile, outboxRoot })
  assert.equal(result.ok, false)
  assert.equal(result.checks.singleTerminalEvent, false)
  assert.equal(result.evidence.terminalEventCount, 2)
})

test('B3 验收器拒绝 TaskSessionLog 与 Outbox 指向不同飞书消息的假 ACK', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b3-mismatch-'))
  const usersRoot = path.join(root, 'users')
  const usersFile = path.join(root, 'users.json')
  const outboxRoot = path.join(root, 'outbox')
  const uid = 'u-test'
  const appId = 'cli_test'
  await fs.writeFile(usersFile, `${JSON.stringify({ users: [{ uid, appId }] })}\n`)
  const taskLog = createTaskSessionLog({ usersRoot })
  const journal = await taskLog.accept({ uid, engine: 'grok', source: 'feishu' })
  await journal.event('background_yielded', { handle: 'abcd', elapsedMs: 120_100 })
  const deliveryId = 'delivery-b3-mismatch'
  await journal.event('delivery_started', { deliveryId, channel: 'feishu', kind: 'success', background: true })
  const outbox = createDeliveryOutbox({ root: outboxRoot })
  const scope = `${appId}:${uid}`
  await outbox.enqueue(scope, {
    deliveryId,
    taskId: journal.taskId,
    runId: journal.runId,
    engine: 'grok',
    receiveId: 'chat-redacted',
    payload: { kind: 'card', title: '完成', body: '结果' },
  })
  await outbox.attempt(scope, deliveryId, async () => 'om_outbox_message')
  await journal.event('delivery_acked', { deliveryId, messageId: 'om_other_message', inline: false })
  await journal.event('task_completed', { durationMs: 130_000, replyChars: 10, background: true })

  const result = await verifyB3({ uid, taskId: journal.taskId, usersRoot, usersFile, outboxRoot })
  assert.equal(result.ok, false)
  assert.equal(result.checks.messageIdConsistent, false)
})

test('B3 验收器拒绝未满 120 秒或复用旧卡的伪完成', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-b3-reject-'))
  const usersRoot = path.join(root, 'users')
  const usersFile = path.join(root, 'users.json')
  const outboxRoot = path.join(root, 'outbox')
  const uid = 'u-test'
  const appId = 'cli_test'
  await fs.writeFile(usersFile, `${JSON.stringify({ users: [{ uid, appId }] })}\n`)
  const taskLog = createTaskSessionLog({ usersRoot })
  const journal = await taskLog.accept({ uid, engine: 'grok', source: 'feishu' })
  await journal.event('background_yielded', { handle: 'abcd', elapsedMs: 119_000 })
  await journal.event('delivery_started', { deliveryId: 'd1', channel: 'feishu', kind: 'success', background: true })
  await journal.event('delivery_acked', { deliveryId: 'd1', messageId: 'om_old_card', inline: true })
  await journal.event('task_completed', { durationMs: 121_000, replyChars: 10, background: true })
  const outbox = createDeliveryOutbox({ root: outboxRoot })
  await outbox.enqueue(`${appId}:${uid}`, {
    deliveryId: 'd1', taskId: journal.taskId, runId: journal.runId, engine: 'grok',
    receiveId: 'chat-redacted', payload: { kind: 'card', title: '完成', body: '结果' },
  })
  await outbox.attempt(`${appId}:${uid}`, 'd1', async () => 'om_old_card')

  const result = await verifyB3({ uid, taskId: journal.taskId, usersRoot, usersFile, outboxRoot })
  assert.equal(result.ok, false)
  assert.equal(result.checks.yieldedAfterThreshold, false)
  assert.equal(result.checks.freshCompletionMessage, false)
})
