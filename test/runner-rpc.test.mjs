import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { boundedRequestId, createRunnerRpc, createRunnerRpcWorker } from '../lib/runner-rpc.mjs'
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

// ---------- boundedRequestId：2026-08-12 晨报冻结事故的防再犯 ----------
// 事故形态：fireDaily 的 taskId=sched-<uid≤32>-<defHash≤32>-<时间戳>，前缀恰好
// ≥50，旧 slice(0,50) 把时间戳整段切掉 → 跨天同 requestId → call() 已完成重放
// 把首日结果当缓存天天送（杨平晨报 8-07 首跑后连播 6 天）。
// 样本必须用真实长度（uid 12 字符、defHash 40 hex），并先锚定「旧行为确实碰撞」，
// 防止样本失真后测试恒绿（判据要落在死亡区间里，不是随便两个长串）。

const DEATH_UID = 'u-01481f4a32'
const DEATH_DEFHASH = 'df88838f54fec4769966b38ab545d05cd6181428'
const dailyTaskId = (ts) =>
  `sched-${String(DEATH_UID).slice(0, 32)}-${String(DEATH_DEFHASH).slice(0, 32)}-${ts}`.slice(0, 128)

test('boundedRequestId：daily 跨天异键（旧 slice 行为在同一样本上必碰撞）', () => {
  const dayOne = dailyTaskId(1786496429364)
  const dayTwo = dailyTaskId(1786582829364)
  // 死亡区间锚：这组样本在旧行为下就是同一个键——样本若失真，这行先红
  assert.equal(dayOne.slice(0, 50), dayTwo.slice(0, 50))
  const k1 = boundedRequestId(dayOne)
  const k2 = boundedRequestId(dayTwo)
  assert.notEqual(k1, k2, '跨天必须生成不同请求键')
  assert.ok(k1.length <= 50 && k2.length <= 50)
  assert.equal(k1, boundedRequestId(dayOne), '同串必须稳定同键（重启容灾重放语义）')
})

test('boundedRequestId：短键原样透传、空值返回空串', () => {
  assert.equal(boundedRequestId('sched-once-11111111222244448888555555555555'), 'sched-once-11111111222244448888555555555555')
  const uuid = '123e4567-e89b-42d3-a456-426614174000'
  assert.equal(boundedRequestId(uuid), uuid)
  assert.equal(boundedRequestId(''), '')
  assert.equal(boundedRequestId(null), '')
})

test('boundedRequestId：验收探针长 requestId 下不同 probe 异键（旧行为同样碰撞）', () => {
  const requestId = 'fairness-acceptance-20260812-round-001-full-suite'
  const raw1 = `accept-${requestId}-probe-1`
  const raw2 = `accept-${requestId}-probe-2`
  assert.equal(raw1.slice(0, 50), raw2.slice(0, 50))
  assert.notEqual(boundedRequestId(raw1), boundedRequestId(raw2))
})

test('daily 跨天经 boundedRequestId 后不再命中重放缓存，重启后同天仍重放', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-daily-'))
  let calls = 0
  const adapter = {
    runText: async () => { calls += 1; return `第${calls}天的真实结果` },
    run: async () => ({}), resume: async () => ({}), cancel: () => ({ ok: true }), lifecycle: () => null, progress: () => null,
  }
  const rpc = createRunnerRpc({ root, worker: createRunnerRpcWorker({ adapter }) })
  const d1 = await rpc.call('scope', { requestId: boundedRequestId(dailyTaskId(1786496429364)), taskId: 't1', method: 'runText', args: { prompt: '晨报' } })
  const d2 = await rpc.call('scope', { requestId: boundedRequestId(dailyTaskId(1786582829364)), taskId: 't2', method: 'runText', args: { prompt: '晨报' } })
  assert.equal(d1, '第1天的真实结果')
  assert.equal(d2, '第2天的真实结果', '第二天必须真跑，不得重放首日缓存')
  assert.equal(calls, 2)
  // 同一天（同串）重放语义必须保留：bridge 重启后同请求不得重跑
  const d2Replay = await rpc.call('scope', { requestId: boundedRequestId(dailyTaskId(1786582829364)), taskId: 't2', method: 'runText', args: { prompt: '晨报' } })
  assert.equal(d2Replay, '第2天的真实结果')
  assert.equal(calls, 2, '同串重放不得触发第三次执行')
})


