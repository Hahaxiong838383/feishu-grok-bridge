import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMemoryRefreshScheduler } from '../lib/memory-refresh.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(HERE, '..', 'bridge.mjs')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('同 uid 连续捕获只刷新一次，并采用最后一次 org', async () => {
  const calls = []
  const scheduler = createMemoryRefreshScheduler({
    delayMs: 15,
    run: async (uid, org) => calls.push({ uid, org }),
  })
  scheduler.schedule('u-one', 'org-a')
  scheduler.schedule('u-one', 'org-b')
  scheduler.schedule('u-one', 'org-c')
  assert.equal(scheduler.pendingCount(), 1)
  await sleep(40)
  assert.deepEqual(calls, [{ uid: 'u-one', org: 'org-c' }])
})

test('不同 uid 独立刷新', async () => {
  const calls = []
  const scheduler = createMemoryRefreshScheduler({
    delayMs: 10,
    run: async (uid) => calls.push(uid),
  })
  scheduler.schedule('u-one', 'org-a')
  scheduler.schedule('u-two', 'org-b')
  assert.equal(scheduler.pendingCount(), 2)
  await sleep(35)
  assert.deepEqual(calls.sort(), ['u-one', 'u-two'])
})

test('刷新失败不锁死后续调度', async () => {
  let attempts = 0
  const errors = []
  const scheduler = createMemoryRefreshScheduler({
    delayMs: 5,
    run: async () => {
      attempts += 1
      if (attempts === 1) throw new Error('temporary')
    },
    onError: (uid, err) => errors.push({ uid, message: err.message }),
  })
  scheduler.schedule('u-one', 'org-a')
  await sleep(25)
  scheduler.schedule('u-one', 'org-a')
  await sleep(25)
  assert.equal(attempts, 2)
  assert.deepEqual(errors, [{ uid: 'u-one', message: 'temporary' }])
  assert.equal(scheduler.pendingCount(), 0)
})

test('capture 成功后接入短刷新，原生 90 秒兜底仍保留', async () => {
  const src = await fs.readFile(SRC, 'utf8')
  assert.match(src, /captureExchange\([\s\S]*?result\?\.written > 0[\s\S]*?capturedMemoryRefresh\.schedule\(ctx\.uid, ctx\.org\)/)
  assert.match(src, /MEMORY_CAPTURE_SYNC_DEBOUNCE_MS \|\| 2_000/)
  assert.match(src, /MEMORY_SYNC_DEBOUNCE_MS \|\| 90_000/)
  assert.match(src, /await pushMirror\(uid, org\)[\s\S]*?await pushMemoryDigest\(uid\)/)
})

test('历史补偿写入后也走短刷新，禁止立即补向量抢在文件监听器前', async () => {
  const src = await fs.readFile(SRC, 'utf8')
  const start = src.indexOf('async function backfillAllUserMemory')
  const end = src.indexOf('\n  if (process.env.H_MEMORY_HISTORY_BACKFILL', start)
  const body = src.slice(start, end)

  assert.match(body, /result\.written > 0\) capturedMemoryRefresh\.schedule\(uid, h\.ctx\.org\)/)
  assert.doesNotMatch(body, /result\.written > 0\) await runMemorySync/)
})
