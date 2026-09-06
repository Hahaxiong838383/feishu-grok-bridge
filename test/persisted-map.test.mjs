/** 落盘 Map：set/delete 落盘、load 读回、坏文件当空、Map 语义。 */
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createPersistedMap } from '../lib/persisted-map.mjs'

test('set/delete 落盘，新实例 load 读回；坏文件当空不抛', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-pmap-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'nested', 'm.json')
  const a = createPersistedMap(file)
  a.set('u1', 'h1').set('u2', 'h2')
  a.delete('u2')
  await a.flush()
  const b = createPersistedMap(file)
  assert.equal(await b.load(), 1)
  assert.equal(b.get('u1'), 'h1')
  assert.equal(b.has('u2'), false)
  assert.equal(b.size, 1)
  await fsp.writeFile(file, '{not json')
  const logs = []
  const c = createPersistedMap(file, { log: (...x) => logs.push(x.join(' ')) })
  assert.equal(await c.load(), 0)
  assert.ok(logs.some((l) => l.startsWith('persisted map load fail')))
})
