/** 派发保持：无文件/过期不等；有效则等到撤掉；超过上限放行并记账；快照。 */
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createDispatchHold, readDispatchHold } from '../lib/dispatch-hold.mjs'

async function tmpFile(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-hold-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  return path.join(dir, 'runner-dispatch-hold.json')
}

test('无文件 / 坏文件 / 过期文件 → 不等；有效 → active', async (t) => {
  const file = await tmpFile(t)
  const now = 1_757_000_000_000
  assert.equal(readDispatchHold(file, { now: () => now }), null)
  await fsp.writeFile(file, '{bad')
  assert.equal(readDispatchHold(file, { now: () => now }), null)
  await fsp.writeFile(file, JSON.stringify({ reason: 'x', until: new Date(now - 1).toISOString() }))
  assert.equal(readDispatchHold(file, { now: () => now }).active, false)
  await fsp.writeFile(file, JSON.stringify({ reason: 'worker restart', until: new Date(now + 60_000).toISOString() }))
  const h = createDispatchHold({ file, now: () => now })
  assert.equal(h.isActive(), true)
  const r = await createDispatchHold({ file: `${file}.none`, now: () => now }).waitForRelease('t')
  assert.deepEqual(r, { held: false, waitedMs: 0 })
})

test('有效保持：等到文件撤掉才放行，期间 waiting=1，记 holdsSeen/maxWaitedMs', async (t) => {
  const file = await tmpFile(t)
  let clock = 1_757_000_000_000
  await fsp.writeFile(file, JSON.stringify({ reason: 'worker restart', until: new Date(clock + 60_000).toISOString() }))
  const logs = []
  let polls = 0
  const h = createDispatchHold({
    file,
    pollMs: 250,
    now: () => clock,
    sleep: async () => {
      polls += 1
      clock += 250
      if (polls === 3) await fsp.rm(file)
    },
    log: (...a) => logs.push(a.join(' ')),
  })
  const p = h.waitForRelease('run:abc')
  assert.equal(h.snapshot().waiting, 1)
  const r = await p
  assert.equal(r.held, true)
  assert.equal(r.forced, false)
  assert.equal(r.waitedMs, 750)
  const s = h.snapshot()
  assert.equal(s.waiting, 0)
  assert.equal(s.holdsSeen, 1)
  assert.equal(s.maxWaitedMs, 750)
  assert.ok(logs.some((l) => l.startsWith('dispatch hold: waiting') && l.includes('reason=worker restart')))
  assert.ok(logs.some((l) => l.startsWith('dispatch hold: released waitedMs=750')))
})

test('超过 maxWaitMs：放行并记 forcedThrough（安全阀，不能无限扣任务）', async (t) => {
  const file = await tmpFile(t)
  let clock = 1_757_000_000_000
  await fsp.writeFile(file, JSON.stringify({ reason: 'stuck', until: new Date(clock + 600_000).toISOString() }))
  const logs = []
  const h = createDispatchHold({ file, pollMs: 1000, maxWaitMs: 3000, now: () => clock, sleep: async () => { clock += 1000 }, log: (...a) => logs.push(a.join(' ')) })
  const r = await h.waitForRelease('run:x')
  assert.equal(r.forced, true)
  assert.equal(r.waitedMs, 3000)
  assert.equal(h.snapshot().forcedThrough, 1)
  assert.ok(logs.some((l) => l.startsWith('dispatch hold: max wait exceeded')))
})
