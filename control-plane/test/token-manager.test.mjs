import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../lib/store.mjs'
import { createTokenManager } from '../lib/token-manager.mjs'
import { createVault } from '../lib/vault.mjs'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-token-manager-'))
after(() => fs.rm(tmp, { recursive: true, force: true }))

async function makeWorld(name, refresh) {
  const store = createStore(path.join(tmp, `${name}.json`), { log: () => {} })
  await store.load()
  await store.upsert('u1', { appId: 'cli_u1', unionId: 'on_u1', tenantKey: 'tk', engine: 'kimi' })
  const user = store.get('u1')
  const vault = createVault(path.join(tmp, `${name}-vault`), crypto.randomBytes(32))
  await vault.write(user.personId, {
    kimi: {
      access_token: 'old-access',
      refresh_token: 'refresh-1',
      expires_at: Math.floor(Date.now() / 1000) + 300,
      expires_in: 900,
      device_id: 'device-1',
      obtained_at: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
    },
  })
  const manager = createTokenManager({ vault, store, kimiRefreshFn: refresh })
  return { manager, store, user, vault }
}

test('Kimi 任务拉凭据前会刷新超过两分钟的短效 access token', async () => {
  let calls = 0
  const { manager, user, vault } = await makeWorld('refresh', async () => {
    calls += 1
    return {
      access_token: 'fresh-access',
      refresh_token: 'refresh-2',
      expires_at: Math.floor(Date.now() / 1000) + 600,
      expires_in: 900,
      obtained_at: new Date().toISOString(),
    }
  })

  const result = await manager.ensureFreshKimi(user)
  assert.equal(result.refreshed, true)
  assert.equal(calls, 1)
  assert.equal((await vault.read(user.personId)).kimi.access_token, 'fresh-access')
})

test('同一 person 的并发任务只触发一次 Kimi refresh', async () => {
  let calls = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { manager, user } = await makeWorld('coalesce', async () => {
    calls += 1
    await gate
    return {
      access_token: 'fresh-access',
      refresh_token: 'refresh-2',
      expires_at: Math.floor(Date.now() / 1000) + 600,
      expires_in: 900,
      obtained_at: new Date().toISOString(),
    }
  })

  const first = manager.ensureFreshKimi(user)
  const second = manager.ensureFreshKimi(user)
  release()
  const results = await Promise.all([first, second])
  assert.equal(calls, 1)
  assert.equal(results.every((item) => item.refreshed), true)
})

test('两分钟内的新 token 不重复刷新', async () => {
  let calls = 0
  const { manager, user, vault } = await makeWorld('fresh', async () => {
    calls += 1
    throw new Error('不应刷新')
  })
  const current = await vault.read(user.personId)
  await vault.write(user.personId, {
    kimi: { ...current.kimi, obtained_at: new Date().toISOString() },
  })

  const result = await manager.ensureFreshKimi(user)
  assert.equal(result.refreshed, false)
  assert.equal(calls, 0)
})

test('refresh token 被撤销时标记 needRebind', async () => {
  const revoked = Object.assign(new Error('revoked'), { revoked: true })
  const { manager, store, user } = await makeWorld('revoked', async () => {
    throw revoked
  })

  const result = await manager.ensureFreshKimi(user)
  assert.equal(result.revoked, true)
  assert.equal(store.getPerson(user.personId).subs.kimi.needRebind, true)
})
