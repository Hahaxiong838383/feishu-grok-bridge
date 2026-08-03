/**
 * runGrok onProgress 接线测试：用假 grok 二进制吐分块 stdout，
 * 断言回调拿到的是**逐次递增的全量文本**（流式卡片依赖这个前缀递增性质）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createGrokRunner } from '../lib/grok-runner.mjs'

/**
 * 假 grok 必须由测试自己创建（2026-08-03 教训）：此前硬编码 /tmp/fakegrok.sh
 * 依赖机器上残留的手工文件，/tmp 被系统清理后 ENOENT——环境依赖的测试
 * 等于没写。分三段带停顿输出，保证 onProgress 至少回调两次。
 */
async function makeFakeGrok() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fakegrok-'))
  const bin = path.join(dir, 'fakegrok.sh')
  await fs.writeFile(
    bin,
    '#!/bin/sh\nprintf "第一段"\nsleep 0.3\nprintf "，中间内容"\nsleep 0.3\nprintf "，完成\\n"\n',
    { mode: 0o755 },
  )
  return bin
}

test('onProgress 收到逐次递增的全量 stdout', async () => {
  process.env.GROK_BIN = await makeFakeGrok()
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
