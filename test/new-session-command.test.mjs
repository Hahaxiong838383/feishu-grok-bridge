import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildNewSessionInitPrompt,
  buildNewSessionSuccessBody,
  engineCliLabel,
  executeNewSessionCommand,
} from '../lib/new-session-command.mjs'

function createMapStore(initial = {}) {
  const map = structuredClone(initial)
  return {
    map,
    async get(key) {
      return map[key] ? structuredClone(map[key]) : null
    },
    async setEntry(key, entry) {
      map[key] = { ...entry, updatedAt: 'now' }
      return map[key]
    },
    async update(fn) {
      return fn(map)
    },
  }
}

function baseDeps(overrides = {}) {
  const mapStore = overrides.mapStore || createMapStore({ sk: { sessionId: 'old-session', reason: 'old' } })
  const history = []
  const clears = []
  return {
    engine: 'grok',
    sessionKey: 'sk',
    chatId: 'oc_chat',
    cwd: '/tmp/workspace',
    mapStore,
    sessionRuntime: { clearStop: (key) => clears.push(key) },
    appendHistory: async (...args) => history.push(args),
    historyDir: '/tmp/history',
    randomId: () => '11111111-1111-4111-8111-111111111111',
    history,
    clears,
    ...overrides,
  }
}

test('引擎标签统一为 H 引擎，不暴露供应商品牌', () => {
  assert.equal(engineCliLabel('grok'), 'H 引擎')
  assert.equal(engineCliLabel('kimi'), 'H 引擎')
  assert.equal(engineCliLabel('omp-minimax'), 'H 引擎')
  for (const engine of ['grok', 'kimi']) {
    assert.doesNotMatch(buildNewSessionInitPrompt(engine), /grok|kimi/i)
    assert.doesNotMatch(buildNewSessionSuccessBody({ engine, sessionId: 'x' }), /grok|kimi/i)
  }
  assert.match(buildNewSessionInitPrompt('grok'), /H 引擎.*新会话.*\/new/s)
  assert.match(buildNewSessionSuccessBody({ engine: 'grok', sessionId: '1234567890' }), /H 引擎已实际启动/)
  assert.match(buildNewSessionSuccessBody({ engine: 'grok', sessionId: '1234567890' }), /session: `12345678…`/)
})

test('只有真实 Runner child 启动并成功退出后才写 reset marker', async () => {
  const deps = baseDeps()
  let receivedOptions = null
  deps.runTask = async (prompt, options) => {
    assert.match(prompt, /只回复：新会话已就绪/)
    receivedOptions = options
    options.onChildSpawn({ pid: 123 })
    return '新会话已就绪。'
  }

  const result = await executeNewSessionCommand(deps)
  assert.equal(result.ok, true)
  assert.equal(result.engineLabel, 'H 引擎')
  assert.equal(result.sessionId, '11111111-1111-4111-8111-111111111111')
  assert.equal(deps.mapStore.map.sk.sessionId, result.sessionId)
  assert.equal(receivedOptions.taskMode.mode, 'short')
  assert.equal(receivedOptions.taskMode.maxTurns, 2)
  assert.equal(receivedOptions.replayable, false)
  assert.equal(deps.history.length, 1)
  assert.deepEqual(deps.history[0][2], {
    role: 'system',
    text: '(session reset by /new)',
    reset: true,
  })
  assert.deepEqual(deps.clears, ['sk', 'sk'])
})

test('Runner 未启动 child 时不假报成功并恢复旧会话', async () => {
  const deps = baseDeps()
  deps.runTask = async () => '未绑定 xAI 订阅'

  await assert.rejects(() => executeNewSessionCommand(deps), /H 引擎 did not start/)
  assert.deepEqual(deps.mapStore.map.sk, { sessionId: 'old-session', reason: 'old' })
  assert.equal(deps.history.length, 0)
})

test('CLI 执行失败时恢复旧映射且不写 reset marker', async () => {
  const deps = baseDeps()
  deps.runTask = async (_prompt, options) => {
    options.onChildSpawn({ pid: 123 })
    throw new Error('cli failed')
  }

  await assert.rejects(() => executeNewSessionCommand(deps), /cli failed/)
  assert.deepEqual(deps.mapStore.map.sk, { sessionId: 'old-session', reason: 'old' })
  assert.equal(deps.history.length, 0)
})

test('首次会话初始化失败时删除临时映射', async () => {
  const mapStore = createMapStore()
  const deps = baseDeps({ mapStore })
  deps.runTask = async () => {
    throw new Error('offline')
  }

  await assert.rejects(() => executeNewSessionCommand(deps), /offline/)
  assert.equal(mapStore.map.sk, undefined)
})

test('CLI child 启动瞬间通过 onStage(spawned) 通知外层（状态卡进度依赖）', async () => {
  const stages = []
  const deps = baseDeps({ onStage: (stage) => stages.push(stage) })
  deps.runTask = async (prompt, options) => {
    assert.deepEqual(stages, [], 'child 启动前不得有任何 stage')
    options.onChildSpawn({ pid: 123 })
    assert.deepEqual(stages, ['spawned'], 'spawn 即刻通知，不等 CLI 退出')
    return '新会话已就绪。'
  }

  const result = await executeNewSessionCommand(deps)
  assert.equal(result.ok, true)
  assert.deepEqual(stages, ['spawned'], '全程恰好一次 spawned')
})

test('onStage 回调抛错不得反噬会话创建主链', async () => {
  const deps = baseDeps({
    onStage: () => {
      throw new Error('ui channel down')
    },
  })
  deps.runTask = async (prompt, options) => {
    options.onChildSpawn({ pid: 123 })
    return '新会话已就绪。'
  }

  const result = await executeNewSessionCommand(deps)
  assert.equal(result.ok, true, 'UI 通知失败时会话创建必须照常成功')
  assert.equal(deps.history.length, 1, 'reset marker 照常写入')
})
