import test from 'node:test'
import assert from 'node:assert/strict'
import { createRunnerAdapter, normalizeRunnerError } from '../lib/runner-adapter.mjs'

test('统一 run 结果、progress、usage 与 session lifecycle', async () => {
  const adapter = createRunnerAdapter({
    engine: 'kimi',
    runner: {
      async run(prompt, opts) {
        opts.onProgress?.('一半')
        return { text: `完成:${prompt}`, usage: { totalTokens: 12 }, session: { id: 'session-1' } }
      },
    },
  })
  const result = await adapter.run({ taskId: 'task-1', prompt: '任务', options: { sessionKey: 'chat-1' } })
  assert.equal(result.text, '完成:任务')
  assert.deepEqual(adapter.usage('task-1'), { totalTokens: 12 })
  assert.deepEqual(adapter.session('task-1'), {
    taskId: 'task-1',
    sessionKey: 'chat-1',
    mode: 'managed',
    details: { id: 'session-1' },
  })
  assert.equal(adapter.progress('task-1').status, 'completed')
  assert.equal(adapter.snapshot().counts.completed, 1)
})

test('runText 兼容 Bridge 字符串出口，resume 使用同一标准结果', async () => {
  const calls = []
  const adapter = createRunnerAdapter({
    engine: 'grok',
    runner: { async runGrok(prompt) { calls.push(prompt); return prompt.toUpperCase() } },
  })
  assert.equal(await adapter.runText('hello', { runnerTaskId: 't1' }), 'HELLO')
  const resumed = await adapter.resume({ taskId: 't2', prompt: 'continue', options: {} })
  assert.equal(resumed.text, 'CONTINUE')
  assert.deepEqual(calls, ['hello', 'continue'])
  assert.equal(adapter.lifecycle('t2').intent, 'resume')
})

test('cancel 统一调用 sessionRuntime，错误被规范化且保留 partial', async () => {
  const stopped = []
  const adapter = createRunnerAdapter({
    engine: 'minimax',
    sessionRuntime: { stop(key) { stopped.push(key); return true } },
    runner: {
      async run() {
        const err = new Error('timeout after 100ms')
        err.isTimeout = true
        err.partialOutput = '半成品'
        throw err
      },
    },
  })
  await assert.rejects(
    adapter.run({ taskId: 't1', prompt: 'x', options: { sessionKey: 's1' } }),
    (err) => err.timeout === true && err.partialOutput === '半成品',
  )
  assert.deepEqual(adapter.cancel({ taskId: 't1' }), {
    ok: true,
    taskId: 't1',
    sessionKey: 's1',
    reason: null,
  })
  assert.deepEqual(stopped, ['s1'])
  assert.equal(adapter.snapshot().capabilities.sessionMode, 'stateless')
  assert.equal(normalizeRunnerError(new Error('stopped by user'), 'grok').stopped, true)
})

test('Feishu calendar instructions follow the registered engine, including resumed prompts', async () => {
  const request = '约一个今天下午8点，我自己的测试日程，随便选个空着的会议室。'
  const prompts = []
  const runner = { run: async prompt => { prompts.push(prompt); return 'ok' } }
  const grok = createRunnerAdapter({ engine:'grok', runner })
  const seat = createRunnerAdapter({ engine:'antigravity', runner })
  await grok.run({ prompt:request })
  await seat.run({ prompt:request })
  await seat.run({ prompt:prompts[0] })
  assert.match(prompts[0], /先加载 skill/)
  assert.match(prompts[1], /book_my_room/)
  assert.match(prompts[1], /P2 安排/)
  assert.doesNotMatch(prompts[1], /先加载 skill|cat >|lark-cli calendar|h-desc.md/)
  assert.equal(prompts[2], prompts[1])
})
