import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

test('后台完成链路接入平台逃逸纠偏与卡内两行按钮', async () => {
  const source = await fs.readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
  assert.match(source, /runWithSelfBackgroundGuard\(\{/)
  assert.match(source, /execute:\s*\(nextPrompt\)\s*=>\s*runTask\(nextPrompt,\s*\{[\s\S]*?\.\.\.runOptions,[\s\S]*?runnerRpcRequestId:/)
  assert.match(source, /sendReply\([\s\S]*buildCommandButtonRowsV1\(sessionKey/)
  assert.match(source, /inlinePayload:[\s\S]*buildCommandButtonRowsV2\(sessionKey/)
  assert.doesNotMatch(source, /pushFollowUp\(/, '完成链路不得再挂固定竖排的原生气泡')
})
