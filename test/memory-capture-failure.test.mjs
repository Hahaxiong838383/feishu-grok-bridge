// 记忆捕获：上游故障必须与「没什么值得记的」可区分。
//
// 2026-07-31 真实事故：记忆抽取 LLM 连续 502 共 54 次，其中 16 次落在同一个租户
// 身上。当时 extract() 对「调用失败」和「LLM 说无」都返回 ''，两者一律记成
// skipped:nothing-worth。结果该租户 161 次会话只捕获 4 条，而日志里看到的是
// 19 次「没什么值得记的」——故障被伪装成正常判定，既不会有人去查，也无从补偿。

import test from 'node:test'
import assert from 'node:assert/strict'
import { captureExchange } from '../lib/memory-capture.mjs'

// 足够长、含明确偏好、不含任何 HR 词，确保能穿过隐私门与长度门走到 LLM 这步。
const CONVO = {
  userText: '以后所有对外文档的版本记录都放在文档最顶部，并且按时间倒序排列',
  replyText: '好的，已经按你说的调整了文档结构。',
}

function withFetch(impl, fn) {
  const orig = globalThis.fetch
  globalThis.fetch = impl
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = orig
    })
}

test('LLM 返回 502 → llm-unavailable，绝不能记成 nothing-worth', async () => {
  const logs = []
  const r = await withFetch(
    async () => new Response('bad gateway', { status: 502 }),
    () => captureExchange('u-test', { ...CONVO, log: (...a) => logs.push(a.join(' ')) }),
  )
  assert.equal(r.written, 0)
  assert.equal(r.skipped, 'llm-unavailable', '上游故障必须有自己的标签')
  assert.notEqual(r.skipped, 'nothing-worth', '故障不得伪装成「内容没价值」')
  assert.ok(
    logs.some((l) => l.includes('llm unavailable')),
    `必须留下可检索的故障日志，实得：${JSON.stringify(logs)}`,
  )
})

test('网络异常/超时 → 同样是 llm-unavailable', async () => {
  const r = await withFetch(
    async () => {
      throw new Error('fetch failed')
    },
    () => captureExchange('u-test', CONVO),
  )
  assert.equal(r.skipped, 'llm-unavailable')
})

test('LLM 正常应答「无」→ 才是 nothing-worth', async () => {
  const r = await withFetch(
    async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '无' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    () => captureExchange('u-test', CONVO),
  )
  assert.equal(r.skipped, 'nothing-worth', 'LLM 答了、判定没价值，这才是 nothing-worth')
})

test('两种情况的标签必须不同（否则运维看到的日志完全同形）', async () => {
  const fail = await withFetch(
    async () => new Response('', { status: 502 }),
    () => captureExchange('u-test', CONVO),
  )
  const empty = await withFetch(
    async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '无' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    () => captureExchange('u-test', CONVO),
  )
  assert.notEqual(fail.skipped, empty.skipped)
})

test('隐私门仍排在最前：HR 内容即使很短也不进 LLM', async () => {
  // 这条是回归保护——修故障标签时不能把隐私门的位置动了。
  let called = false
  const r = await withFetch(
    async () => {
      called = true
      return new Response('{}', { status: 200 })
    },
    () => captureExchange('u-test', { userText: '帮我看下张三的绩效考核和薪酬调整方案', replyText: '' }),
  )
  assert.equal(r.skipped, 'privacy')
  assert.equal(called, false, 'HR 内容绝不能发给 LLM')
})
