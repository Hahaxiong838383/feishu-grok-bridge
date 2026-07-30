import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  createEvolveCardAcceptanceRunner,
  validateRequest,
} from '../lib/evolve-card-acceptance.mjs'

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-evolve-card-accept-'))
  return {
    requestFile: path.join(root, 'request.json'),
    resultFile: path.join(root, 'result.json'),
  }
}

test('主动发送 Owner 建议卡并走详情回调，结果文件只保留验收证据', async () => {
  const fx = await fixture()
  await fs.writeFile(fx.requestFile, JSON.stringify({
    version: 1,
    requestId: 'evolve-card-001',
    role: 'pm',
    action: 'evolve_detail',
  }), { mode: 0o600 })
  const calls = []
  const runner = createEvolveCardAcceptanceRunner({
    requestFile: fx.requestFile,
    resultFile: fx.resultFile,
    getOwnerHandle: () => ({
      health: { connected: true },
      async sendEvolveAdvice(options) {
        calls.push(['advice', options])
        return { decisionId: 'decision-1', messageId: 'om_advice' }
      },
      async triggerEvolveCardAction(options) {
        calls.push(['action', options])
        return { toast: { content: '已发送详细说明' }, messageId: 'om_detail' }
      },
    }),
    now: () => Date.parse('2026-07-30T08:40:00+08:00'),
  })
  const result = await runner.runOnce()
  assert.equal(result.status, 'completed')
  assert.equal(result.adviceMessageId, 'om_advice')
  assert.equal(result.detailMessageId, 'om_detail')
  assert.deepEqual(calls.map(([kind]) => kind), ['advice', 'action'])
  assert.equal(calls[1][1].cmd, 'evolve_detail')
  const text = await fs.readFile(fx.resultFile, 'utf8')
  assert.doesNotMatch(text, /open_id|appId|prompt|proposal/i)
  assert.equal((await fs.stat(fx.resultFile)).mode & 0o777, 0o600)
})

test('验收入口拒绝接受、应用和忽略，防止自动修改生产提案', () => {
  for (const action of ['evolve_accept', 'evolve_apply', 'evolve_ignore']) {
    assert.throws(() => validateRequest({ version: 1, requestId: 'evolve-safe-1', action }))
  }
})

test('重启发现 processing 请求时标记 interrupted，不重复发卡', async () => {
  const fx = await fixture()
  await fs.writeFile(`${fx.requestFile}.processing`, JSON.stringify({
    version: 1,
    requestId: 'evolve-interrupted-1',
    action: 'evolve_detail',
  }), { mode: 0o600 })
  let calls = 0
  const runner = createEvolveCardAcceptanceRunner({
    requestFile: fx.requestFile,
    resultFile: fx.resultFile,
    getOwnerHandle: () => ({ sendEvolveAdvice: async () => { calls += 1 } }),
  })
  assert.equal(await runner.recoverInterrupted(), true)
  assert.equal(calls, 0)
  const result = JSON.parse(await fs.readFile(fx.resultFile, 'utf8'))
  assert.equal(result.status, 'interrupted')
})
