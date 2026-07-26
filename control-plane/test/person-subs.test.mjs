/**
 * Phase C1 · 订阅 Person 级化（v1.18.0）。
 *
 * 锁四件事：①迁移把同 person 多份同 provider 凭据合成一份（rotation war 红线）
 * 且幂等；②合并读 person 优先 uid 兜底；③状态落账分派（person.subs / user）；
 * ④token-manager 的 needRebind 回写不会用 personId 造出幽灵用户。
 *
 * 跑：node --test test/person-subs.test.mjs
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../lib/store.mjs'
import { createVault } from '../lib/vault.mjs'
import {
  landSubState,
  markNeedRebind,
  migrateVaultToPersons,
  readMergedCreds,
  subStateFor,
  vaultKeyFor,
} from '../lib/person-subs.mjs'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-psubs-'))
after(() => fs.rm(tmp, { recursive: true, force: true }))
const KEY = crypto.randomBytes(32)

async function mkWorld(name) {
  const store = createStore(path.join(tmp, `${name}.json`), { log: () => {} })
  await store.load()
  const vault = createVault(path.join(tmp, `${name}-vault`), KEY)
  return { store, vault }
}

test('迁移：同 person 两份 xai 合成 boundAt 最新的一份，uid 条目清空', async () => {
  const { store, vault } = await mkWorld('mig')
  await store.upsert('a1', {
    appId: 'cli_1', unionId: 'on_p', tenantKey: 'tk',
    xai: { bound: true, boundAt: '2026-07-20T00:00:00Z', email: 'old@x.com' },
  })
  await store.upsert('a2', {
    appId: 'cli_2', unionId: 'on_p', tenantKey: 'tk',
    xai: { bound: true, boundAt: '2026-07-25T00:00:00Z', email: 'new@x.com' },
  })
  await vault.write('a1', { xai: { access: 'tok-old', refresh: 'r-old' } })
  await vault.write('a2', { xai: { access: 'tok-new', refresh: 'r-new' } })
  const pid = store.get('a1').personId
  assert.ok(pid && pid === store.get('a2').personId)

  const r = await migrateVaultToPersons({ store, vault, providers: ['xai', 'kimi', 'zhipu', 'minimax'], log: () => {} })
  assert.equal(r.moved, 1)
  // person 条目 = boundAt 最新的那份；两个 uid 条目该 provider 全清
  assert.equal((await vault.read(pid)).xai.access, 'tok-new')
  assert.equal((await vault.read('a1')).xai, null)
  assert.equal((await vault.read('a2')).xai, null)
  // 状态真源在 person.subs；user 级清为未绑定（防旧路径读到冒充有效的占位）
  assert.equal(store.getPerson(pid).subs.xai.bound, true)
  assert.equal(store.getPerson(pid).subs.xai.email, 'new@x.com')
  assert.equal(store.get('a1').xai.bound, false)
  // 幂等：再跑一遍什么都不动
  const r2 = await migrateVaultToPersons({ store, vault, providers: ['xai'], log: () => {} })
  assert.equal(r2.moved + r2.dropped, 0)
  // subStateFor：两个 Bot 看到的都是 person 那份
  assert.equal(subStateFor(store, store.get('a1'), 'xai').bound, true)
  assert.equal(subStateFor(store, store.get('a2'), 'xai').email, 'new@x.com')
})

test('无 personId 的孤账号：迁移不动它，落账与读取都走 uid 级', async () => {
  const { store, vault } = await mkWorld('orphan')
  await store.upsert('solo', { appId: 'cli_s', xai: { bound: true } })
  await vault.write('solo', { xai: { access: 'tok-solo' } })
  const r = await migrateVaultToPersons({ store, vault, providers: ['xai'], log: () => {} })
  assert.equal(r.moved + r.dropped, 0)
  assert.equal((await vault.read('solo')).xai.access, 'tok-solo')
  assert.equal(vaultKeyFor(store.get('solo')), 'solo')
  await landSubState({ store }, 'solo', 'kimi', { bound: true })
  assert.equal(store.get('solo').kimi.bound, true)
  assert.equal(subStateFor(store, store.get('solo'), 'kimi').bound, true)
})

test('readMergedCreds：person 条目优先，provider 缺位回退 uid 条目', async () => {
  const { store, vault } = await mkWorld('merge')
  await store.upsert('m1', { appId: 'cli_m', unionId: 'on_m', tenantKey: 'tk' })
  const pid = store.get('m1').personId
  await vault.write(pid, { xai: { access: 'person-tok' }, kimi: null })
  await vault.write('m1', { xai: { access: 'uid-tok' }, kimi: { access_token: 'uid-kimi' } })
  const cred = await readMergedCreds(vault, store.get('m1'))
  assert.equal(cred.xai.access, 'person-tok', 'person 条目必须优先')
  assert.equal(cred.kimi.access_token, 'uid-kimi', 'person 缺位（null）必须回退 uid')
})

test('markNeedRebind：personId 键落 person.subs，绝不造幽灵用户', async () => {
  const { store, vault } = await mkWorld('rebind')
  await store.upsert('r1', { appId: 'cli_r', unionId: 'on_r', tenantKey: 'tk' })
  const pid = store.get('r1').personId
  await markNeedRebind({ store }, pid, 'xai')
  assert.equal(store.getPerson(pid).subs.xai.needRebind, true)
  assert.equal(store.get(pid), null, 'personId 被 upsert 成用户了——幽灵用户回归')
  // uid 键照旧落 user；孤儿键什么都不写
  await markNeedRebind({ store }, 'r1', 'kimi')
  assert.equal(store.get('r1').kimi.needRebind, true)
  await markNeedRebind({ store }, 'ghost-key', 'xai')
  assert.equal(store.get('ghost-key'), null)
  void vault
})

test('landSubState：有 person 的用户落 person.subs，user 级不再被写', async () => {
  const { store } = await mkWorld('land')
  await store.upsert('l1', { appId: 'cli_l', unionId: 'on_l', tenantKey: 'tk' })
  const pid = store.get('l1').personId
  await landSubState({ store }, 'l1', 'minimax', { bound: true, boundAt: 'T' })
  assert.equal(store.getPerson(pid).subs.minimax.bound, true)
  // user 级 minimax 保持默认（undefined）——真源只有一处
  assert.equal(store.get('l1').minimax, undefined)
})
