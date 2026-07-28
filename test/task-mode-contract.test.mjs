import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { classifyMode, resolveTaskMode } from '../lib/grok-session.mjs'

test('分类结果带稳定原因，附件与寒暄边界明确', () => {
  assert.deepEqual(classifyMode('你好'), {
    mode: 'short',
    maxTurns: Number(process.env.GROK_SHORT_MAX_TURNS || 24),
    reason: 'greeting',
  })
  assert.equal(classifyMode('你好', { hasMedia: true }).reason, 'media')
  assert.equal(classifyMode('继续').reason, 'action_or_task')
})

test('Bridge 分类结果优先，Runner 不再自行漂移', () => {
  const upstream = { mode: 'short', maxTurns: 17, reason: 'bridge-test' }
  assert.deepEqual(
    resolveTaskMode('这段文本本地会分类成 full', { taskMode: upstream }),
    upstream,
  )
  assert.equal(resolveTaskMode('你好', { taskMode: { mode: 'bad' } }).mode, 'short')
})

test('Grok/Kimi/OMP 三个 Runner 共用 resolveTaskMode，禁止硬编码 full', async () => {
  for (const file of ['grok-runner.mjs', 'kimi-runner.mjs', 'omp-runner.mjs']) {
    const src = await fs.readFile(new URL(`../lib/${file}`, import.meta.url), 'utf8')
    assert.ok(src.includes('resolveTaskMode('), `${file} 没消费共享模式契约`)
    assert.ok(
      !/estimateTaskBudget\([^\n]+\{\s*mode:\s*['"]full['"]/.test(src),
      `${file} 仍硬编码 full`,
    )
  }
  const bridge = await fs.readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
  assert.ok(bridge.includes('classifyMode(mergedBody, { hasMedia: taskHasMedia })'))
  assert.ok(bridge.includes('taskMode,'), 'Bridge 没把同一分类结果传给 Runner')
})
