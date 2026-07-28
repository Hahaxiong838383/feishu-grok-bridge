#!/usr/bin/env node
/**
 * P2 unit tests: debounce, send-rate, session-runtime, queue depth.
 */
import assert from 'node:assert/strict'
import { createInboundDebounce, mergeDebouncedTexts } from '../lib/inbound-debounce.mjs'
import { createSendRateLimiter } from '../lib/send-rate.mjs'
import { createSessionQueue } from '../lib/session-queue.mjs'
import { createSessionRuntime } from '../lib/session-runtime.mjs'
import { EventEmitter } from 'node:events'

let n = 0
function ok(m) {
  n += 1
  console.log('  ✓', m)
}

async function testMerge() {
  console.log('mergeDebouncedTexts')
  assert.equal(mergeDebouncedTexts(['a']), 'a')
  assert.match(mergeDebouncedTexts(['a', 'b']), /消息 1\/2/)
  assert.match(mergeDebouncedTexts(['a', 'b']), /消息 2\/2/)
  ok('merge numbered')
}

async function testDebounce() {
  console.log('inbound-debounce')
  const d = createInboundDebounce({ delayMs: 80, maxBatch: 10 })
  const flushes = []
  const p1 = d.push('k', { text: 'one', messageId: 'm1' }, async (batch) => {
    flushes.push(batch.texts.join('|'))
    return batch.texts.length
  })
  const p2 = d.push('k', { text: 'two', messageId: 'm2' }, async (batch) => {
    flushes.push(batch.texts.join('|'))
    return batch.texts.length
  })
  const r = await Promise.all([p1, p2])
  assert.equal(flushes.length, 1)
  assert.equal(flushes[0], 'one|two')
  assert.equal(r[0], 2)
  ok('rapid messages merge into one flush')

  let mergedMeta = null
  const d2 = createInboundDebounce({ delayMs: 80, maxBatch: 10 })
  const m1 = d2.push(
    'media',
    { text: '看附件', meta: { hasMedia: true, mediaFiles: ['/tmp/a.png'] } },
    async (batch) => {
      mergedMeta = batch.meta
    },
  )
  const m2 = d2.push(
    'media',
    { text: '再分析', meta: { hasMedia: false, mediaFiles: [] } },
    async (batch) => {
      mergedMeta = batch.meta
    },
  )
  await Promise.all([m1, m2])
  assert.equal(mergedMeta.hasMedia, true)
  assert.deepEqual(mergedMeta.mediaFiles, ['/tmp/a.png'])
  ok('debounce keeps media flag across rapid messages')
}

async function testSendRate() {
  console.log('send-rate')
  const times = []
  const lim = createSendRateLimiter({ minIntervalMs: 50, maxTries: 3, log: () => {} })
  await lim.schedule(async () => {
    times.push(Date.now())
    return 1
  })
  await lim.schedule(async () => {
    times.push(Date.now())
    return 2
  })
  assert.ok(times[1] - times[0] >= 45, 'min interval enforced')

  let tries = 0
  const lim2 = createSendRateLimiter({ minIntervalMs: 0, maxTries: 3, log: () => {} })
  const v = await lim2.schedule(async () => {
    tries += 1
    if (tries < 3) throw new Error('rate limit 429')
    return 'ok'
  })
  assert.equal(v, 'ok')
  assert.equal(tries, 3)
  ok('throttle + retry on 429')
}

async function testRuntimeStop() {
  console.log('session-runtime')
  const rt = createSessionRuntime()
  const fake = new EventEmitter()
  fake.kill = (sig) => {
    fake._sig = sig
    setImmediate(() => fake.emit('close', 1))
  }
  rt.registerChild('s1', fake)
  assert.equal(rt.isBusy('s1'), true)
  assert.equal(rt.stop('s1'), true)
  assert.equal(rt.wasStopRequested('s1'), true)
  assert.equal(fake._sig, 'SIGTERM')
  await new Promise((r) => setTimeout(r, 20))
  ok('stop kills child and flags stopRequested')
}

async function testQueueDepth() {
  console.log('queue depth')
  const q = createSessionQueue({ maxParallel: 2 })
  let depthAtStart = 0
  const p1 = q.enqueue('x', async () => {
    depthAtStart = q.depth('x')
    await new Promise((r) => setTimeout(r, 60))
  })
  const p2 = q.enqueue('x', async () => {})
  assert.ok(q.depth('x') >= 1)
  await Promise.all([p1, p2])
  assert.equal(q.depth('x'), 0)
  assert.ok(depthAtStart >= 1)
  ok('depth tracks queued+running')
}

async function main() {
  console.log('P2 unit tests')
  await testMerge()
  await testDebounce()
  await testSendRate()
  await testRuntimeStop()
  await testQueueDepth()
  console.log(`\nAll ${n} P2 checks passed.`)
}

main().catch((e) => {
  console.error('FAIL', e)
  process.exit(1)
})
