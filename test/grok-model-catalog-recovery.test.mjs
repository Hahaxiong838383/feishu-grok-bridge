import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { createGrokRunner } from '../lib/grok-runner.mjs'
import { createLiveSessionTracker } from '../lib/grok-session.mjs'
import { presentTaskFailure } from '../lib/task-failure.mjs'

const MODEL = 'grok-4.7'
const UNKNOWN = `Couldn't set model '${MODEL}': Invalid params: "unknown model id". Run 'grok models' to see available models.`
const SESSION_ID = '28ad4e25-ec1e-418a-960e-ad7f08d05f95'

async function fixture(context, { outcomes, cached = true, resume = false, waitForRetry } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-model-catalog-'))
  const cwd = path.join(root, 'workspace')
  const grokHome = path.join(root, '.grok')
  await fs.mkdir(cwd, { recursive: true })
  await fs.mkdir(grokHome, { recursive: true })
  await fs.writeFile(path.join(grokHome, 'models_cache.json'), JSON.stringify({ models: cached ? { [MODEL]: {} } : {} }))
  if (resume) await fs.mkdir(path.join(grokHome, 'sessions', encodeURIComponent(cwd), SESSION_ID), { recursive: true })
  const environment = ['HOME', 'GROK_BIN', 'GROK_CONTINUE_ON_MAX_TURNS', 'GROK_FORCE_MEMORY_ON_FULL']
  const saved = Object.fromEntries(environment.map((key) => [key, process.env[key]]))
  process.env.HOME = root
  process.env.GROK_BIN = '/fake/grok'
  process.env.GROK_CONTINUE_ON_MAX_TURNS = '0'
  process.env.GROK_FORCE_MEMORY_ON_FULL = '0'
  context.after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await fs.rm(root, { recursive: true, force: true })
  })
  const calls = []
  const updates = []
  const waits = []
  const logs = []
  const mapStore = {
    resolveEntry: async () => ({ entry: { sessionId: SESSION_ID } }),
    setEntry: async (_key, entry) => updates.push(entry),
  }
  const runner = createGrokRunner({
    spawn: (binary, args) => {
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdio = []
      child.kill = () => true
      const outcome = outcomes[calls.length] || { code: 0, stdout: 'done' }
      calls.push({ binary, args: [...args] })
      queueMicrotask(() => {
        if (outcome.stdout) child.stdout.write(outcome.stdout)
        if (outcome.stderr) child.stderr.write(outcome.stderr)
        child.emit('close', outcome.code)
      })
      return child
    },
    waitForModelCatalogRetry: async () => {
      waits.push('retry')
      await waitForRetry?.()
    },
    liveTracker: createLiveSessionTracker(),
    archiveSessionDir: async () => ({ ok: true }),
    log: (...values) => logs.push(values),
  })
  const run = (options = {}) => runner.runGrok('仅回复 done，不调用任何工具', {
    sessionKey: 'test:model-catalog',
    chatId: 'test-chat',
    cwd,
    mapStore,
    model: MODEL,
    historyText: '',
    sessionRuntime: null,
    taskMode: { mode: 'full', maxTurns: 10, reason: 'test' },
    ...options,
  })
  return { run, calls, updates, waits, logs }
}

test('启动目录短断后仅重试一次，模型和 sticky resume 参数不变，不重置会话', async (context) => {
  const probe = await fixture(context, {
    resume: true,
    outcomes: [{ code: 1, stderr: UNKNOWN }, { code: 0, stdout: 'done' }],
  })
  assert.equal(await probe.run(), 'done')
  assert.equal(probe.calls.length, 2)
  assert.deepEqual(probe.calls[0], probe.calls[1])
  assert.equal(probe.calls[0].args[probe.calls[0].args.indexOf('-m') + 1], MODEL)
  assert.equal(probe.calls[0].args[probe.calls[0].args.indexOf('-r') + 1], SESSION_ID)
  assert.deepEqual(probe.updates, [], '目录恢复不得触发 mint、归档或修改会话映射')
  assert.equal(probe.waits.length, 1)
})

test('目录持续失败最多两次启动，绕过通用同 sid 重放并返回可区分的中文故障', async (context) => {
  const probe = await fixture(context, {
    resume: true,
    outcomes: [{ code: 1, stderr: UNKNOWN }, { code: 1, stderr: UNKNOWN }],
  })
  await assert.rejects(probe.run(), (error) => {
    assert.equal(error.code, 'MODEL_CATALOG_UNAVAILABLE')
    assert.equal(error.isModelSelectionFailure, true)
    const shown = presentTaskFailure(error.message)
    assert.equal(shown.kind, 'model_catalog_unavailable')
    assert.match(shown.body, /自动恢复一次/)
    assert.match(shown.body, /没有切换模型或清空会话/)
    assert.doesNotMatch(shown.body, /grok models|unknown model id/)
    return true
  })
  assert.equal(probe.calls.length, 2, '不得再走 -s 派生重试')
  assert.deepEqual(probe.updates, [])
})

