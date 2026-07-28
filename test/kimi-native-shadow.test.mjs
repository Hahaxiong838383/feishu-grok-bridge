import test from 'node:test'
import assert from 'node:assert/strict'

import { createNativeKimiShadow } from '../lib/kimi-native-shadow.mjs'

test('Native Kimi 影子执行不送达，只记录匿名指标', async () => {
  let request
  const events = []
  const shadow = createNativeKimiShadow({
    enabled: true,
    apiKey: 'test-key',
    sampleRate: 1,
    fetchImpl: async (url, init) => {
      request = { url, init }
      return {
        ok: true,
        json: async () => ({
          model: 'kimi-k2.6',
          choices: [{ message: { content: '影子回答' } }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }),
      }
    },
    eventStore: {
      read: () => [],
      append: (_namespace, _scope, event) => events.push(event),
    },
  })
  const result = await shadow.run({
    scope: 'private', taskId: 'task-1', prompt: '敏感任务正文', sourceEngine: 'kimi', primaryText: '主回答', primaryDurationMs: 50,
  })
  assert.equal(result.ok, true)
  assert.match(request.url, /\/chat\/completions$/)
  assert.equal(JSON.parse(request.init.body).model, 'kimi-k2.6')
  assert.equal(events.length, 1)
  assert.doesNotMatch(JSON.stringify(events[0]), /敏感任务正文|影子回答|主回答|test-key/)
})

test('Native Kimi 影子默认关闭，非 kimi 主引擎不执行', async () => {
  let calls = 0
  const shadow = createNativeKimiShadow({ enabled: false, apiKey: 'x', sampleRate: 1, fetchImpl: async () => { calls += 1 } })
  assert.equal((await shadow.run({ taskId: 'a', sourceEngine: 'kimi' })).skipped, true)
  const enabled = createNativeKimiShadow({ enabled: true, apiKey: 'x', sampleRate: 1, fetchImpl: async () => { calls += 1 } })
  assert.equal((await enabled.run({ taskId: 'b', sourceEngine: 'grok' })).reason, 'engine')
  assert.equal(calls, 0)
})
