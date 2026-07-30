import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

test('执行面镜像、编辑与定时清理均接入 lifecycle sidecar', async () => {
  const mirror = await fs.readFile(new URL('../lib/memory-mirror.mjs', import.meta.url), 'utf8')
  const bridge = await fs.readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
  assert.match(mirror, /createMemoryLifecycleStore/)
  assert.match(mirror, /lifecycleToTier\(lifecycle\.lifecycle\)/)
  assert.match(mirror, /await lifecycleStore\.set\(uid, page, lifecycle, tier\)/)
  assert.match(mirror, /export async function sweepExpiredMemory/)
  assert.match(bridge, /H_MEMORY_LIFECYCLE/)
  assert.match(bridge, /sweepExpiredMemory\(uid, mem/)
})

test('控制面只允许固定的生命周期、认知类型、内容类别和原生 tier', async () => {
  const source = await fs.readFile(new URL('../control-plane/server.mjs', import.meta.url), 'utf8')
  assert.match(source, /\['short', 'mid', 'long'\]\.includes/)
  assert.match(source, /\['episodic', 'semantic'\]\.includes/)
  assert.match(source, /\['fact', 'rule', 'decision', 'gotcha'\]\.includes/)
  assert.match(source, /bad memoryKind/)
  assert.match(source, /op\.autoExpire = Boolean\(body\.autoExpire && expiresAt\)/)
})

test('用户后台提供双维分类、固定与显式到期清理控件', async () => {
  const source = await fs.readFile(new URL('../control-plane/lib/html.mjs', import.meta.url), 'utf8')
  for (const id of ['memLifecycle', 'memCognitive', 'memKind', 'memPinned', 'memExpires', 'memAutoExpire']) {
    assert.match(source, new RegExp(`id="${id}"`))
  }
  assert.match(source, /生命周期/)
  assert.match(source, /认知类型/)
  assert.match(source, /到期后自动删除/)
})