test('派发保持：run 在 waitForRelease 放行前不碰 worker；status 不受保持影响（2026-09-06 4b）', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-hold-'))
  let release, markHeld
  const gate = new Promise((resolve) => { release = resolve })
  const held = new Promise((resolve) => { markHeld = resolve })
  const dispatchHold = {
    async waitForRelease(tag) {
      markHeld(tag)
      await gate
      return { held: true, waitedMs: 1 }
    },
    snapshot: () => ({}),
  }
  let executed = 0
  const worker = {
    execute: async (method, args) => {
      executed += 1
      return method === 'status' ? { status: 'idle' } : `完成:${args.prompt}`
    },
  }
  const rpc = createRunnerRpc({ root, worker, dispatchHold })
  const p = rpc.call('scope', { requestId: 'held-1', taskId: 't1', method: 'runText', args: { prompt: '排队' } })
  try {
    assert.equal(await Promise.race([held, p]), 'runText:held-1')
    assert.equal(executed, 0, '保持未撤，worker 不该被调用')
    assert.deepEqual(await rpc.call('scope', { requestId: 's-1', taskId: 't1', method: 'status', args: { taskId: 't1' } }), { status: 'idle' }, 'status 不排队')
  } finally {
    release()
  }
  assert.equal(await p, '完成:排队')
  assert.equal(executed, 2)
})

test('孤儿明细与过期回收：listOrphans 给年龄；expireOrphans 只回收超过阈值的、写 RUNNER_RPC_EXPIRED、幂等（2026-09-11）', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-orphan-expire-'))
  const worker = {
    supportsAck: true,
    async execute(_method, _args, { onAck }) {
      onAck()
      return new Promise(() => {})
    },
  }
  const logs = []
  const rpc = createRunnerRpc({ root, worker, timeoutMs: 20, log: (...a) => logs.push(a.join(' ')) })
  await assert.rejects(
    () => rpc.call('scope', { requestId: 'stuck-1', taskId: 'task-1', method: 'runText', args: { prompt: '任务' } }),
    (error) => error.code === 'RUNNER_RPC_TIMEOUT_AFTER_ACK',
  )
  // The timeout can reach the caller while the worker's ACK is still being written.
  assert.equal((await rpc.inspect('scope')).orphaned, 1)
  const listed = rpc.listOrphans({ now: Date.now() + 5_000 })
  assert.equal(listed.total, 1)
  assert.equal(listed.items[0].requestId, 'stuck-1')
  assert.equal(listed.items[0].taskId, 'task-1')
  assert.ok(listed.items[0].ageMs >= 5_000, `ageMs 应按 ackedAt 计算，得到 ${listed.items[0].ageMs}`)
  assert.equal(Object.hasOwn(listed.items[0], 'prompt'), false, '明细不能带 prompt')

  // 负锚：阈值没到，一条都不回收，日志里不能有 rpc_error
  assert.deepEqual(await rpc.expireOrphans({ olderThanMs: 24 * 3_600_000 }), [])
  assert.doesNotMatch(await fs.readFile(rpc.fileOf('scope'), 'utf8'), /rpc_error/)
  assert.equal((await rpc.inspect('scope')).orphaned, 1)

  // 超过阈值：回收一条，状态收口，事件带 RUNNER_RPC_EXPIRED
  const expired = await rpc.expireOrphans({ olderThanMs: 1_000, now: Date.now() + 10_000 })
  assert.equal(expired.length, 1)
  assert.equal(expired[0].requestId, 'stuck-1')
  assert.equal((await rpc.inspect('scope')).orphaned, 0)
  assert.equal(rpc.listOrphans().total, 0)
  const journal = await fs.readFile(rpc.fileOf('scope'), 'utf8')
  assert.match(journal, /rpc_error/)
  assert.match(journal, /RUNNER_RPC_EXPIRED/)
  assert.ok(logs.some((line) => line.includes('runner rpc orphan expired')))

  // 幂等：再扫一遍什么都不做
  assert.deepEqual(await rpc.expireOrphans({ olderThanMs: 0, now: Date.now() + 20_000 }), [])
})

