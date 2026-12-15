import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createDeliveryOutbox } from '../lib/delivery-outbox.mjs'

async function tempRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'h-delivery-outbox-'))
}

function record(overrides = {}) {
  return {
    deliveryId: 'delivery-1',
    taskId: 'task-1',
    runId: 'run-1',
    engine: 'grok',
    receiveId: 'chat-private',
    payload: { kind: 'card', title: '完成', body: '结果正文', template: 'green' },
    ...overrides,
  }
}

test('enqueue 后重启仍读取 pending，文件和目录权限收紧', async () => {
  const root = await tempRoot()
  const first = createDeliveryOutbox({ root })
  await first.enqueue('user-scope', record())
  const file = first.fileOf('user-scope')
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
  assert.equal((await fs.stat(root)).mode & 0o777, 0o700)
  assert.doesNotMatch(file, /user-scope/)

  const restarted = createDeliveryOutbox({ root })
  const pending = await restarted.pending('user-scope')
  assert.equal(pending.length, 1)
  assert.equal(pending[0].deliveryId, 'delivery-1')
  assert.equal(pending[0].status, 'pending')
})

test('ack 后不再重放，同 deliveryId enqueue 幂等', async () => {
  const root = await tempRoot()
  const outbox = createDeliveryOutbox({ root })
  await Promise.all(Array.from({ length: 8 }, () => outbox.enqueue('scope', record())))
  let sends = 0
  const first = await outbox.replay('scope', async () => {
    sends += 1
    return 'message-1'
  })
  assert.equal(first[0].ok, true)
  assert.equal(sends, 1)
  assert.deepEqual(await outbox.pending('scope'), [])
  assert.deepEqual(await outbox.replay('scope', async () => 'unexpected'), [])

  const text = await fs.readFile(outbox.fileOf('scope'), 'utf8')
  assert.equal(text.match(/"type":"delivery_enqueued"/g)?.length, 1)
})

test('list 可读取 ACK 记录供 terminal gap 恢复，且不改变 pending 语义', async () => {
  const root = await tempRoot()
  const outbox = createDeliveryOutbox({ root })
  await outbox.enqueue('scope', record())
  await outbox.ack('scope', 'delivery-1', 'message-1')
  assert.deepEqual(await outbox.pending('scope'), [])
  const [acked] = await outbox.list('scope', { statuses: ['acked'] })
  assert.equal(acked.deliveryId, 'delivery-1')
  assert.equal(acked.messageId, 'message-1')
})

test('terminalEvent 只保留状态指标，不落正文或任意字段', async () => {
  const root = await tempRoot()
  const outbox = createDeliveryOutbox({ root })
  await outbox.enqueue('scope', record({
    terminalEvent: {
      type: 'task_completed',
      payload: {
        durationMs: 123,
        replyChars: 45,
        replyText: 'must-not-land',
        prompt: 'must-not-land',
      },
    },
  }))
  const [pending] = await outbox.pending('scope')
  assert.deepEqual(pending.terminalEvent, {
    type: 'task_completed',
    payload: { durationMs: 123, replyChars: 45 },
  })
  assert.doesNotMatch(await fs.readFile(outbox.fileOf('scope'), 'utf8'), /must-not-land/)
})

