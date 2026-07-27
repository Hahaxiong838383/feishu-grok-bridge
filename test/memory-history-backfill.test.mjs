import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { backfillMemoryFromHistory, loadHistoryExchanges } from '../lib/memory-history-backfill.mjs'

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-memory-backfill-'))
  const usersRoot = path.join(root, 'users')
  const memoryRoot = path.join(root, 'memory')
  const dir = path.join(usersRoot, 'u-one', 'workspace', '.chat-history')
  await fs.mkdir(dir, { recursive: true })
  const rows = [
    { role: 'assistant', text: '没有对应用户消息', at: '2026-01-01T00:00:00Z' },
    { role: 'user', text: '以后默认先给结论', at: '2026-01-01T01:00:00Z', openId: 'private' },
    { role: 'assistant', text: '已记录', at: '2026-01-01T01:00:01Z', openId: 'private' },
    { role: 'user', text: '完成项目发布', at: '2026-01-01T02:00:00Z' },
    { role: 'assistant', text: '发布完成并验证通过', at: '2026-01-01T02:00:01Z' },
  ]
  await fs.writeFile(path.join(dir, 'one.jsonl'), `${rows.map(JSON.stringify).join('\n')}\n`)
  return { root, usersRoot, memoryRoot }
}

test('只配对 user→assistant，不携带 openId', async () => {
  const fx = await fixture()
  const exchanges = await loadHistoryExchanges('u-one', fx)
  assert.equal(exchanges.length, 2)
  assert.deepEqual(Object.keys(exchanges[0]).sort(), ['at', 'replyText', 'userText'])
  assert.equal(JSON.stringify(exchanges).includes('private'), false)
})

test('首次增量回填处理全部交换，第二次由 ledger 去重', async () => {
  const fx = await fixture()
  const calls = []
  const capture = async (_uid, exchange) => {
    calls.push(exchange.userText)
    return exchange.userText.includes('以后')
      ? { written: 1 }
      : { written: 0, skipped: 'nothing-worth' }
  }
  const first = await backfillMemoryFromHistory('u-one', { ...fx, capture })
  assert.deepEqual(first, {
    checked: 2,
    written: 1,
    skipped: { 'nothing-worth': 1 },
    available: 2,
  })
  const second = await backfillMemoryFromHistory('u-one', { ...fx, capture })
  assert.equal(second.checked, 0)
  assert.equal(calls.length, 2)
  const ledger = await fs.readFile(path.join(fx.memoryRoot, 'u-one', 'history-backfill.json'), 'utf8')
  assert.equal(ledger.includes('以后默认'), false, 'ledger 不能保存正文')
})

test('临时失败与 no-target 不记账，后续巡检仍会重试', async () => {
  const fx = await fixture()
  let round = 0
  const capture = async () => {
    round += 1
    return { written: 0, skipped: round === 1 ? 'error' : 'no-target' }
  }
  const first = await backfillMemoryFromHistory('u-one', { ...fx, capture, limit: 1 })
  const second = await backfillMemoryFromHistory('u-one', { ...fx, capture, limit: 1 })
  assert.equal(first.checked, 1)
  assert.equal(second.checked, 1)
})

test('积压超过单轮上限时会分批排空，不会永久漏掉更早历史', async () => {
  const fx = await fixture()
  const dir = path.join(fx.usersRoot, 'u-one', 'workspace', '.chat-history')
  const rows = []
  for (let index = 0; index < 35; index += 1) {
    const minute = String(index).padStart(2, '0')
    rows.push({ role: 'user', text: `历史任务 ${index}`, at: `2026-01-02T00:${minute}:00Z` })
    rows.push({ role: 'assistant', text: `已完成 ${index}`, at: `2026-01-02T00:${minute}:01Z` })
  }
  await fs.writeFile(path.join(dir, 'backlog.jsonl'), `${rows.map(JSON.stringify).join('\n')}\n`)

  const capture = async () => ({ written: 0, skipped: 'nothing-worth' })
  const first = await backfillMemoryFromHistory('u-one', { ...fx, capture, limit: 30 })
  const second = await backfillMemoryFromHistory('u-one', { ...fx, capture, limit: 30 })
  const third = await backfillMemoryFromHistory('u-one', { ...fx, capture, limit: 30 })

  assert.equal(first.checked, 30)
  assert.equal(second.checked, 7)
  assert.equal(third.checked, 0)
})
