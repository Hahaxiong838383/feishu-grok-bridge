import assert from 'node:assert/strict'
import test from 'node:test'

import { verifyMiniAbPair } from '../lib/mini-ab-observer.mjs'

const now = Date.parse('2026-07-31T12:00:00Z')

function snapshot(site, apps) {
  return {
    ok: true,
    appCount: Object.keys(apps).length,
    apps,
    queueDepthTotal: 0,
    deliveryOutbox: { pending: 0, retrying: 0 },
    deploy: { commit: 'a'.repeat(40), dirty: site === 'dev198' },
    version: 'aaaaaaaaaaaa',
  }
}

const owner = {
  kind: 'owner', connected: true, executionSite: 'dev198', lastError: null,
  behaviorContractVersion: '2026-07-31.4', placementLeaseExpiresAt: null,
}
const devUser = {
  kind: 'user', connected: true, executionSite: 'dev198', lastError: null,
  behaviorContractVersion: '2026-07-31.4', placementLeaseExpiresAt: '2026-07-31T12:01:00Z',
}
const miniUser = {
  kind: 'user', connected: true, executionSite: 'mini', lastError: null,
  behaviorContractVersion: '2026-07-31.4', placementLeaseExpiresAt: '2026-07-31T12:01:00Z',
}

test('短周期稳定性门验证连接、租约、契约、版本和双站唯一性', () => {
  const result = verifyMiniAbPair(
    snapshot('dev198', { owner, dev: devUser }),
    snapshot('mini', { mini: miniUser }),
    { now },
  )
  assert.equal(result.ok, true)
  assert.equal(result.appIntersection, 0)
  assert.equal(result.sites[0].owners, 1)
  assert.equal(result.sites[1].users, 1)
})

test('稳定性门拒绝过期租约、跨站重复 App 与 Outbox 堆积', () => {
  assert.throws(() => verifyMiniAbPair(
    snapshot('dev198', { owner, dev: devUser }),
    snapshot('mini', { mini: { ...miniUser, placementLeaseExpiresAt: '2026-07-31T11:59:00Z' } }),
    { now },
  ), /lease invalid/)

  assert.throws(() => verifyMiniAbPair(
    snapshot('dev198', { owner, same: devUser }),
    snapshot('mini', { same: miniUser }),
    { now },
  ), /overlap/)

  const mini = snapshot('mini', { mini: miniUser })
  mini.deliveryOutbox.pending = 1
  assert.throws(() => verifyMiniAbPair(snapshot('dev198', { owner, dev: devUser }), mini, { now }), /outbox/)
})
