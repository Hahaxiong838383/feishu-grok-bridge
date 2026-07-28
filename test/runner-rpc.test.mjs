import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createRunnerRpc, createRunnerRpcWorker } from '../lib/runner-rpc.mjs'

test('Runner RPC 经过 durable request/ack/result，重复 requestId 不重复执行', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-'))
  let calls = 0
  const adapter = {
    runText: async (prompt) => { calls += 1; return `完成:${prompt}` },
    run: async () => ({}), resume: async () => ({}), cancel: () => ({ ok: true }), lifecycle: () => null, progress: () => null,
  }
  const rpc = createRunnerRpc({ root, worker: createRunnerRpcWorker({ adapter }) })
  const first = await rpc.call('scope', { requestId: 'r1', taskId: 't1', method: 'runText', args: { prompt: '任务' } })
  const second = await rpc.call('scope', { requestId: 'r1', taskId: 't1', method: 'runText', args: { prompt: '重复' } })
  assert.equal(first, '完成:任务')
  assert.equal(second, '完成:任务')
  assert.equal(calls, 1)
  const journal = await fs.readFile(rpc.fileOf('scope'), 'utf8')
  assert.match(journal, /rpc_requested/)
  assert.match(journal, /rpc_acked/)
  assert.match(journal, /rpc_result/)
})

test('Runner RPC 支持 requested 重启重放、坏尾容错和函数参数剥离', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-recover-'))
  const worker = { execute: async (_method, args) => `恢复:${args.prompt}` }
  const first = createRunnerRpc({ root, worker })
  const file = first.fileOf('scope')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, `${JSON.stringify({
    v: 1, seq: 1, eventId: 'e1', type: 'rpc_requested', requestId: 'r1', ts: new Date().toISOString(),
    record: { requestId: 'r1', taskId: 't1', method: 'runText', args: { prompt: '待恢复' } },
  })}\n{"broken":`, { mode: 0o600 })
  const restarted = createRunnerRpc({ root, worker })
  assert.equal((await restarted.inspect('scope')).requested, 1)
  const recovered = await restarted.recover('scope')
  assert.equal(recovered[0].result, '恢复:待恢复')
})

test('Runner RPC 重启后可检测已 ACK 但无终态的 orphan', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-orphan-'))
  const rpc = createRunnerRpc({ root, worker: { execute: async () => 'unused' } })
  const file = rpc.fileOf('scope')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, [
    JSON.stringify({
      v: 1, seq: 1, eventId: 'e1', type: 'rpc_requested', requestId: 'r1', ts: new Date().toISOString(),
      record: { requestId: 'r1', taskId: 't1', method: 'runText', args: { prompt: '任务' } },
    }),
    JSON.stringify({
      v: 1, seq: 2, eventId: 'e2', type: 'rpc_acked', requestId: 'r1', ts: new Date().toISOString(),
    }),
    '',
  ].join('\n'), { mode: 0o600 })
  const restarted = createRunnerRpc({ root, worker: { execute: async () => 'unused' } })
  assert.deepEqual(await restarted.inspect('scope'), {
    requested: 0,
    running: 1,
    orphaned: 1,
    inflight: 0,
    maxPending: 32,
  })
})

test('Runner RPC durable args 不保存运行时对象、回调或凭据', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-sanitize-'))
  const rpc = createRunnerRpc({ root, worker: { execute: async () => 'ok' } })
  await rpc.call('scope', {
    requestId: 'safe', taskId: 'task', method: 'runText',
    args: {
      prompt: '任务',
      options: {
        sessionKey: 'session',
        sessionRuntime: { stop: () => true },
        mapStore: { setEntry: () => true },
        onProgress: () => {},
        apiToken: 'secret-value',
      },
    },
  })
  const journal = await fs.readFile(rpc.fileOf('scope'), 'utf8')
  assert.match(journal, /sessionKey/)
  assert.doesNotMatch(journal, /sessionRuntime|mapStore|onProgress|apiToken|secret-value/)
})

test('Runner RPC 提供超时、背压和取消语义', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-control-'))
  let release
  const worker = {
    execute: async (method) => {
      if (method === 'cancel') return { ok: true }
      return new Promise((resolve) => { release = resolve })
    },
  }
  const rpc = createRunnerRpc({ root, worker, maxPending: 1, timeoutMs: 20 })
  const first = rpc.call('scope', { requestId: 'r1', taskId: 't1', method: 'runText', args: { prompt: '慢任务' } })
  await new Promise((resolve) => setTimeout(resolve, 2))
  await assert.rejects(
    () => rpc.call('scope', { requestId: 'r2', taskId: 't2', method: 'runText', args: { prompt: '超额' } }),
    (error) => error.code === 'RUNNER_RPC_BACKPRESSURE',
  )
  await assert.rejects(first, (error) => error.code === 'RUNNER_RPC_TIMEOUT')
  release?.('late')
  const state = await rpc.cancel('scope', 'missing')
  assert.equal(state, null)
})

test('独立 worker ACK 后掉线保留 running orphan，不误写 rpc_error', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-worker-loss-'))
  const worker = {
    supportsAck: true,
    async execute(_method, _args, { onAck }) {
      onAck()
      await new Promise((resolve) => setTimeout(resolve, 5))
      const error = new Error('worker lost')
      error.code = 'RUNNER_WORKER_LOST_AFTER_ACK'
      error.uncertainOutcome = true
      throw error
    },
  }
  const rpc = createRunnerRpc({ root, worker })
  await assert.rejects(
    () => rpc.call('scope', { requestId: 'lost', taskId: 'task', method: 'runText', args: { prompt: '任务' } }),
    (error) => error.code === 'RUNNER_WORKER_LOST_AFTER_ACK',
  )
  assert.deepEqual(await rpc.inspect('scope'), {
    requested: 0,
    running: 1,
    orphaned: 1,
    inflight: 0,
    maxPending: 32,
  })
  const journal = await fs.readFile(rpc.fileOf('scope'), 'utf8')
  assert.match(journal, /rpc_acked/)
  assert.doesNotMatch(journal, /rpc_error/)
})

test('独立 worker ACK 后 RPC 外层超时同样只留 orphan', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-worker-timeout-'))
  const worker = {
    supportsAck: true,
    async execute(_method, _args, { onAck }) {
      onAck()
      return new Promise(() => {})
    },
  }
  const rpc = createRunnerRpc({ root, worker, timeoutMs: 20 })
  await assert.rejects(
    () => rpc.call('scope', { requestId: 'timeout', taskId: 'task', method: 'runText', args: { prompt: '任务' } }),
    (error) => error.code === 'RUNNER_RPC_TIMEOUT_AFTER_ACK' && error.uncertainOutcome,
  )
  assert.equal((await rpc.inspect('scope')).orphaned, 1)
  const journal = await fs.readFile(rpc.fileOf('scope'), 'utf8')
  assert.doesNotMatch(journal, /rpc_error/)
})
