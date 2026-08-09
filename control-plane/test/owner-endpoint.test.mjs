/**
 * v1.51.0 · Owner Bot 端点绑定：存储真函数往返 + server 路由作用域断言。
 *
 * 路由部分抠 server.mjs 对应**区段**断言（internal 段 / admin 段分开切），
 * 不做整文件 includes——同名字符串在注释里出现就恒绿
 * （[[feedback_criteria_must_match_object_variant]]）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createOwnerEndpointStore } from '../lib/owner-endpoint-store.mjs'

test('存储 · save/load/update/clear 往返 + 0600 + 坏文件按未绑定容错', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-owner-store-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'owner-endpoint.json')
  const store = createOwnerEndpointStore(file)

  // 文件不存在 = 未绑定（不是报错）
  assert.deepEqual((await store.load()).bound, false)

  await store.save({
    bound: true,
    baseUrl: 'https://gw.example.com/v1',
    host: 'gw.example.com',
    model: '',
    contextWindow: 500000,
    models: [{ id: 'grok-4.5' }, { id: 'gpt-5.5' }],
    modelsAt: '2026-08-09T00:00:00.000Z',
    boundAt: '2026-08-09T00:00:00.000Z',
  })
  const loaded = await store.load()
  assert.equal(loaded.bound, true)
  assert.equal(loaded.host, 'gw.example.com')
  assert.equal(loaded.contextWindow, 500000)
  assert.equal(loaded.models.length, 2)
  // key 永远不该出现在这个文件里（它走 vault）——整文件扫一遍
  const raw = await fs.readFile(file, 'utf8')
  assert.ok(!/api_key|access|token/i.test(raw), '元数据文件里绝不能有凭据形状的字段')
  const mode = (await fs.stat(file)).mode & 0o777
  assert.equal(mode, 0o600, '元数据文件必须 0600')

  await store.update({ model: 'grok-4.5' })
  assert.equal((await store.load()).model, 'grok-4.5')
  assert.equal((await store.load()).contextWindow, 500000, 'update 不能吃掉别的字段')

  await store.clear()
  const cleared = await store.load()
  assert.equal(cleared.bound, false)
  assert.equal(cleared.model, undefined, 'clear 后不许残留旧模型')

  // 坏 JSON：按未绑定容错（owner 有 auth.json 兜底，宁可回落也不能全灭）
  await fs.writeFile(file, '{corrupt', 'utf8')
  assert.equal((await store.load()).bound, false)
})

const serverSrc = await fs.readFile(new URL('../server.mjs', import.meta.url), 'utf8')

test('路由 · /internal/creds 的 owner 分支在 store.get 之前，且未绑定不带 needRebind', () => {
  const credsStart = serverSrc.indexOf("p.startsWith('/internal/creds/')")
  assert.ok(credsStart > 0, '没找到 creds 路由——结构变了，本断言失效')
  const credsBlock = serverSrc.slice(credsStart, credsStart + 3500)
  const ownerIdx = credsBlock.indexOf("uid === 'owner'")
  const storeGetIdx = credsBlock.indexOf('store.get(uid)')
  assert.ok(ownerIdx > 0, 'creds 路由里必须有 owner 分支')
  assert.ok(storeGetIdx > 0, 'creds 路由里必须还有租户的 store.get（回归锚）')
  assert.ok(ownerIdx < storeGetIdx, 'owner 分支必须在 store.get 之前提前返回，否则 owner 恒 404')
  const ownerBlock = credsBlock.slice(ownerIdx, storeGetIdx)
  assert.ok(ownerBlock.includes("mode: 'endpoint'"), 'owner 凭据形状必须与租户端点模式同构')
  assert.ok(ownerBlock.includes('xaiNeedRebind: false'), 'owner 未绑定必须是干净的 null，不带 needRebind')
})

test('路由 · owner 四接口全在 isAdmin gate 之后；meta 接口在 SERVICE_TOKEN 区内', () => {
  const adminGate = serverSrc.indexOf("if (!isAdmin) return json(res, 401")
  assert.ok(adminGate > 0)
  const afterGate = serverSrc.slice(adminGate)
  for (const route of [
    "'/admin/api/owner-endpoint'",
    "'/admin/api/owner-endpoint-model'",
    "'/admin/api/owner-endpoint-context'",
    "'/admin/api/owner-endpoint-clear'",
  ]) {
    assert.ok(afterGate.includes(route), `${route} 必须在 isAdmin gate 之后`)
    assert.ok(!serverSrc.slice(0, adminGate).includes(route), `${route} 不许出现在 gate 之前`)
  }
  const internalStart = serverSrc.indexOf("p.startsWith('/internal/')")
  const adminStart = serverSrc.indexOf("p === '/admin' || p.startsWith('/admin/')")
  const internalBlock = serverSrc.slice(internalStart, adminStart)
  assert.ok(internalBlock.includes('bearerOk(req, SERVICE_TOKEN)'), 'internal 区必须有 token 门（锚）')
  assert.ok(internalBlock.includes("p === '/internal/owner-endpoint'"), 'meta 接口必须在 internal 区内')
})

test('路由 · 绑定接口落 vault 键 owner + 换绑清模型；注册流拒绝保留字 uid', () => {
  const bindStart = serverSrc.indexOf("p === '/admin/api/owner-endpoint'")
  const bindBlock = serverSrc.slice(bindStart, bindStart + 2600)
  assert.ok(bindBlock.includes("vault.merge('owner'"), 'key 必须进 vault 键 owner（不是 vaultKeyFor）')
  assert.ok(bindBlock.includes("model: ''"), '换绑必须清掉旧选的模型（新池子多半没有它）')
  assert.ok(bindBlock.includes('discoverEndpointModels'), '绑定必须先打 /models 验活')
  assert.ok(serverSrc.includes(`finalUid === 'owner'`), "注册流必须拒绝 uid='owner'（creds 保留字）")
})
