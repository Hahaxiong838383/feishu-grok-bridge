/** 分批并发：结果保序、批内并发批间串行、任一失败即抛。 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { runInBatches } from '../lib/batched.mjs'

test('保序 + 批内并发批间串行', async () => {
  const started = []
  let inflight = 0
  let maxInflight = 0
  const out = await runInBatches([1, 2, 3, 4, 5], 2, async (x) => {
    started.push(x)
    inflight += 1
    maxInflight = Math.max(maxInflight, inflight)
    await new Promise((r) => setTimeout(r, 5))
    inflight -= 1
    return x * 10
  })
  assert.deepEqual(out, [10, 20, 30, 40, 50])
  assert.equal(maxInflight, 2)
  assert.deepEqual(started, [1, 2, 3, 4, 5])
})

test('任一失败即抛；size 非法按 1 处理；空数组给空', async () => {
  await assert.rejects(runInBatches([1, 2], 2, async (x) => { if (x === 2) throw new Error('boom'); return x }), /boom/)
  assert.deepEqual(await runInBatches([1, 2], 0, async (x) => x), [1, 2])
  assert.deepEqual(await runInBatches([], 3, async (x) => x), [])
})
