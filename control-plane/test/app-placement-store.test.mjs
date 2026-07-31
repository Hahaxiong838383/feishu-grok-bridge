import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createAppPlacementStore } from '../lib/app-placement-store.mjs'

test('app placement lease is exclusive, renewable, releasable and recoverable after ttl', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-placement-'))
  const file = path.join(dir, 'leases.json')
  let clock = Date.parse('2026-07-31T00:00:00Z')
  const store = createAppPlacementStore(file, { now: () => clock })
  await store.load()

  const first = await store.claim({ appId: 'cli_test', site: 'dev198', instanceId: 'dev198:1', ttlMs: 20_000 })
  assert.equal(first.ok, true)
  assert.ok(first.lease.leaseId)

  const conflict = await store.claim({ appId: 'cli_test', site: 'mini', instanceId: 'mini:1', ttlMs: 20_000 })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.conflict, true)

  clock += 5_000
  const renewed = await store.renew({
    appId: 'cli_test',
    site: 'dev198',
    instanceId: 'dev198:1',
    leaseId: first.lease.leaseId,
    ttlMs: 20_000,
  })
  assert.equal(renewed.ok, true)

  const wrongRelease = await store.release({ appId: 'cli_test', leaseId: 'wrong' })
  assert.equal(wrongRelease.released, false)
  const released = await store.release({ appId: 'cli_test', leaseId: first.lease.leaseId })
  assert.equal(released.released, true)

  const mini = await store.claim({ appId: 'cli_test', site: 'mini', instanceId: 'mini:1', ttlMs: 15_000 })
  assert.equal(mini.ok, true)
  clock += 16_000
  await store.purgeExpired()
  assert.equal(store.get('cli_test'), null)
  const reclaimed = await store.claim({ appId: 'cli_test', site: 'dev198', instanceId: 'dev198:2', ttlMs: 15_000 })
  assert.equal(reclaimed.ok, true)
})

test('simultaneous cross-site claims serialize so exactly one site wins', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-placement-race-'))
  const store = createAppPlacementStore(path.join(dir, 'leases.json'))
  await store.load()
  const [dev198, mini] = await Promise.all([
    store.claim({ appId: 'cli_race', site: 'dev198', instanceId: 'dev198:1' }),
    store.claim({ appId: 'cli_race', site: 'mini', instanceId: 'mini:1' }),
  ])
  assert.equal([dev198, mini].filter((item) => item.ok).length, 1)
  assert.equal([dev198, mini].filter((item) => item.conflict).length, 1)
  assert.equal(store.snapshot().leases.length, 1)
})
