import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

test('执行面镜像、编辑与定时清理均接入 lifecycle sidecar', async () => {
  const mirror = await fs.readFile(new URL('../lib/memory-mirror.mjs', import.meta.url), 'utf8')
  const bridge = await fs.readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
  assert.match(mirror, /createMemoryLifecycleStore/)
  assert.match(mirror, /lifecycleToTier\(lifecycle\.lifecycle\)/)
  // H-0065 起 set 第 5 参带分类来源（source/confidence），wiring 断言随签名走
  assert.match(mirror, /await lifecycleStore\.set\(uid, page, lifecycle, tier, extra\)/)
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
  // v1.37.0 混合版：四个下拉 + 两个勾选换成编辑窗的圆片组（memMetaRender），
  // 锁的意图不变——lifecycle / cognitiveType / kind 双维分类、固定、显式到期
  // 六项能力一个都不能少；memSave 必须把它们全部随 edit op 发往执行机。
  const source = await fs.readFile(new URL('../control-plane/lib/html.mjs', import.meta.url), 'utf8')
  for (const id of ['memExpires', 'memAutoExpire', 'memMetaOpts']) {
    assert.match(source, new RegExp(`id="${id}"`))
  }
  const meta = source.match(/function memMetaRender[\s\S]*?\n}/)[0]
  assert.match(meta, /\['short','短期'\],\['mid','中期'\],\['long','长期'\]/)
  assert.match(meta, /\['episodic','情景'\],\['semantic','语义'\]/)
  assert.match(meta, /\['fact','事实'\],\['rule','规则'\],\['decision','决策'\],\['gotcha','踩坑'\]/)
  assert.match(meta, /MEM_META\.pinned/)
  assert.match(source, /到期后自动删除/)
  // memSave 必须从 MEM_META 取全六项发 op——控件换形态不许丢字段
  const save = source.match(/function memSave[\s\S]*?\n}/)[0]
  for (const field of ['lifecycle', 'cognitiveType', 'memoryKind', 'pinned', 'expiresAt', 'autoExpire']) {
    assert.match(save, new RegExp(field))
  }
})

test('H-0065 多跳链完整：bridge 产出 → 控制面白名单 → 界面消费（漏任一跳=徽章静默消失）', async () => {
  // 2026-08-10 真机教训：执行面 source=auto 落盘成功、UI 也写了消费，
  // 但控制面 /internal/memory-mirror 的字段白名单没收 classifySource——
  // 中间跳静默吃掉字段，界面永远没徽章。三跳各锁一个源码锚。
  const mirror = await fs.readFile(new URL('../lib/memory-mirror.mjs', import.meta.url), 'utf8')
  const server = await fs.readFile(new URL('../control-plane/server.mjs', import.meta.url), 'utf8')
  const html = await fs.readFile(new URL('../control-plane/lib/html.mjs', import.meta.url), 'utf8')
  assert.match(mirror, /classifySource: lifecycleEntries\[pageKey\]\?\.source/)
  assert.match(server, /classifySource: \['auto', 'manual', 'default'\]\.includes/)
  assert.match(server, /classifyConfidence:/)
  assert.match(html, /classifySource==='auto'/)
  // frontmatter 剥离：非缺省 tier 的页带 `---\ntier: …---` 头，不剥会在用户
  // 保存时当正文写回（双重 frontmatter）
  assert.match(mirror, /scrubSecrets\(stripAiMemoryFrontmatter\(raw\)\)/)
})
