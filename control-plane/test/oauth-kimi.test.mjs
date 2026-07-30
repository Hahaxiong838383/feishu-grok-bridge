import test from 'node:test'
import assert from 'node:assert/strict'
import { isKimiRefreshRevoked } from '../lib/oauth.mjs'

test('Kimi refresh 只有明确的授权拒绝才要求重绑', () => {
  assert.equal(isKimiRefreshRevoked(401, {}), true)
  assert.equal(isKimiRefreshRevoked(403, {}), true)
  assert.equal(isKimiRefreshRevoked(400, { error: 'invalid_grant' }), true)
})

test('Kimi refresh 普通 400 和临时故障不误标 needRebind', () => {
  assert.equal(isKimiRefreshRevoked(400, { error: 'invalid_request' }), false)
  assert.equal(isKimiRefreshRevoked(429, { error: 'slow_down' }), false)
  assert.equal(isKimiRefreshRevoked(503, { error: 'temporarily_unavailable' }), false)
})
