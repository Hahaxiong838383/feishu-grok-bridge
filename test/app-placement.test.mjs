import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppPlacementLease, shouldUseAppPlacement } from '../lib/app-placement.mjs'

test('cross-site placement applies only to user apps; owner remains local-lock only', () => {
  const placement = { enabled: true }
  assert.equal(shouldUseAppPlacement({ kind: 'user' }, placement), true)
  assert.equal(shouldUseAppPlacement({ kind: 'owner' }, placement), false)
  assert.equal(shouldUseAppPlacement({ kind: 'user' }, { enabled: false }), false)
})

test('client lease closes on rejected renewal and releases on stop', async () => {
  const calls = []
  let lost = ''
  const controlClient = {
    enabled: true,
    async claimAppPlacement(body) {
      calls.push(['claim', body])
      return { ok: true, lease: { leaseId: 'lease-1', expiresAt: '2099-01-01T00:00:00Z' } }
    },
    async renewAppPlacement(body) {
      calls.push(['renew', body])
      return { ok: false }
    },
    async releaseAppPlacement(body) {
      calls.push(['release', body])
      return { ok: true }
    },
  }
  const guard = createAppPlacementLease({
    controlClient,
    appId: 'cli_test',
    site: 'mini',
    instanceId: 'mini:1',
    renewMs: 60_000,
    onLost: async (reason) => {
      lost = String(reason)
    },
  })
  await guard.start()
  assert.equal(guard.snapshot().leaseId, 'lease-1')
  assert.equal(await guard.renew(), false)
  assert.match(lost, /renew rejected/)
  await guard.stop()
  assert.equal(calls[0][0], 'claim')
})

test('client lease publishes refreshed expiry for health reporting', async () => {
  const observed = []
  let renewCount = 0
  const controlClient = {
    enabled: true,
    async claimAppPlacement() {
      return { ok: true, lease: { leaseId: 'lease-health', expiresAt: '2026-07-31T03:00:00Z' } }
    },
    async renewAppPlacement() {
      renewCount += 1
      return {
        ok: true,
        lease: { leaseId: 'lease-health', expiresAt: `2026-07-31T03:00:0${renewCount}Z` },
      }
    },
    async releaseAppPlacement() {
      return { ok: true }
    },
  }
  const guard = createAppPlacementLease({
    controlClient,
    appId: 'cli_health',
    site: 'mini',
    instanceId: 'mini:health',
    renewMs: 60_000,
    onLease: (lease) => observed.push(lease.expiresAt),
  })
  await guard.start()
  assert.equal(await guard.renew(), true)
  assert.deepEqual(observed, ['2026-07-31T03:00:00Z', '2026-07-31T03:00:01Z'])
  await guard.stop()
})
