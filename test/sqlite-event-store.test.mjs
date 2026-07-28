import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createSqliteEventStore } from '../lib/sqlite-event-store.mjs'

test('SQLite event store 并发事务追加不丢写且 eventId 幂等', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-sqlite-store-'))
  const store = await createSqliteEventStore({ file: path.join(root, 'state.sqlite'), required: true })
  await Promise.all(
    Array.from({ length: 40 }, (_, index) => Promise.resolve().then(() =>
      store.append('tasks', 'scope-a', { eventId: `ev-${index}`, type: 'accepted', value: index }),
    )),
  )
  store.append('tasks', 'scope-a', { eventId: 'ev-3', type: 'accepted', value: 999 })
  const events = store.read('tasks', 'scope-a')
  assert.equal(events.length, 40)
  assert.deepEqual(events.map((event) => event.seq), Array.from({ length: 40 }, (_, index) => index + 1))
  assert.equal(events.find((event) => event.eventId === 'ev-3').value, 3)
  assert.equal((await fs.stat(path.join(root, 'state.sqlite'))).mode & 0o777, 0o600)
  store.close()
})

test('SQLite event store 隔离 scope、支持 checkpoint 后压缩', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-sqlite-compact-'))
  const store = await createSqliteEventStore({ file: path.join(root, 'state.sqlite'), required: true })
  store.append('rpc', 'a', { eventId: 'a1', type: 'request' })
  store.append('rpc', 'a', { eventId: 'a2', type: 'result' })
  store.append('rpc', 'b', { eventId: 'b1', type: 'request' })
  const deleted = store.compact('rpc', 'a', { throughSeq: 1 })
  assert.equal(deleted, 1)
  assert.deepEqual(store.read('rpc', 'a').map((event) => event.eventId), ['a2'])
  assert.deepEqual(store.read('rpc', 'b').map((event) => event.eventId), ['b1'])
  store.close()
})