test('过期回收不碰活句柄：仍在 inflight 的 running 请求不算孤儿也不会被过期', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-orphan-live-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  let markStarted, release
  const started = new Promise((resolve) => { markStarted = resolve })
  const work = new Promise((resolve) => { release = resolve })
  const worker = {
    supportsAck: true,
    execute(_method, _args, { onAck }) {
      onAck()
      markStarted()
      return work
    },
  }
  const rpc = createRunnerRpc({ root, worker, timeoutMs: 60_000 })
  const pending = rpc.call('scope', { requestId: 'live-1', taskId: 'task-live', method: 'runText', args: { prompt: '任务' } })
  try {
    await Promise.race([started, pending])
    // inspect 等待此前入队的 ACK 落盘；此刻必须真的有一条 running 请求。
    const state = await rpc.inspect('scope')
    assert.equal(state.running, 1)
    assert.equal(state.inflight, 1)
    assert.equal(rpc.listOrphans().total, 0)
    assert.deepEqual(await rpc.expireOrphans({ olderThanMs: 0, now: Date.now() + 99_000_000 }), [])
  } finally {
    release('done')
    assert.equal(await pending, 'done')
  }
  assert.equal((await rpc.inspect('scope')).running, 0)
})

test('出口探针判死时，run 在派发前被拦（worker 一次都不被调用）', async () => {
  const calls = []
  const worker = {
    supportsAck: false,
    execute: async (method) => {
      calls.push(method)
      return { ok: true }
    },
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-runner-rpc-egress-'))
  const rpc = createRunnerRpc({
    worker,
    root: dir,
    egressHealth: { isDown: () => true },
  })
  await assert.rejects(
    () => rpc.call({ appId: 'a', uid: 'u' }, { requestId: 'r1', taskId: 't1', method: 'run', args: {} }),
    (err) => err.code === 'EGRESS_DOWN' && /H_EGRESS_DOWN/.test(err.message),
  )
  assert.deepEqual(calls, [], 'worker 不应被调用')
  // 负锚：探针健康时照常派发
  const rpc2 = createRunnerRpc({ worker, root: dir, egressHealth: { isDown: () => false } })
  await rpc2.call({ appId: 'a', uid: 'u' }, { requestId: 'r2', taskId: 't2', method: 'run', args: {} })
  assert.deepEqual(calls, ['run'])
  await fs.rm(dir, { recursive: true, force: true })
})

test('同一代理 Grok TLS 超时仅拦 Grok，Antigravity 定时 runText 仍派发一次', async (t) => {
  const { createEngineEgress } = await import('../lib/egress-health.mjs')
  const egress = createEngineEgress({
    proxy: 'http://localhost:10808', gate: true, failThreshold: 2,
    connect: async () => ({
      write() {}, destroy() {}, async readLine() { return 'HTTP/1.1 200' },
      async startTls(host) { if (host === 'cli-chat-proxy.grok.com') throw Error('tls timeout') },
    }),
  })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'engine-egress-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  let dispatched = 0
  const worker = { supportsAck: false, execute: async () => { dispatched++; return { ok: true } } }
  const submit = async engine => {
    const egressHealth = egress.forEngine(engine)
    await egressHealth.probeOnce()
    await egressHealth.probeOnce()
    return createRunnerRpc({ worker, root, egressHealth }).call(
      engine + ':u', { requestId:'job', taskId:'daily', method:'runText', args:{} },
    )
  }
  await assert.rejects(submit('grok'), { code: 'EGRESS_DOWN' })
  assert.equal(dispatched, 0)
  await submit('antigravity')
  assert.equal(dispatched, 1)
})
