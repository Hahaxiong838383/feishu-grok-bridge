import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMemoryManageStore } from '../lib/memory-manage-store.mjs'
import { withFileMutationQueue } from '../lib/file-mutation-queue.mjs'

async function tempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'h-memory-store-'))
}

test('同一文件 mutation 串行，不同文件保持并发', async () => {
  const dir = await tempDir()
  const a = path.join(dir, 'a.json')
  const b = path.join(dir, 'b.json')
  const order = []
  let releaseA
  const waitA = new Promise((resolve) => { releaseA = resolve })
  const first = withFileMutationQueue(a, async () => {
    order.push('a1-start')
    await waitA
    order.push('a1-end')
  })
  const second = withFileMutationQueue(a, async () => order.push('a2'))
  const other = withFileMutationQueue(b, async () => order.push('b1'))
  await other
  assert.deepEqual(order, ['a1-start', 'b1'])
  releaseA()
  await Promise.all([first, second])
  assert.deepEqual(order, ['a1-start', 'b1', 'a1-end', 'a2'])
})

test('单次 mutation 失败不会阻塞同文件后续任务', async () => {
  const dir = await tempDir()
  const file = path.join(dir, 'recover.json')
  await assert.rejects(
    withFileMutationQueue(file, async () => {
      throw new Error('expected failure')
    }),
    /expected failure/,
  )
  const result = await withFileMutationQueue(file, async () => 'recovered')
  assert.equal(result, 'recovered')
})

test('20 个并发记忆操作不丢失，完成与新增并发也不覆盖', async () => {
  const dir = await tempDir()
  const store = createMemoryManageStore(dir)
  const created = await Promise.all(
    Array.from({ length: 20 }, (_, i) => store.enqueueOp('u1', { kind: 'edit', path: `memory/${i}.md` })),
  )
  assert.equal(created.filter((r) => r.ok).length, 20)
  assert.equal((await store.pendingOps('u1')).length, 20)

  const completing = created.slice(0, 10).map((r) => ({ id: r.id, ok: true }))
  const [applied, rejected] = await Promise.all([
    store.applyResults('u1', completing),
    store.enqueueOp('u1', { kind: 'edit', path: 'memory/new.md' }),
  ])
  assert.equal(applied.applied, 10)
  assert.equal(rejected.ok, true)
  const status = await store.status('u1')
  assert.equal(status.pending.length, 11)
  assert.equal(status.done.length, 10)
  const raw = JSON.parse(await fs.readFile(path.join(dir, 'u1.ops.json'), 'utf8'))
  assert.equal(raw.pending.length, 11)
  assert.equal(raw.done.length, 10)
})
