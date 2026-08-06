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

test('失败终态卡只挂收窄后的按钮集，不整块搬面板', async () => {
  const source = await fs.readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
  // 失败卡原本零按钮；挂整个面板等于悄悄扩大范围，且「配置/我的记忆」在报错卡上
  // 拿不到链接会退成两跳 callback（2026-08-06 川哥拍板收窄为新会话 + 吐槽）。
  for (const builder of ['buildCommandButtonRowsV2', 'buildCommandButtonRowsV1']) {
    assert.match(
      source,
      new RegExp(`extraElements:\\s*${builder}\\(sessionKey,\\s*\\{\\s*feedbackUrl\\s*\\},\\s*\\{\\s*only:\\s*FAILURE_COMMAND_KEYS\\s*\\}\\)`),
      `失败终态卡的 ${builder} 必须带 only: FAILURE_COMMAND_KEYS`,
    )
  }
  assert.match(source, /FAILURE_COMMAND_KEYS,?\n/, 'FAILURE_COMMAND_KEYS 必须真的从 feishu-card 导入')
})
