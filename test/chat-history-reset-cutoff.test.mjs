// 「新会话」必须真的断开上下文（2026-08-01 真机）。
//
// 川哥点了新会话按钮，toast 说「后续消息不再带旧上下文」，但重置只往 history
// append 了一条标记、从没截断过。下一轮 prompt 里仍带着上一轮的 assistant 回复
// ——那条正好是「我已触发飞书授权卡」，grok 读到直接照抄一遍（turns 15→5，
// 一次 lark-cli 都没调），用户等的卡永远不会来。
//
// 教训：重置语义必须两端一致。换了 sessionId 却不断历史，等于只重置了一半，
// 而剩下那一半正好是模型用来「回忆自己做过什么」的部分。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { appendHistory, loadHistory, isResetMarker } from '../lib/chat-history.mjs'

async function tmpRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'chat-history-reset-'))
}

const KEY = 'feishu:dm:ou_test:abc'

test('重置之后的历史才算数，之前的一律不带进 prompt', async () => {
  const root = await tmpRoot()
  await appendHistory(root, KEY, { role: 'user', text: '帮我查下下礼拜的日程' })
  await appendHistory(root, KEY, { role: 'assistant', text: '我已触发飞书日历授权，平台会给你发授权卡。' })
  await appendHistory(root, KEY, { role: 'system', text: '(session reset by 新会话按钮)', reset: true })
  await appendHistory(root, KEY, { role: 'user', text: '帮我查下下礼拜的日程' })

  const entries = await loadHistory(root, KEY, 12)
  assert.equal(entries.length, 1, '重置后只该剩新的那一条')
  assert.equal(entries[0].text, '帮我查下下礼拜的日程')
  const joined = entries.map((e) => e.text).join('\n')
  assert.doesNotMatch(joined, /已触发飞书日历授权/, '这句留着就会被模型照抄')
})

test('重置标记结构化落盘——靠文案识别一改文案就静默失效', async () => {
  const root = await tmpRoot()
  await appendHistory(root, KEY, { role: 'system', text: '(session reset by /new)', reset: true })
  const raw = await fs.readFile(
    path.join(root, (await fs.readdir(root))[0]),
    'utf8',
  )
  assert.match(raw, /"reset":true/)
})

test('兼容旧数据：历史里已有的纯文案标记也要认', async () => {
  // 线上已经存在一批 {role:'assistant', text:'(session reset by 新会话按钮)'}，
  // 没有 reset 字段。不认它们=老会话继续泄漏旧上下文。
  const root = await tmpRoot()
  await appendHistory(root, KEY, { role: 'user', text: '旧问题' })
  await appendHistory(root, KEY, { role: 'assistant', text: '(session reset by 新会话按钮)' })
  await appendHistory(root, KEY, { role: 'user', text: '新问题' })

  const entries = await loadHistory(root, KEY, 12)
  assert.deepEqual(entries.map((e) => e.text), ['新问题'])
})

test('多次重置只认最后一次', async () => {
  const root = await tmpRoot()
  await appendHistory(root, KEY, { role: 'user', text: 'A' })
  await appendHistory(root, KEY, { role: 'system', text: '(session reset by /new)', reset: true })
  await appendHistory(root, KEY, { role: 'user', text: 'B' })
  await appendHistory(root, KEY, { role: 'system', text: '(session reset by 新会话按钮)', reset: true })
  await appendHistory(root, KEY, { role: 'user', text: 'C' })

  const entries = await loadHistory(root, KEY, 12)
  assert.deepEqual(entries.map((e) => e.text), ['C'])
})

test('没有重置标记时行为不变——别把正常会话也截没了', async () => {
  const root = await tmpRoot()
  await appendHistory(root, KEY, { role: 'user', text: 'A' })
  await appendHistory(root, KEY, { role: 'assistant', text: 'B' })
  await appendHistory(root, KEY, { role: 'user', text: 'C' })

  const entries = await loadHistory(root, KEY, 12)
  assert.deepEqual(entries.map((e) => e.text), ['A', 'B', 'C'])
})

test('重置后立刻读 = 空历史，不是报错也不是全量', async () => {
  const root = await tmpRoot()
  await appendHistory(root, KEY, { role: 'user', text: 'A' })
  await appendHistory(root, KEY, { role: 'system', text: '(session reset by /new)', reset: true })
  assert.deepEqual(await loadHistory(root, KEY, 12), [])
})

test('limit 仍在重置之后生效', async () => {
  const root = await tmpRoot()
  await appendHistory(root, KEY, { role: 'system', text: '(session reset by /new)', reset: true })
  for (const t of ['A', 'B', 'C', 'D']) await appendHistory(root, KEY, { role: 'user', text: t })
  const entries = await loadHistory(root, KEY, 2)
  assert.deepEqual(entries.map((e) => e.text), ['C', 'D'])
})

test('isResetMarker 认结构化与旧文案，不误伤普通消息', async () => {
  assert.equal(isResetMarker({ reset: true, text: '随便什么' }), true)
  assert.equal(isResetMarker({ text: '(session reset by /new)' }), true)
  assert.equal(isResetMarker({ text: '(session reset by 新会话按钮)' }), true)
  // 用户自己打这么一句不该触发截断——必须在行首完整匹配
  assert.equal(isResetMarker({ text: '我刚才 (session reset by 新会话按钮) 了一下' }), false)
  assert.equal(isResetMarker({ text: '新会话' }), false)
  assert.equal(isResetMarker(null), false)
})
