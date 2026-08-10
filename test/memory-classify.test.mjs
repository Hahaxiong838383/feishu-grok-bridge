import assert from 'node:assert/strict'
import test from 'node:test'

import { classifyMemory, CLASSIFY_CONFIDENCE_MIN } from '../lib/memory-classify.mjs'

function llmResponse(content) {
  return new Response(
    JSON.stringify({ choices: [{ message: { content } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

test('高置信合法 JSON → ok:true 且枚举与置信度原样带出', async () => {
  const fetchImpl = async () => llmResponse(JSON.stringify({
    lifecycle: 'long', cognitiveType: 'semantic', kind: 'rule',
    confidence: 0.92, reason: '用户明确说以后都这样',
  }))
  const r = await classifyMemory('以后回复都用中文', { fetchImpl })
  assert.equal(r.ok, true)
  assert.equal(r.lifecycle, 'long')
  assert.equal(r.cognitiveType, 'semantic')
  assert.equal(r.kind, 'rule')
  assert.equal(r.confidence, 0.92)
})

test('```json 围栏包裹照样解析', async () => {
  const fetchImpl = async () => llmResponse('```json\n{"lifecycle":"mid","cognitiveType":"episodic","kind":"fact","confidence":0.8,"reason":"一次性经历"}\n```')
  const r = await classifyMemory('上周去了趟供应商工厂', { fetchImpl })
  assert.equal(r.ok, true)
  assert.equal(r.lifecycle, 'mid')
})

test('低置信 → ok:false reason=low-confidence，建议仍附带但不采纳', async () => {
  const fetchImpl = async () => llmResponse(JSON.stringify({
    lifecycle: 'short', cognitiveType: 'episodic', kind: 'fact',
    confidence: CLASSIFY_CONFIDENCE_MIN - 0.1, reason: '拿不准',
  }))
  const r = await classifyMemory('嗯', { fetchImpl })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'low-confidence')
  assert.equal(r.suggestion.lifecycle, 'short')
})

test('枚举外脏值 → ok:false bad-shape，绝不带出部分合法字段', async () => {
  const fetchImpl = async () => llmResponse(JSON.stringify({
    lifecycle: 'forever', cognitiveType: 'semantic', kind: 'fact', confidence: 0.9,
  }))
  const r = await classifyMemory('x', { fetchImpl })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'bad-shape')
  assert.equal(r.suggestion, undefined)
})

test('非 JSON 散文 → bad-shape；HTTP 错误 → null（通道故障与判不准必须可区分）', async () => {
  const prose = await classifyMemory('x', { fetchImpl: async () => llmResponse('这条记忆应该算长期吧') })
  assert.equal(prose.ok, false)
  assert.equal(prose.reason, 'bad-shape')

  const down = await classifyMemory('x', { fetchImpl: async () => new Response('bad gateway', { status: 502 }) })
  assert.equal(down, null)

  const network = await classifyMemory('x', { fetchImpl: async () => { throw new Error('ECONNREFUSED') } })
  assert.equal(network, null)
})

test('confidence 越界（>1 / 非数值）按 bad-shape 拒绝', async () => {
  for (const confidence of [1.5, -0.2, 'high']) {
    const fetchImpl = async () => llmResponse(JSON.stringify({
      lifecycle: 'long', cognitiveType: 'semantic', kind: 'fact', confidence,
    }))
    const r = await classifyMemory('x', { fetchImpl })
    assert.equal(r.ok, false, `confidence=${confidence} 应被拒`)
    assert.equal(r.reason, 'bad-shape')
  }
})
