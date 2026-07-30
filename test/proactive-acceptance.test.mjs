import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createProactiveAcceptanceRunner } from '../lib/proactive-acceptance.mjs'

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-proactive-accept-'))
  return {
    root,
    requestFile: path.join(root, 'request.json'),
    resultFile: path.join(root, 'result.json'),
  }
}

function request() {
  return {
    version: 1,
    requestId: 'fair-001',
    probes: [
      { id: 'a1', botLabel: '测试 Bot A', appId: 'app-a', openId: 'ou-a', prompt: 'sleep A1', expectText: '命中-A1' },
      { id: 'b1', botLabel: '测试 Bot B', appId: 'app-b', openId: 'ou-b', prompt: 'sleep B1' },
      { id: 'a2', botLabel: '测试 Bot A', appId: 'app-a', openId: 'ou-a', prompt: 'sleep A2' },
      { id: 'b2', botLabel: '测试 Bot B', appId: 'app-b', openId: 'ou-b', prompt: 'sleep B2' },
    ],
  }
}

test('一次性验收并发调用真实主动入口，结果不落 prompt/open_id/回复正文', async () => {
  const fx = await fixture()
  await fs.writeFile(fx.requestFile, JSON.stringify(request()), { mode: 0o600 })
  let grant = 0
  const handle = {
    health: { connected: true },
    async runProactiveTask(options) {
      options.onLeaseGranted({ waitedMs: grant >= 2 ? 25 : 0 })
      grant += 1
      await new Promise((resolve) => setTimeout(resolve, 2))
      return { messageId: `om_${options.taskId.slice(-2)}`, reply: options.prompt === 'sleep A1' ? '命中-A1 不得落盘的回复正文' : '不得落盘的回复正文' }
    },
  }
  const runner = createProactiveAcceptanceRunner({
    requestFile: fx.requestFile,
    resultFile: fx.resultFile,
    getHandle: () => handle,
    now: () => Date.parse('2026-07-30T12:00:00+08:00'),
  })
  const result = await runner.runOnce()
  assert.equal(result.status, 'completed')
  assert.equal(result.probes.length, 4)
  assert.deepEqual(result.probes.map((probe) => probe.grantOrder), [1, 2, 3, 4])
  assert.equal(result.probes.filter((probe) => probe.waitedMs > 0).length, 2)
  assert.equal(result.probes[0].expectedMatched, true)
  const text = await fs.readFile(fx.resultFile, 'utf8')
  assert.doesNotMatch(text, /sleep A1|sleep B1|ou-a|ou-b|不得落盘的回复正文|命中-A1/)
  assert.equal((await fs.stat(fx.resultFile)).mode & 0o777, 0o600)
  await assert.rejects(fs.access(`${fx.requestFile}.processing`))
})

test('Bridge 重启发现 processing 请求时标 interrupted，不自动重复发消息', async () => {
  const fx = await fixture()
  await fs.writeFile(`${fx.requestFile}.processing`, JSON.stringify(request()), { mode: 0o600 })
  let calls = 0
  const runner = createProactiveAcceptanceRunner({
    requestFile: fx.requestFile,
    resultFile: fx.resultFile,
    getHandle: () => ({ runProactiveTask: async () => { calls += 1 } }),
  })
  assert.equal(await runner.recoverInterrupted(), true)
  assert.equal(calls, 0)
  const result = JSON.parse(await fs.readFile(fx.resultFile, 'utf8'))
  assert.equal(result.status, 'interrupted')
  await assert.rejects(fs.access(`${fx.requestFile}.processing`))
})

test('无请求文件时静默跳过', async () => {
  const fx = await fixture()
  const runner = createProactiveAcceptanceRunner({
    requestFile: fx.requestFile,
    resultFile: fx.resultFile,
    getHandle: () => null,
  })
  assert.deepEqual(await runner.runOnce(), { skipped: 'no-request' })
})