test('恢复尝试撞上旧进程残留锁时保留目录根因，不把产品专家切到新会话', async (context) => {
  const probe = await fixture(context, {
    resume: true,
    outcomes: [{ code: 1, stderr: UNKNOWN }, { code: 1, stderr: `Session ID ${SESSION_ID} is already in use.` }],
  })
  await assert.rejects(probe.run(), (error) => {
    assert.equal(error.code, 'MODEL_CATALOG_UNAVAILABLE')
    assert.equal(presentTaskFailure(error.message).kind, 'model_catalog_unavailable')
    assert.doesNotMatch(error.message, /already in use/)
    return true
  })
  assert.equal(probe.calls.length, 2)
  assert.deepEqual(probe.updates, [])
})

test('新会话目录恢复也保持同一 -s，不创建第三次任务', async (context) => {
  const probe = await fixture(context, {
    outcomes: [{ code: 1, stderr: UNKNOWN }, { code: 0, stdout: 'done' }],
  })
  assert.equal(await probe.run(), 'done')
  assert.equal(probe.calls.length, 2)
  assert.deepEqual(probe.calls[0].args, probe.calls[1].args)
  assert.equal(probe.calls[0].args[probe.calls[0].args.indexOf('-s') + 1], SESSION_ID)
})

test('没有目录存在性证据时不把无效模型误报为网络短断，也不重放 sticky 任务', async (context) => {
  const probe = await fixture(context, {
    cached: false,
    resume: true,
    outcomes: [{ code: 1, stderr: UNKNOWN }],
  })
  await assert.rejects(probe.run(), (error) => {
    assert.match(error.message, /unknown model id/)
    assert.notEqual(error.code, 'MODEL_CATALOG_UNAVAILABLE')
    return true
  })
  assert.equal(probe.calls.length, 1)
  assert.deepEqual(probe.waits, [])
  assert.deepEqual(probe.updates, [])
})

test('任务已有正文时不能按启动期故障重跑，避免重放副作用', async (context) => {
  const probe = await fixture(context, {
    outcomes: [{ code: 1, stderr: UNKNOWN, stdout: '已执行工具并得到结果' }],
  })
  await assert.rejects(probe.run(), /unknown model id/)
  assert.equal(probe.calls.length, 1)
  assert.deepEqual(probe.waits, [])
})

test('业务报错提及 unknown model id 但不是 CLI 启动校验，不进行恢复', async (context) => {
  const probe = await fixture(context, {
    outcomes: [{ code: 1, stderr: `工具返回错误：${UNKNOWN}` }],
  })
  await assert.rejects(probe.run(), /unknown model id/)
  assert.equal(probe.calls.length, 1)
  assert.deepEqual(probe.waits, [])
})

test('明确的上游鉴权失败保留原分类，不被目录恢复吞掉', async (context) => {
  const probe = await fixture(context, {
    resume: true,
    outcomes: [{ code: 1, stderr: `${UNKNOWN}\n[account-probe] 上游 401 unauthorized` }],
  })
  await assert.rejects(probe.run(), (error) => {
    assert.equal(presentTaskFailure(error.message).kind, 'provider_auth')
    return true
  })
  assert.equal(probe.calls.length, 1)
  assert.deepEqual(probe.waits, [])
})

test('等待恢复期间用户停止，下一次启动前检查停止状态，不继续发起任务', async (context) => {
  let stopped = false
  const probe = await fixture(context, {
    outcomes: [{ code: 1, stderr: UNKNOWN }],
    waitForRetry: () => { stopped = true },
  })
  await assert.rejects(probe.run({
    sessionRuntime: {
      wasStopRequested: () => stopped,
      registerChild: () => {},
    },
  }), /stopped by user/)
  assert.equal(probe.calls.length, 1)
  assert.equal(probe.waits.length, 1)
})

test('恢复等待超过剩余预算时不再启动，也不得宣称已完成第二次尝试', async (context) => {
  const originalNow = Date.now
  context.after(() => { Date.now = originalNow })
  const probe = await fixture(context, {
    outcomes: [{ code: 1, stderr: UNKNOWN }],
    waitForRetry: () => { Date.now = () => originalNow() + 60 * 60_000 },
  })
  await assert.rejects(probe.run(), (error) => {
    assert.notEqual(error.code, 'MODEL_CATALOG_UNAVAILABLE')
    assert.doesNotMatch(error.message, /已尝试同模型恢复一次/)
    return true
  })
  assert.equal(probe.calls.length, 1)
})

test('普通成功任务不等待且只执行一次', async (context) => {
  const probe = await fixture(context, { outcomes: [{ code: 0, stdout: 'done' }] })
  assert.equal(await probe.run(), 'done')
  assert.equal(probe.calls.length, 1)
  assert.deepEqual(probe.waits, [])
})
