import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

import { createRunnerWorkerClient } from '../lib/runner-worker-ipc.mjs'

async function waitFor(check, timeoutMs = 5_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await check()) return true
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  return false
}

function startFixture(socketPath) {
  return spawn(process.execPath, [new URL('./fixtures/runner-worker-fixture.mjs', import.meta.url).pathname, socketPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

test('独立 Runner worker 支持心跳、进度、用户动作和远端 child 取消', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-worker-ipc-'))
  const socketPath = path.join(root, 'worker.sock')
  const worker = startFixture(socketPath)
  t.after(() => {
    if (!worker.killed) worker.kill('SIGTERM')
  })
  assert.equal(await waitFor(async () => fs.access(socketPath).then(() => true, () => false)), true)
  assert.equal((await fs.stat(root)).mode & 0o777, 0o700)
  assert.equal((await fs.stat(socketPath)).mode & 0o777, 0o600)
  const client = createRunnerWorkerClient({ socketPath, heartbeatTimeoutMs: 1_000, reconnectMs: 100 })
  t.after(() => client.close())
  await client.registerApp('app', { engine: 'fixture', sessionMapPath: path.join(root, 'map.json') })
  const remote = client.forApp('app')
  let acked = 0
  const progress = []
  const action = []
  assert.equal(await remote.execute('runText', {
    prompt: 'action',
    options: {
      runnerTaskId: 'action-task',
      sessionKey: 'session',
      onProgress: (text) => progress.push(text),
      onUserActionRequired: async (request) => action.push(request.kind),
    },
  }, { onAck: () => { acked += 1 } }), 'action-complete')
  assert.equal(acked, 1)
  assert.deepEqual(progress, ['progress:action'])
  assert.deepEqual(action, ['fixture'])
  assert.equal(client.snapshot().connected, true)

  let childProxy = null
  const stopped = remote.execute('runText', {
    prompt: 'sleep:5000',
    options: {
      runnerTaskId: 'cancel-task',
      sessionKey: 'session',
      onChildSpawn: (child) => { childProxy = child },
    },
  })
  assert.equal(await waitFor(() => Boolean(childProxy)), true)
  childProxy.kill('SIGTERM')
  await assert.rejects(stopped, /stopped by user|fixture child exit/)
})

test('worker 已 ACK 后请求超时标 uncertain orphan，未 ACK 超时可安全失败', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-worker-timeout-'))
  const socketPath = path.join(root, 'worker.sock')
  const worker = startFixture(socketPath)
  t.after(() => {
    if (worker.exitCode == null) worker.kill('SIGTERM')
  })
  assert.equal(await waitFor(async () => fs.access(socketPath).then(() => true, () => false)), true)
  const client = createRunnerWorkerClient({ socketPath, requestTimeoutMs: 40, heartbeatTimeoutMs: 1_000 })
  t.after(() => client.close())
  await client.registerApp('app', { engine: 'fixture', sessionMapPath: path.join(root, 'map.json') })
  await assert.rejects(
    () => client.forApp('app').execute('runText', {
      prompt: 'sleep:5000',
      options: { runnerTaskId: 'timeout-task', sessionKey: 'session' },
    }),
    (error) => {
      assert.equal(error.code, 'RUNNER_WORKER_TIMEOUT_AFTER_ACK')
      assert.equal(error.uncertainOutcome, true)
      return true
    },
  )
})

test('独立 worker 接受任务级超时覆盖，长任务不受客户端默认短租约误杀', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-worker-dynamic-timeout-'))
  const socketPath = path.join(root, 'worker.sock')
  const worker = startFixture(socketPath)
  t.after(() => {
    if (worker.exitCode == null) worker.kill('SIGTERM')
  })
  assert.equal(await waitFor(async () => fs.access(socketPath).then(() => true, () => false)), true)
  const client = createRunnerWorkerClient({ socketPath, requestTimeoutMs: 40, heartbeatTimeoutMs: 1_000 })
  t.after(() => client.close())
  await client.registerApp('app', { engine: 'fixture', sessionMapPath: path.join(root, 'map.json') })
  assert.equal(await client.forApp('app').execute('runText', {
    prompt: 'sleep:90',
    options: { runnerTaskId: 'dynamic-timeout-task', sessionKey: 'session' },
  }, { timeoutMs: 3_000 }), 'slept:90')
})

test('kill worker 后调用标 orphan，Bridge 侧客户端存活并可在 worker 重启后复用', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-worker-restart-'))
  const socketPath = path.join(root, 'worker.sock')
  let worker = startFixture(socketPath)
  t.after(async () => {
    if (worker && worker.exitCode == null) worker.kill('SIGTERM')
  })
  assert.equal(await waitFor(async () => fs.access(socketPath).then(() => true, () => false)), true)
  const client = createRunnerWorkerClient({
    socketPath,
    heartbeatTimeoutMs: 800,
    reconnectMs: 100,
    connectTimeoutMs: 500,
  })
  t.after(() => client.close())
  await client.registerApp('app', { engine: 'fixture', sessionMapPath: path.join(root, 'map.json') })
  const remote = client.forApp('app')
  let acked = false
  const running = remote.execute('runText', {
    prompt: 'sleep:5000',
    options: { runnerTaskId: 'orphan-task', sessionKey: 'session' },
  }, { onAck: () => { acked = true } })
  const rejected = assert.rejects(running, (error) => {
    assert.equal(error.code, 'RUNNER_WORKER_LOST_AFTER_ACK')
    assert.equal(error.uncertainOutcome, true)
    return true
  })
  assert.equal(await waitFor(() => acked), true)
  worker.kill('SIGTERM')
  await once(worker, 'exit')
  await rejected
  assert.equal(remote.active('session'), null)
  assert.equal(remote.snapshot().counts.orphaned, 1)

  assert.equal(await waitFor(() => client.snapshot().connected === false), true)
  worker = startFixture(socketPath)
  assert.equal(await waitFor(() => client.snapshot().connected, 5_000), true)
  assert.equal(await remote.execute('runText', {
    prompt: 'after-restart',
    options: { runnerTaskId: 'restart-task', sessionKey: 'session' },
  }), 'done:after-restart')
})

test('liveTaskIds 只认 running/cancelling，终态不算（孤儿页的存活判据源头）', async () => {
  const client = createRunnerWorkerClient({ socketPath: '/tmp/never-used.sock', log: () => {} })
  assert.equal(typeof client.liveTaskIds, 'function')
  const ids = client.liveTaskIds()
  assert.ok(ids instanceof Set)
  assert.equal(ids.size, 0, '没有任务时必须是空集，不是 null')
})
