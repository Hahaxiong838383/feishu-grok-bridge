import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { writeKimiConfig } from '../lib/control-client.mjs'
import { buildKimiArgs, capKimiTimeout } from '../lib/kimi-runner.mjs'
import {
  KIMI_MAX_CONTEXT_SIZE,
  KIMI_MAX_RUN_MS,
  KIMI_MODEL_ALIAS,
  KIMI_PROVIDER_MODEL,
} from '../lib/kimi-model.mjs'

test('Kimi Code 配置固定使用 K3 managed subscription 模型', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kimi-k3-'))
  try {
    await writeKimiConfig(root, { access_token: 'test-token' })
    const config = await fs.readFile(path.join(root, 'config.toml'), 'utf8')
    assert.match(config, new RegExp(`default_model = "${KIMI_MODEL_ALIAS}"`))
    assert.match(config, new RegExp(`\\[models\\."${KIMI_MODEL_ALIAS}"\\]`))
    assert.match(config, new RegExp(`model = "${KIMI_PROVIDER_MODEL}"`))
    assert.match(config, new RegExp(`max_context_size = ${KIMI_MAX_CONTEXT_SIZE}`))
    assert.ok(!config.includes('kimi-for-coding'))
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('Kimi Runner 每次调用显式锁定 kimi-code/k3', () => {
  const args = buildKimiArgs('hello')
  const modelIndex = args.indexOf('--model')
  assert.ok(modelIndex >= 0)
  assert.equal(args[modelIndex + 1], KIMI_MODEL_ALIAS)
})

test('Kimi Runner 单次预算不超过短效 access token 安全窗口', () => {
  assert.equal(capKimiTimeout(30 * 60 * 1000), KIMI_MAX_RUN_MS)
  assert.equal(capKimiTimeout(8 * 60 * 1000), 8 * 60 * 1000)
})
