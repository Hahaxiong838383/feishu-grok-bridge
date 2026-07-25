/**
 * runGrok onProgress 接线测试：用假 grok 二进制吐分块 stdout，
 * 断言回调拿到的是**逐次递增的全量文本**（流式卡片依赖这个前缀递增性质）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createGrokRunner } from '../lib/grok-runner.mjs'

test('onProgress 收到逐次递增的全量 stdout', async () => {
  process.env.GROK_BIN = '/tmp/fakegrok.sh'
  process.env.GROK_TIMEOUT_MS = '20000'
  const runner = createGrokRunner({ log: () => {}, engine: 'grok' })
  const seen = []
  const out = await runner.runGrok('测试', {
    sessionKey: 'k1',
    chatId: 'oc_x',
    cwd: process.cwd(),
    mapStore: { resolveEntry: async () => ({ entry: null }), getEntry: async () => null, setEntry: async () => {} },
    historyText: '',
    sessionRuntime: { registerChild() {}, wasStopRequested: () => false },
    onProgress: (t) => seen.push(t),
  })
  assert.ok(seen.length >= 2, `应多次回调（分块到达），实际 ${seen.length} 次`)
  for (let i = 1; i < seen.length; i++) {
    assert.ok(seen[i].startsWith(seen[i - 1]), `第 ${i} 次必须以上一次为前缀（全量递增）`)
    assert.ok(seen[i].length > seen[i - 1].length, '每次都应更长')
  }
  assert.ok(out.includes('第一段') && out.includes('完成'), '最终输出应是完整文本')
  console.log(`  回调 ${seen.length} 次，长度序列: ${seen.map((s) => s.length).join(' → ')}`)
})
