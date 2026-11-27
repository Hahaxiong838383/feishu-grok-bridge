import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { createGrokRunner } from '../lib/grok-runner.mjs'
import { createLiveSessionTracker, isRetriableRunError, isRetriableSessionError } from '../lib/grok-session.mjs'

const oldId = 'lifecycle-test-session'
const seed = '首轮部分结果'
const latest = '最新结果'.repeat(1100)
const fail = (stderr, stdout = '') => ({ stderr, stdout, code: 1 })
const limit = (partial) => fail('Max turns reached', partial)

async function fixture(context, outcomes, { sticky = false, rounds = 1 } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-lifecycle-'))
  const settings = {
    HOME: root, GROK_HOME: path.join(root, '.grok'), GROK_CONTINUE_ON_MAX_TURNS: String(rounds),
    GROK_TIMEOUT_MIN_MS: '30000', GROK_TIMEOUT_MAX_MS: '30000',
  }
  const saved = {}
  for (const [key, value] of Object.entries(settings)) {
    saved[key] = process.env[key]
    process.env[key] = value
  }
  const children = []
  context.after(async () => {
    for (const child of children) {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await fs.rm(root, { recursive: true, force: true })
  })
  if (sticky) await fs.mkdir(path.join(settings.GROK_HOME, 'sessions', encodeURIComponent(root), oldId), { recursive: true })
  let entry = { sessionId: oldId }
  const calls = []
  const writes = []
  const live = createLiveSessionTracker()
  const runner = createGrokRunner({
    liveTracker: live,
    spawn(_bin, args) {
      const outcome = outcomes[calls.length]
      calls.push({ flag: args.at(-2), sid: args.at(-1), prompt: args[1] })
      assert.ok(outcome, 'unexpected additional spawn')
      const child = typeof outcome === 'function' ? outcome() : spawn(process.execPath, ['-e',
        'const result = JSON.parse(process.argv[1]); process.stdout.write(result.stdout || ""); process.stderr.write(result.stderr || ""); process.exitCode = result.code || 0',
        JSON.stringify(outcome),
      ], { cwd: root, env: { HOME: root } })
      children.push(child)
      return child
    },
  })
  const mapStore = {
    resolveEntry: async () => ({ entry }),
    setEntry: async (_key, next) => { writes.push(next); entry = next },
  }
  const run = (options) => runner.runGrok('执行任务', {
    cwd: root, chatId: 'test-chat', sessionKey: 'test-key',
    mapStore,
    ...options,
  })
  return { calls, live, run, mapStore, writes }
}

for (const race of [true, false]) {
  test('并发 sticky：' + (race ? '第二笔预检已过，spawn 前撞锁' : '第二笔预检撞锁') + '，不重做', { timeout: 5000 }, async (context) => {
    const preflightPassed = Promise.withResolvers()
    const firstSpawned = Promise.withResolvers()
    const probe = await fixture(context, [
      () => spawn(process.execPath, ['-e', 'process.stdout.write("first"); process.stdin.resume()'], { env: {} }),
      { stdout: 'unexpected replay' },
    ], { sticky: true })
    if (race) {
      const readFile = fs.readFile
      context.mock.method(fs, 'readFile', async (file, ...args) => {
        if (path.basename(file) === 'models_cache.json') {
          preflightPassed.resolve()
          await firstSpawned.promise
        }
        return readFile(file, ...args)
      })
    }
    const first = probe.run({
      mapStore: {
        ...probe.mapStore,
        async resolveEntry() {
          if (race) await preflightPassed.promise
          return probe.mapStore.resolveEntry()
        },
      },
      onChildSpawn: firstSpawned.resolve,
    })
    if (!race) await firstSpawned.promise
    let attempts = 0
    const second = probe.run({ model: 'fixture-model', sessionRuntime: {
      wasStopRequested() { attempts++; return false },
      registerChild() {},
    } })
    try {
      await assert.rejects(second, { code: 'H_AWAITING_CONFIRMATION', incompleteReason: 'session_in_use', retryable: false })
      assert.equal(attempts, race ? 1 : 0)
      assert.deepEqual(probe.calls.map(({ flag, sid }) => [flag, sid]), [['-r', oldId]])
      assert.deepEqual(probe.writes, [])
      assert.equal(probe.live.has(oldId), true)
    } finally {
      const child = await firstSpawned.promise
      child.stdin.end()
      assert.equal(await first, 'first')
    }
    assert.equal(probe.live.size(), 0)
  })
}

test('只有磁盘占用、没有本地 child 时仍可按原策略换 SID', async (context) => {
  const probe = await fixture(context, [{ stdout: '新会话' }], { sticky: true })
  await fs.writeFile(path.join(process.env.GROK_HOME, 'active_sessions.json'), JSON.stringify([oldId]))
  assert.equal(await probe.run(), '新会话')
  assert.equal(probe.writes.length, 1)
  assert.equal(probe.writes[0].reason, 'preflight_in_use')
  assert.notEqual(probe.writes[0].sessionId, oldId)
  assert.deepEqual(probe.calls.map(({ flag, sid }) => [flag, sid]), [['-s', probe.writes[0].sessionId]])
})

for (const [name, sticky, firstFailure, flags] of [
  ['new', false, null, ['-s', '-r']],
  ['sticky', true, null, ['-r', '-r']],
  ['sticky miss', true, fail('session not found'), ['-r', '-s', '-r']],
  ['sticky conflict', true, fail('already in use'), ['-r', '-s', '-r']],
]) {
  test(name + '：续跑耗尽抛出完整 partial，且不再启动', async (context) => {
    const outcomes = firstFailure ? [firstFailure] : []
    const probe = await fixture(context, [...outcomes, limit(seed), limit(latest)], { sticky })
    await assert.rejects(probe.run(), (error) => {
      assert.equal(error.code, 'GROK_PARTIAL')
      assert.equal(error.partialOutput, latest)
      assert.equal(error.incompleteReason, 'continue_exhausted')
      assert.equal(error.retryable, false)
      assert.equal(isRetriableRunError(error), false)
      return true
    })
    assert.deepEqual(probe.calls.map(({ flag }) => flag), flags)
    const sid = probe.calls.at(-1).sid
    assert.equal(sid, probe.calls.at(-2).sid)
    assert.equal(sid === oldId, !firstFailure || name === 'sticky miss')
    assert.ok(probe.calls.at(-1).prompt.includes(seed))
    assert.equal(probe.live.size(), 0)
  })
}

for (const [sticky, reason] of [[true, 'Not signed in'], [false, 'already in use']]) {
  test(reason + '：mint 后保留片段，不额外引入重试', async (context) => {
    const probe = await fixture(context, [fail(reason), limit(seed)], { sticky })
    await assert.rejects(probe.run(), {
      code: 'GROK_PARTIAL', partialOutput: seed, incompleteReason: 'continue_exhausted', retryable: false,
    })
    assert.equal(probe.calls.length, 2)
    assert.notEqual(probe.calls[1].sid, oldId)
  })
}

for (const rounds of [1, 0]) {
  test('保留首轮片段，不额外重放 sticky：续跑预算 ' + rounds, async (context) => {
    const probe = await fixture(context, [limit(seed), limit('')], { sticky: true, rounds })
    await assert.rejects(probe.run(), { code: 'GROK_PARTIAL', partialOutput: seed, incompleteReason: 'continue_exhausted' })
    assert.equal(probe.calls.length, 1 + rounds)
  })
}

test('没有部分结果时保留最后的失败，不伪造 partial', async (context) => {
  const probe = await fixture(context, [limit(''), fail('connection reset before message completed')])
  await assert.rejects(probe.run(), (error) => {
    assert.match(error.message, /connection reset/)
    assert.notEqual(error.code, 'GROK_PARTIAL')
    return true
  })
  assert.equal(probe.calls.length, 2)
})

test('真实超时子进程：TERM 后继续收尾，close 后才允许同 sid 续跑', { timeout: 5000 }, async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const ready = Promise.withResolvers()
  const termHandled = Promise.withResolvers()
  const signals = []
  let firstChild, closed = false
  const probe = await fixture(context, [() => {
    firstChild = spawn(process.execPath, ['-e', [
      "process.on('SIGTERM', () => process.stdout.write('收尾片段'))",
      'process.stdin.resume()',
      "process.stdout.write('ready')",
    ].join(';')], { env: {} })
    const kill = firstChild.kill.bind(firstChild)
    firstChild.kill = (signal) => { signals.push(signal); return kill(signal) }
    firstChild.once('close', () => { closed = true })
    return firstChild
  }, { stdout: '完成' }])
  const result = probe.run({ onProgress(text) {
    if (text.includes('ready')) ready.resolve()
    if (text.includes('收尾片段')) termHandled.resolve()
  } })
  await ready.promise
  context.mock.timers.tick(30000)
  await termHandled.promise
  assert.equal(closed, false)
  assert.equal(probe.live.has(oldId), true)
  assert.equal(probe.calls.length, 1)
  firstChild.stdin.end()
  assert.equal(await result, '完成\n\n（已自动续跑 1 轮）')
  assert.equal(closed, true)
  assert.equal(probe.calls[1].sid, oldId)
  assert.ok(probe.calls[1].prompt.includes('收尾片段'))
  context.mock.timers.tick(10000)
  assert.deepEqual(signals, ['SIGTERM'])
  assert.equal(probe.live.size(), 0)
})

