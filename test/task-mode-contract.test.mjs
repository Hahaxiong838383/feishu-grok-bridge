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

test('帮助卡显示实际引擎和单轮预算，只给 Grok 展示轮数', async t => {
  const { buildHelpCard } = await import('../lib/help-card.mjs')
  const { estimateTaskBudget } = await import('../lib/task-budget.mjs')
  const { KIMI_MAX_RUN_MS, KIMI_MODEL_ALIAS } = await import('../lib/kimi-model.mjs')
  const values = { GROK_TIMEOUT_MIN_MS: '120000', GROK_TIMEOUT_MS: '720000', GROK_TIMEOUT_MAX_MS: '2400000',
    GROK_SHORT_MAX_TURNS: '7', GROK_MAX_TURNS: '38' }
  for (const [key, value] of Object.entries(values)) {
    const old = process.env[key]
    t.after(() => old === undefined ? delete process.env[key] : (process.env[key] = old))
    process.env[key] = value
  }
  for (const [engine, name] of Object.entries({ grok:'Grok', kimi:'Kimi', zhipu:'GLM（智谱）', minimax:'MiniMax', antigravity:'Antigravity' })) {
    const ctx = { engine, roleEnabled:engine === 'grok', uid:'alice', executionSite:'test' }
    const card = await buildHelpCard(ctx, {appId:'app-a', openId:'actor-a'}, '帮助正文', 321, async identity => {
      assert.deepEqual(identity, { uid:'alice', executionSite:'test', appId:'app-a', boundOpenId:'actor-a' })
      assert.equal(engine,'antigravity')
      return {antigravityModelPreference:'gemini-test-high'}
    })
    assert.equal(card.title, '🛠 执行型 ' + name + (ctx.roleEnabled ? ' · 方案 L' : ''))
    assert.ok(card.body.includes('普通文本合并等待：321 毫秒'))
    for (const [label, prompt, mode] of [['轻量','你好','short'],['常规','x','full'],['复杂','部署','full'],['超长','部署并且调研然后继续','full']]) {
      const ms = estimateTaskBudget(prompt,{mode}).timeoutMs
      assert.ok(card.body.includes(label + ' ' + (engine==='kimi'?Math.min(ms,KIMI_MAX_RUN_MS):ms)/60000 + ' 分钟'))
    }
    assert.equal(card.body.includes('首轮最大轮数：常规 38，短问 7'), engine === 'grok')
    assert.equal(card.body.includes(KIMI_MODEL_ALIAS), engine === 'kimi')
    assert.equal(card.body.includes('gemini-test-high'), engine === 'antigravity')
  }
})

test('Antigravity 帮助区分未选模型和席位读取失败', async () => {
  const { buildHelpCard } = await import('../lib/help-card.mjs')
  const ctx = {engine:'antigravity'}
  const empty = await buildHelpCard(ctx, {}, '', 0, async () => ({}))
  assert.match(empty.body,/跟随官方 CLI 当前会话/)
  const failed = await buildHelpCard(ctx, {}, '', 0, async () => { throw Error('unavailable') })
  assert.match(failed.body,/暂时无法读取当前席位配置/)
  assert.doesNotMatch(failed.body,/跟随官方 CLI|Grok/)
})