test('失败按指数退避，未到期不重复发送', async () => {
  const root = await tempRoot()
  let clock = 1_000
  const outbox = createDeliveryOutbox({ root, now: () => clock, retryBaseMs: 100, retryMaxMs: 1_000 })
  await outbox.enqueue('scope', record())
  const failed = await outbox.attempt('scope', 'delivery-1', async () => {
    throw new Error('network https://private.invalid token=secret-value')
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.delivery.status, 'retrying')
  assert.equal(failed.delivery.nextAttemptAt, 1_100)
  assert.doesNotMatch(failed.delivery.lastSafeError, /private\.invalid|secret-value/)

  let sends = 0
  const early = await outbox.attempt('scope', 'delivery-1', async () => {
    sends += 1
    return 'message'
  })
  assert.equal(early.skipped, 'backoff')
  assert.equal(sends, 0)
  clock = 1_100
  const retried = await outbox.attempt('scope', 'delivery-1', async () => {
    sends += 1
    return 'message-2'
  })
  assert.equal(retried.ok, true)
  assert.equal(sends, 1)
})

test('坏尾行可恢复续写，未知敏感字段和原 prompt 不落盘', async () => {
  const root = await tempRoot()
  const outbox = createDeliveryOutbox({ root })
  await outbox.enqueue('scope', record({ prompt: 'must-not-land', token: 'must-not-land' }))
  const file = outbox.fileOf('scope')
  await fs.appendFile(file, '{bad-tail')

  const restarted = createDeliveryOutbox({ root })
  await restarted.enqueue('scope', record({ deliveryId: 'delivery-2', taskId: 'task-2' }))
  const pending = await restarted.pending('scope')
  assert.deepEqual(pending.map((item) => item.deliveryId), ['delivery-1', 'delivery-2'])
  const text = await fs.readFile(file, 'utf8')
  assert.doesNotMatch(text, /must-not-land/)
})

test('持久化目录不可写时 enqueue 必须失败，禁止绕过 durable boundary', async () => {
  const root = await tempRoot()
  const blocker = path.join(root, 'not-a-directory')
  await fs.writeFile(blocker, 'block')
  const outbox = createDeliveryOutbox({ root: path.join(blocker, 'outbox') })
  await assert.rejects(outbox.enqueue('scope', record()), /ENOTDIR|not a directory/i)
})

test('恢复发送成功后触发 onAck，health 聚合不暴露 scope', async () => {
  const root = await tempRoot()
  let clock = 5_000
  const outbox = createDeliveryOutbox({ root, now: () => clock })
  await outbox.enqueue('private-user-scope', record())
  const acks = []
  const results = await outbox.replay(
    'private-user-scope',
    async (delivery) => {
      assert.equal(delivery.requestUuid.length, 40)
      return 'message-ack'
    },
    { onAck: async (delivery) => acks.push(delivery.messageId) },
  )
  assert.equal(results[0].ok, true)
  assert.deepEqual(acks, ['message-ack'])
  assert.deepEqual(outbox.snapshot(), { pending: 0, retrying: 0, blocked: 0, oldestAgeMs: 0 })

  await outbox.enqueue('other-scope', record({ deliveryId: 'delivery-3', taskId: 'task-3' }))
  clock = 6_000
  const snapshot = outbox.snapshot()
  assert.equal(snapshot.pending, 1)
  assert.equal(snapshot.retrying, 0)
  assert.equal(snapshot.oldestAgeMs, 1_000)
  assert.equal(JSON.stringify(snapshot).includes('scope'), false)
})

test('首次发送与周期 replay 并发时共用同一 inflight，只发送一次', async () => {
  const root = await tempRoot()
  const outbox = createDeliveryOutbox({ root })
  await outbox.enqueue('scope', record())
  let release
  let sends = 0
  const direct = outbox.attempt('scope', 'delivery-1', async () => {
    sends += 1
    await new Promise((resolve) => { release = resolve })
    return 'message-direct'
  })
  while (!release) await new Promise((resolve) => setTimeout(resolve, 1))
  const replay = outbox.replay('scope', async () => {
    sends += 1
    return 'message-replay'
  })
  release()
  const [directResult, replayResult] = await Promise.all([direct, replay])
  assert.equal(directResult.ok, true)
  assert.equal(replayResult[0].ok, true)
  assert.equal(sends, 1)
  assert.deepEqual(await outbox.pending('scope'), [])
})

test('230013 保留未送达原因和原内容，重启不再投递，同一用户的其他回执不受影响', async t => {
  const root = await tempRoot()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const first = createDeliveryOutbox({ root })
  const d = await first.enqueue('scope', record())
  const err = Object.assign(new Error('private user data'), {
    cause: { response: { status: 400, data: { code: '230013' } } },
  })
  let calls = 0
  let acks = 0
  const send = async () => { calls++; throw err }
  const res = await first.attempt('scope', d.deliveryId, send, { onAck: () => { acks++ } })
  assert.equal(res.ok, false)
  assert.equal(res.delivery.status, 'blocked')
  assert.equal(res.delivery.messageId, null)
  assert.match(res.delivery.lastSafeError, /230013/)
  assert.equal(acks, 0)
  const text = await fs.readFile(first.fileOf('scope'), 'utf8')
  assert.doesNotMatch(text, /private user data|delivery_acked|delivery_retry_scheduled/)
  assert.equal(JSON.parse(text.trim().split('\n').at(-1)).type, 'delivery_cancelled')
  const next = createDeliveryOutbox({ root })
  await next.prime()
  assert.deepEqual(next.snapshot(), { pending: 0, retrying: 0, blocked: 1, oldestAgeMs: 0 })
  assert.deepEqual(await next.replay('scope', send), [])
  assert.equal((await next.attempt('scope', d.deliveryId, send)).skipped, 'blocked')
  assert.equal((await next.enqueue('scope', record())).status, 'blocked')
  assert.equal((await next.list('scope'))[0].payload.body, '结果正文')
  assert.equal(calls, 1)
  const other = await next.enqueue('scope', record({ deliveryId: 'next', taskId: 'task-2' }))
  assert.ok((await next.attempt('scope', other.deliveryId, async () => 'message-2')).ok)
  await next.enqueue('other-scope', record())
  assert.equal((await next.pending('other-scope')).length, 1)
})

test('没有明确收件人错误码的失败继续重试，包括 400、限流、服务故障和网络异常', async t => {
  const root = await tempRoot()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  let now = 1000
  const o = createDeliveryOutbox({ root, now: () => now })
  const errs = [new Error('230013'), {response:{status:400}}, {response:{status:429,data:{code:99991400}}},
    {response:{status:503}}, {code:'ETIMEDOUT'}, {response:{status:400,data:{code:230099}}}]
  for (const [i,err] of errs.entries()) {
    const scope = 'scope-' + i
    const d = await o.enqueue(scope, record())
    const r = await o.attempt(scope, d.deliveryId, async () => { throw err })
    assert.equal(r.delivery.status, 'retrying')
    now = r.delivery.nextAttemptAt
    assert.ok((await o.replay(scope, async () => 'om_retry'))[0].ok)
  }
})
