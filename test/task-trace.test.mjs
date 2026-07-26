#!/usr/bin/env node
/**
 * 任务执行轨迹（A 档 · 只读）。
 *
 * 最要命的一条：**隐私是白名单而不是黑名单**。
 * 实测 grok 的 unified.jsonl 里 `ctx.output_preview` 带最长 200 字符的模型输出正文。
 * 那个文件是引擎写的，它将来加什么字段我们控制不了——所以取数必须「只放行已知
 * 安全的」。黑名单在上游加字段那天就会漏，而且漏了没人会发现。
 *
 * 跑：node test/task-trace.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

let passed = 0
const ok = (n) => { passed += 1; console.log('  ✓', n) }

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-trace-'))
const logDir = path.join(tmp, 'u1', '.grok', 'logs')
await fs.mkdir(logDir, { recursive: true })
process.env.H_USERS_ROOT = tmp
const { buildTaskTrace } = await import('../lib/task-trace.mjs')

const L = (o) => JSON.stringify(o)
await fs.writeFile(path.join(logDir, 'unified.jsonl'), [
  L({ ts: '2026-07-26T01:00:00.000Z', src: 'shell', lvl: 'info', msg: 'shell.handle_prompt.start' }),
  // 带正文的字段——必须被挡掉
  L({ ts: '2026-07-26T01:00:01.000Z', src: 'shell', lvl: 'info', msg: 'shell.turn.inference_done',
      ctx: { ttft_ms: 0, model_elapsed_ms: 1200, elapsed_since_turn_start_ms: 1500,
             prompt_tokens: 100, completion_tokens: 20,
             output_preview: '这是绝密的模型输出正文不许出现在任何地方',
             path: '/srv/h-platform/users/u1/workspace/secret.md',
             prompt_id: 'pid-should-not-leak' } }),
  L({ ts: '2026-07-26T01:00:02.000Z', src: 'shell', lvl: 'info', msg: 'shell.turn.inference_done',
      ctx: { ttft_ms: 350, model_elapsed_ms: 800, elapsed_since_turn_start_ms: 9000 } }),
  L({ ts: '2026-07-26T01:00:03.000Z', src: 'shell', lvl: 'info', msg: 'shell.tool.exec_done',
      ctx: { tool_name: 'read_file', elapsed_ms: 12, success: true, loop_index: 1 } }),
  L({ ts: '2026-07-26T01:00:04.000Z', src: 'shell', lvl: 'info', msg: 'shell.tool.exec_done',
      ctx: { tool_name: 'search_replace', elapsed_ms: 3, success: false, loop_index: 2 } }),
  L({ ts: '2026-07-26T01:00:05.000Z', src: 'shell', lvl: 'warn', msg: 'something.failed',
      ctx: { error: 'token sk-abcdefghijklmnopqrstuvwxyz 泄漏测试' } }),
].join('\n') + '\n')

const r = await buildTaskTrace('u1')
const blob = JSON.stringify(r)

assert.equal(r.ok, true, `应该读得到：${r.reason}`)
assert.equal(r.tasks.length, 1)
ok('能从引擎日志还原出一次任务')

{
  // 这条是红线：任何正文/路径/可关联 id 都不许出现在输出里
  for (const forbidden of ['绝密的模型输出正文', 'secret.md', 'pid-should-not-leak', 'output_preview', '/srv/h-platform']) {
    assert.ok(!blob.includes(forbidden), `白名单漏了「${forbidden}」`)
  }
  ok('白名单挡住正文 / 文件路径 / 可关联 id')
}

{
  const t = r.tasks[0]
  assert.equal(t.turns, 2)
  assert.deepEqual(t.tools.map((x) => x.name), ['read_file', 'search_replace'])
  assert.equal(t.tools[1].ok, false, '失败的工具没被标出来')
  ok('轮数与工具调用序列（含失败）还原正确')
}

{
  const t = r.tasks[0]
  // ttft 首个样本是 0（引擎实际会这样），必须跳过取真正的 350
  assert.equal(t.ttftMs, 350, '取到了 0 —— 会在界面上显示成「首字 0ms」')
  assert.equal(t.ttftSamples, 1)
  ok('首字延迟跳过 0 样本，不报假的 0ms')
}

{
  const t = r.tasks[0]
  // 墙钟取 elapsed_since_turn_start_ms 的最大值，不是模型耗时累加
  assert.equal(t.wallMs, 9000)
  assert.equal(t.totalMs, 2000)
  assert.ok(t.wallMs > t.totalMs, '墙钟应含工具与等待时间')
  ok('墙钟与模型耗时分开算（「慢在哪」靠这个差值）')
}

{
  const err = r.tasks[0].errors.find((e) => e.kind === 'warn')
  assert.ok(err, '引擎的 warn 没被收进来')
  assert.ok(!/sk-abcdefghijklmnop/.test(err.detail), '错误文本里的 secret 没脱敏')
  ok('错误文本收了但过了 secret 脱敏')
}

{
  process.env.H_USERS_ROOT = path.join(tmp, 'nope')
  const { buildTaskTrace: f } = await import('../lib/task-trace.mjs?x=1')
  const r2 = await f('u1')
  assert.equal(r2.ok, false, '读不到日志时不能假装成功')
  assert.ok(r2.reason, '没说明为什么读不到')
  assert.deepEqual(r2.tasks, [])
  ok('读不到日志报 ok:false + 原因（不是伪装成「没跑过任务」）')
  process.env.H_USERS_ROOT = tmp
}

await fs.rm(tmp, { recursive: true, force: true })
console.log(`\ntask-trace.test: ${passed} assertions passed`)
