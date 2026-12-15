import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const worker = new URL('./fixtures/durable-chaos-worker.mjs', import.meta.url)

// Keep real process crashes, but advance the outbox clock explicitly. Process
// startup itself can exceed the 500 ms retry interval on a loaded machine.
function run(root, phase, expectedStatus = 0, clockMs = 0) {
  const result = spawnSync(process.execPath, [worker.pathname, phase, root, String(clockMs)], {
    encoding: 'utf8',
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
  })
  assert.equal(result.status, expectedStatus, `${phase}: ${result.stderr}`)
  return result.stdout
}

function delivery(state, id) {
  return state.deliveries.find((item) => item.deliveryId === id)
}

test('真实进程退出点覆盖 enqueue、send/ACK、ACK/terminal、429 与副作用孤儿', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-durable-chaos-'))

  run(root, 'enqueue')
  run(root, 'replay-enqueue')

  run(root, 'send-then-crash', 73)
  run(root, 'replay-send-gap')

  run(root, 'ack-then-crash', 74)
  run(root, 'reconcile-terminal')
  run(root, 'reconcile-terminal')

  run(root, 'rate-limit')
  run(root, 'replay-rate-limit', 0, 499)
  const beforeRetry = JSON.parse(run(root, 'inspect'))
  assert.equal(delivery(beforeRetry, 'delivery-rate-limit').status, 'retrying')
  assert.equal(beforeRetry.recipient.requests, 4, '退避未到期不得提前重发')
  run(root, 'replay-rate-limit', 0, 500)

  run(root, 'network-fail')
  run(root, 'replay-network', 0, 499)
  const beforeNetworkRetry = JSON.parse(run(root, 'inspect'))
  assert.equal(delivery(beforeNetworkRetry, 'delivery-network').status, 'retrying')
  assert.equal(beforeNetworkRetry.recipient.requests, 5, '断网退避未到期不得提前重发')
  run(root, 'replay-network', 0, 500)

  run(root, 'rpc-side-effect-crash', 75)
  run(root, 'rpc-retry')

  const state = JSON.parse(run(root, 'inspect'))
  assert.equal(delivery(state, 'delivery-enqueue').status, 'acked')
  assert.equal(delivery(state, 'delivery-send-gap').status, 'acked')
  assert.equal(delivery(state, 'delivery-terminal-gap').status, 'acked')
  assert.equal(delivery(state, 'delivery-rate-limit').status, 'acked')
  assert.equal(delivery(state, 'delivery-network').status, 'acked')
  assert.equal(delivery(state, 'delivery-rate-limit').attempts, 2)
  assert.equal(delivery(state, 'delivery-network').attempts, 2)
  assert.equal(state.recipient.requests, 6)
  assert.equal(state.recipient.uniqueMessages, 5, 'send/ACK gap 重试必须被稳定 UUID 去重')
  assert.equal(new Set(state.deliveries.map((item) => item.requestUuid)).size, 5)
  assert.equal(state.events.filter((item) => item.type === 'task_completed').length, 5)
  assert.equal(state.events.filter((item) => item.type === 'delivery_acked').length, 5)
  assert.deepEqual(state.sideEffects, ['applied'], 'ACK 后孤儿 RPC 不得误重放副作用')
})
