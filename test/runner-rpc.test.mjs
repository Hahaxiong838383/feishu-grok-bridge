import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createRunnerRpc, createRunnerRpcWorker } from '../lib/runner-rpc.mjs'
import { estimateRunnerRpcTimeoutMs } from '../lib/runner-timeout.mjs'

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
      record: {
        requestId: 'r1',
        taskId: 't1',
        method: 'runText',
        args: {
          prompt: 'http://127.0.0.1/callback?code=secret-code&state=secret-state 授权后的地址栏 Authorization: Bearer TK-rpc-0099',
          options: { chatId: 'chat-1', sessionKey: 'session-1', taskMode: { mode: 'full' } },
        },
      },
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
  const [orphan] = await restarted.orphans('scope')
  // Bearer 那段是回归锚：旧正则只吃掉 "Bearer" 这个词，真 token 会留在摘要里
  assert.equal(orphan.taskSummary, '[URL已脱敏] 授权后的地址栏 Authorization=[已脱敏]')
  assert.ok(orphan.requestedAt)
  assert.match(orphan.replayRecord.prompt, /secret-code/)
  assert.equal(orphan.replayRecord.receiveId, 'chat-1')
  assert.equal(orphan.replayRecord.sessionKey, 'session-1')
  assert.equal(orphan.replayRecord.taskMode, 'full')
})

test('内部新会话初始化可显式禁止 orphan 自动重放', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-no-replay-'))
  const rpc = createRunnerRpc({ root, worker: { execute: async () => 'unused' } })
  const file = rpc.fileOf('scope')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, [
    JSON.stringify({
      v: 1, seq: 1, eventId: 'e1', type: 'rpc_requested', requestId: 'new-session', ts: new Date().toISOString(),
      record: {
        requestId: 'new-session',
        taskId: 'new-session',
        method: 'runText',
        args: {
          prompt: '【系统新会话初始化】',
          options: { chatId: 'chat-1', sessionKey: 'session-1', replayable: false },
        },
      },
    }),
    JSON.stringify({
      v: 1, seq: 2, eventId: 'e2', type: 'rpc_acked', requestId: 'new-session', ts: new Date().toISOString(),
    }),
    '',
  ].join('\n'), { mode: 0o600 })

  const restarted = createRunnerRpc({ root, worker: { execute: async () => 'unused' } })
  const [orphan] = await restarted.orphans('scope')
  assert.equal(orphan.replayRecord, null)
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
  let markStarted
  const started = new Promise((resolve) => { markStarted = resolve })
  const worker = {
    execute: async (method) => {
      if (method === 'cancel') return { ok: true }
      markStarted()
      return new Promise((resolve) => { release = resolve })
    },
  }
  const rpc = createRunnerRpc({ root, worker, maxPending: 1, timeoutMs: 20 })
  const first = rpc.call('scope', { requestId: 'r1', taskId: 't1', method: 'runText', args: { prompt: '慢任务' } })
  const firstTimedOut = assert.rejects(first, (error) => error.code === 'RUNNER_RPC_TIMEOUT')
  await started
  await assert.rejects(
    () => rpc.call('scope', { requestId: 'r2', taskId: 't2', method: 'runText', args: { prompt: '超额' } }),
    (error) => error.code === 'RUNNER_RPC_BACKPRESSURE',
  )
  await firstTimedOut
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

test('Runner RPC 使用任务级超时并把同一租约传给独立 worker', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-dynamic-timeout-'))
  let forwardedTimeout = null
  const worker = {
    async execute(_method, _args, options) {
      forwardedTimeout = options.timeoutMs
      await new Promise((resolve) => setTimeout(resolve, 35))
      return 'ok'
    },
  }
  const rpc = createRunnerRpc({ root, worker, timeoutMs: 20 })
  assert.equal(await rpc.call('scope', {
    requestId: 'dynamic', taskId: 'task', method: 'runText', args: { prompt: '任务' }, timeoutMs: 80,
  }), 'ok')
  assert.equal(forwardedTimeout, 80)
  const journal = await fs.readFile(rpc.fileOf('scope'), 'utf8')
  assert.match(journal, /"timeoutMs":80/)
})

test('Grok RPC 租约覆盖首轮和全部自动续跑，固定 40 分钟不再提前杀任务', () => {
  const previous = process.env.GROK_CONTINUE_ON_MAX_TURNS
  process.env.GROK_CONTINUE_ON_MAX_TURNS = '3'
  try {
    const timeoutMs = estimateRunnerRpcTimeoutMs('全量读取 P2 表并完成分析', {
      engine: 'grok', taskMode: { mode: 'full' }, minimumMs: 40 * 60_000, graceMs: 2 * 60_000,
    })
    assert.equal(timeoutMs, 122 * 60_000)
  } finally {
    if (previous === undefined) delete process.env.GROK_CONTINUE_ON_MAX_TURNS
    else process.env.GROK_CONTINUE_ON_MAX_TURNS = previous
  }
})