for (const continuing of [false, true]) {
  test('无 close：' + (continuing ? '续跑不吞 unknown 和前轮片段' : 'sticky 不回退同 sid') + '，迟到 close 才释放', { timeout: 5000 }, async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] })
    const started = Promise.withResolvers()
    const signals = []
    const stalled = new EventEmitter()
    stalled.stdout = new PassThrough()
    stalled.stderr = new PassThrough()
    stalled.kill = (signal) => {
      signals.push(signal)
      stalled.emit('error', new Error('signal delivery failed'))
      return false
    }
    const probe = await fixture(context, [
      ...(continuing ? [limit(seed)] : []),
      () => { started.resolve(); return stalled },
      { stdout: '独立运行' },
    ], { sticky: true })
    const failure = assert.rejects(probe.run(), (error) => {
      assert.equal(error.code, 'H_AWAITING_CONFIRMATION')
      assert.equal(error.terminationState, 'unknown')
      assert.equal(error.partialOutput, continuing ? seed : '本轮片段')
      assert.equal(error.retryable, false)
      assert.equal(isRetriableRunError(error), false)
      return true
    })
    await started.promise
    if (!continuing) stalled.stdout.write('本轮片段')
    context.mock.timers.tick(30000)
    stalled.emit('exit', null, 'SIGTERM')
    context.mock.timers.tick(2000)
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL'])
    context.mock.timers.tick(2000)
    await failure
    assert.equal(probe.calls.length, continuing ? 2 : 1)
    assert.equal(probe.live.has(oldId), true)
    const before = probe.calls.length
    await assert.rejects(probe.run(), {
      code: 'H_AWAITING_CONFIRMATION', retryable: false, terminationState: 'unknown', incompleteReason: 'termination_unknown',
    })
    assert.equal(probe.calls.length, before)
    assert.deepEqual(probe.writes, [])
    assert.equal(probe.live.has(oldId), true)
    stalled.emit('close', 1)
    assert.equal(await probe.run(), '独立运行')
    assert.equal(probe.calls.at(-1).sid, oldId)
    assert.equal(probe.live.size(), 0)
    probe.live.add(oldId)
    stalled.emit('close', 1)
    assert.equal(probe.live.has(oldId), true)
    probe.live.delete(oldId)
  })
}

test('共享 tracker 按引用释放；结构化终态优先于可重试关键词', () => {
  const live = createLiveSessionTracker()
  live.add(oldId)
  live.add(oldId)
  live.delete(oldId)
  assert.equal(live.has(oldId), true)
  live.delete(oldId)
  assert.equal(live.size(), 0)
  for (const code of ['GROK_PARTIAL', 'H_AWAITING_CONFIRMATION']) {
    const error = Object.assign(new Error('grok timeout; reqwest error stream'), { code, isTimeout: true })
    assert.equal(isRetriableSessionError(error), false)
    assert.equal(isRetriableRunError(error), false)
  }
})
