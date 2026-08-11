import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-memory-management-'))
const usersRoot = path.join(root, 'users')
const memoryRoot = path.join(root, 'memory')
process.env.H_USERS_ROOT = usersRoot
process.env.H_MEMORY_ROOT = memoryRoot

const { applyGrokSourceDelete, applyGrokSourceEdit, stripAiMemoryFrontmatter } = await import('../lib/memory-sync.mjs')
const { applyMemoryOps } = await import('../lib/memory-mirror.mjs')
const {
  DEFAULT_BEHAVIORAL_RULES,
  PROFILE_FILES,
  ensureProfileScaffold,
  readProfiles,
  writeProfile,
} = await import('../lib/profile-files.mjs')

test.after(async () => fs.rm(root, { recursive: true, force: true }))

test('人格与规则保存后重读不回退，规则可恢复默认', async () => {
  const uid = 'profile-user'
  await writeProfile(uid, 'soul', '# 新人格\n')
  await writeProfile(uid, 'rules', '# 新规则\n')
  let profiles = await readProfiles(uid)
  assert.match(profiles.find((p) => p.key === 'soul').content, /# 新人格/)
  assert.match(profiles.find((p) => p.key === 'rules').content, /# 新规则/)
  assert.ok(profiles.every((p) => !p.content.includes('h-profile-index:start')), '编辑面不得混入平台只读索引')
  const rawSoul = await fs.readFile(path.join(usersRoot, uid, 'SOUL.md'), 'utf8')
  assert.ok(rawSoul.includes('h-profile-index:start'), '真实文件仍须保留供助手读取的配置索引')

  await writeProfile(uid, 'rules', null, { reset: true })
  profiles = await readProfiles(uid)
  assert.ok(profiles.find((p) => p.key === 'rules').content.includes('### R01 — 一句话说清约束'))
})

test('用户误改旧版可见索引时只保存正文，不进入等待确认死循环', async () => {
  const uid = 'profile-managed-index-edit'
  await ensureProfileScaffold(uid)
  const before = (await readProfiles(uid)).find((p) => p.key === 'soul')
  assert.ok(!before.content.includes('h-profile-index:start'))

  const requested = `${before.content.trim()}\n\n- 用户新增的人格规则。\n`
  await writeProfile(uid, 'soul', requested)
  const after = (await readProfiles(uid)).find((p) => p.key === 'soul')
  assert.equal(after.content, requested)

  const raw = await fs.readFile(path.join(usersRoot, uid, 'SOUL.md'), 'utf8')
  assert.ok(raw.includes('h-profile-index:start'))
  assert.ok(raw.includes('- 用户新增的人格规则。'))
})

test('任意用户首次出现都会补齐四份配置，重复初始化不覆盖人工编辑', async () => {
  const uid = 'all-user-profile'
  const first = await ensureProfileScaffold(uid)
  assert.deepEqual(first.created.sort(), PROFILE_FILES.map((f) => f.key).sort())
  const profiles = await readProfiles(uid)
  assert.equal(profiles.length, 4)
  assert.ok(profiles.every((p) => p.exists && p.content.length > 0))

  const custom = '# 用户自己的规则\n- 不要覆盖我。\n'
  await writeProfile(uid, 'rules', custom)
  const second = await ensureProfileScaffold(uid)
  assert.deepEqual(second.created, [])
  const after = await readProfiles(uid)
  assert.ok(after.find((p) => p.key === 'rules').content.includes('- 不要覆盖我。'))
})

test('旧默认称呼只迁移未编辑模板；自定义称呼保留且工作区镜像即时同步', async () => {
  const uid = 'profile-migration'
  await fs.mkdir(path.join(usersRoot, uid, 'workspace'), { recursive: true })
  await fs.mkdir(path.join(usersRoot, uid, '.grok'), { recursive: true })
  const legacySoul = `# 我的助手人格（SOUL.md）

> 这份文件决定助手怎么称呼你、怎么说话、默认怎么做事。
> 改完保存，下一轮对话生效。也可以直接在飞书对助手说「以后…」，让它自己改这里。
> 下面是一份可直接使用的样板——按你的习惯改就行，不需要的整段删掉。

## 怎么称呼我
- 称呼我：老板
- 我说中文，回复也一律用中文。

## 说话风格
- 结论先行：第一句就给答案或结果，细节放后面。
- 简洁直接，不寒暄、不铺垫、不复述我的问题。
- 长内容用短列表或表格，不要大段散文。
- 不确定就说不确定，不要编。

## 做事偏好
- 能自己动手就别只给步骤：该查的查、该改的改、该跑的跑，做完汇报结果。
- 多步任务连续做完再报，不要每步都停下来问我。
- 改完东西自己先验证一遍（跑一下、读回来看看），失败就自己再试。
- 涉及删除、覆盖、对外发送这类不可逆操作，先问我一句。

## 我的固定信息
- 工作时间：（例：工作日 9:00–19:00，晚上 10 点后不接会议）
- 常用工具：（例：飞书、GitHub、阿里云）
- 我关心的项目：（例：XX 项目，重点是进度与风险）

## 其它约定
- （在这里补充任何你想让助手长期记住的习惯，一行一条）
`
  await fs.writeFile(path.join(usersRoot, uid, 'SOUL.md'), legacySoul)
  await fs.writeFile(path.join(usersRoot, uid, '.grok', 'AGENTS.md'), '## 我的通用约定\n')
  await fs.writeFile(path.join(usersRoot, uid, 'workspace', 'AGENTS.md'), '# AGENTS.md — 当前工作区约定\n')
  await fs.writeFile(path.join(usersRoot, uid, 'workspace', 'BEHAVIORAL_RULES.md'), '# 行为规则\n')
  await ensureProfileScaffold(uid)
  const migrated = await fs.readFile(path.join(usersRoot, uid, 'SOUL.md'), 'utf8')
  assert.ok(!migrated.includes('称呼我：老板'))
  assert.ok(migrated.includes('默认直接称“你”'))

  await writeProfile(uid, 'soul', '# 我的人格\n- 称呼我：川哥\n')
  const workspace = await fs.readFile(path.join(usersRoot, uid, 'workspace', 'AGENTS.md'), 'utf8')
  assert.ok(workspace.includes('称呼我：川哥'), '保存 SOUL 后运行镜像必须立即刷新')
  assert.ok(!workspace.includes('称呼我：老板'), '工作区不得残留旧称呼')
  const ui = (await readProfiles(uid)).find((p) => p.key === 'agents-workspace').content
  assert.ok(!ui.includes('h-soul:begin'), '用户界面不展示运行镜像')
  assert.ok(!ui.includes('h-profile-index:start'), '用户编辑框不得展示平台维护索引')
})

test('保存全局约定保留平台托管块，编辑框只展示可编辑正文', async () => {
  const uid = 'profile-managed-save'
  await ensureProfileScaffold(uid)
  const file = path.join(usersRoot, uid, '.grok', 'AGENTS.md')
  await fs.appendFile(file, '\n<!-- h-identity:start -->\n平台身份\n<!-- h-identity:end -->\n')
  await writeProfile(uid, 'agents-global', '## 我的通用约定\n- 删除前确认。\n')
  const disk = await fs.readFile(file, 'utf8')
  assert.ok(disk.includes('平台身份'))
  const ui = (await readProfiles(uid)).find((p) => p.key === 'agents-global').content
  assert.ok(ui.includes('删除前确认'))
  assert.ok(!ui.includes('平台身份'))
  assert.ok(!ui.includes('h-profile-index:start'))
})

test('Grok 记忆编辑同时回写原生源并更新同步状态', async () => {
  const uid = 'grok-user'
  const source = path.join(usersRoot, uid, '.grok', 'memory', 'MEMORY.md')
  await fs.mkdir(path.dirname(source), { recursive: true })
  await fs.writeFile(source, '# 旧内容\n')
  let mirrored = ''
  await applyGrokSourceEdit(uid, 'grok/MEMORY.md', '# 新内容\n', async () => {
    mirrored = '# 新内容\n'
  })
  assert.equal(await fs.readFile(source, 'utf8'), '# 新内容\n')
  assert.equal(mirrored, '# 新内容\n')
  const state = JSON.parse(await fs.readFile(path.join(memoryRoot, uid, 'grok-sync-state.json'), 'utf8'))
  assert.equal(
    state.files['MEMORY.md'].hash,
    crypto.createHash('sha256').update('# 新内容\n').digest('hex').slice(0, 16),
  )
  assert.equal(state.files['MEMORY.md'].editedByUser, true)
})

test('ai-memory 自动元数据头不倒灌进 Grok 原生源', async () => {
  const uid = 'frontmatter-user'
  const source = path.join(usersRoot, uid, '.grok', 'memory', 'MEMORY.md')
  await fs.mkdir(path.dirname(source), { recursive: true })
  await fs.writeFile(source, '# 旧内容\n')
  const mirrorBody = '---\ntier: semantic\nh_seeded: true\n---\n# 新内容\n'
  assert.equal(stripAiMemoryFrontmatter(mirrorBody), '# 新内容\n')
  await applyGrokSourceEdit(uid, 'grok/MEMORY.md', mirrorBody, async () => {})
  assert.equal(await fs.readFile(source, 'utf8'), '# 新内容\n')
})

test('Grok 记忆删除会删原生源，MCP 失败会恢复', async () => {
  const uid = 'delete-user'
  const source = path.join(usersRoot, uid, '.grok', 'memory', 'MEMORY.md')
  await fs.mkdir(path.dirname(source), { recursive: true })
  await fs.writeFile(source, '# 保留内容\n')
  await assert.rejects(
    applyGrokSourceDelete(uid, 'grok/MEMORY.md', async () => {
      throw new Error('mcp failed')
    }),
    /mcp failed/,
  )
  assert.equal(await fs.readFile(source, 'utf8'), '# 保留内容\n')

  await applyGrokSourceDelete(uid, 'grok/MEMORY.md', async () => {})
  await assert.rejects(fs.access(source))
  assert.equal(await fs.readFile(`${source}.bak`, 'utf8'), '# 保留内容\n')
})

test('Kimi/OMP 没有 Grok 源树时只执行 ai-memory 写入', async () => {
  const uid = 'kimi-user'
  let called = 0
  await applyGrokSourceEdit(uid, 'grok/MEMORY.md', '# Kimi 内容\n', async () => {
    called += 1
  })
  assert.equal(called, 1)
  await assert.rejects(fs.access(path.join(usersRoot, uid, '.grok', 'memory', 'MEMORY.md')))
})

test('新建记忆操作复用租户执行面写入链，并同步 Grok 原生源', async () => {
  const uid = 'create-memory-user'
  const sourceRoot = path.join(usersRoot, uid, '.grok', 'memory')
  await fs.mkdir(sourceRoot, { recursive: true })
  const calls = []
  const mem = { port: 49399, token: 'test-token' }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_url, options) => {
    const payload = JSON.parse(options.body)
    calls.push({ name: payload.params.name, args: payload.params.arguments })
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ text: JSON.stringify({ ok: true }) }] } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  const pathName = 'grok/manual/2026-08-04/abcd1234.md'
  try {
    const results = await applyMemoryOps(uid, [{
      id: 'new-1',
      kind: 'create',
      path: pathName,
      workspace: 'default',
      project: 'main',
      content: '# 验收记忆\n\n这是新建内容。\n',
      lifecycle: 'long',
      cognitiveType: 'semantic',
      memoryKind: 'fact',
      pinned: false,
    }], mem)
    assert.deepEqual(results, [{ id: 'new-1', ok: true }])
    assert.equal(await fs.readFile(path.join(sourceRoot, 'manual', '2026-08-04', 'abcd1234.md'), 'utf8'), '# 验收记忆\n\n这是新建内容。\n')
    assert.ok(calls.some((call) => call.name === 'memory_write_page' && call.args.path === pathName))
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ── H-0065 自动分类 ──────────────────────────────────────────────

function mcpStub(calls = []) {
  // applyMemoryOps 的 mem 走 HTTP MCP；测试里拦全局 fetch 即可
  const original = globalThis.fetch
  globalThis.fetch = async (_url, options) => {
    const payload = JSON.parse(options.body)
    calls.push({ name: payload.params.name, args: payload.params.arguments })
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ text: JSON.stringify({ ok: true }) }] } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  return () => { globalThis.fetch = original }
}

test('H-0065：create 无显式分类 → 分类器建议落 store，source=auto', async () => {
  const uid = 'auto-classify-user'
  await fs.mkdir(path.join(usersRoot, uid, '.grok', 'memory'), { recursive: true })
  const restore = mcpStub()
  const classify = async () => ({ ok: true, lifecycle: 'mid', cognitiveType: 'episodic', kind: 'decision', confidence: 0.85, reason: '拍板' })
  try {
    const results = await applyMemoryOps(uid, [{
      id: 'a1', kind: 'create', path: 'grok/manual/2026-08-09/auto1.md',
      workspace: 'default', project: 'main', content: '# 决定\n\n就这样定了。\n',
      pinned: false, expiresAt: null,
    }], { port: 1, token: 't' }, { classify })
    assert.deepEqual(results, [{ id: 'a1', ok: true }])
  } finally {
    restore()
  }
  const { createMemoryLifecycleStore } = await import('../lib/memory-lifecycle.mjs')
  const store = createMemoryLifecycleStore({ root: memoryRoot })
  const entry = await store.get(uid, { workspace: 'default', project: 'main', path: 'grok/manual/2026-08-09/auto1.md' })
  assert.equal(entry.lifecycle, 'mid')
  assert.equal(entry.kind, 'decision')
  assert.equal(entry.source, 'auto')
  assert.equal(entry.confidence, 0.85)
})

test('H-0065：显式分类字段 → source=manual；后续无字段编辑不得覆盖 manual', async () => {
  const uid = 'manual-classify-user'
  await fs.mkdir(path.join(usersRoot, uid, '.grok', 'memory'), { recursive: true })
  const { createMemoryLifecycleStore } = await import('../lib/memory-lifecycle.mjs')
  const store = createMemoryLifecycleStore({ root: memoryRoot })
  const pageRef = { workspace: 'default', project: 'main', path: 'grok/manual/2026-08-09/m1.md' }
  const restore = mcpStub()
  let classifierCalls = 0
  const classify = async () => { classifierCalls += 1; return { ok: true, lifecycle: 'short', cognitiveType: 'episodic', kind: 'fact', confidence: 0.99, reason: 'x' } }
  try {
    await applyMemoryOps(uid, [{
      id: 'm1', kind: 'create', path: pageRef.path, workspace: 'default', project: 'main',
      content: '# 规则\n\n以后都用中文。\n', lifecycle: 'long', cognitiveType: 'semantic', memoryKind: 'rule',
      pinned: false, expiresAt: null,
    }], { port: 1, token: 't' }, { classify })
    assert.equal(classifierCalls, 0, '显式分类时绝不调分类器')
    let entry = await store.get(uid, pageRef)
    assert.equal(entry.source, 'manual')
    assert.equal(entry.lifecycle, 'long')

    // 编辑正文、不带分类字段：manual 沿用，分类器仍不得被调
    await applyMemoryOps(uid, [{
      id: 'm2', kind: 'edit', path: pageRef.path, workspace: 'default', project: 'main',
      content: '# 规则\n\n以后都用中文（含代码注释）。\n', pinned: false, expiresAt: null,
    }], { port: 1, token: 't' }, { classify })
    assert.equal(classifierCalls, 0, 'manual 页编辑不得触发自动分类覆盖')
    entry = await store.get(uid, pageRef)
    assert.equal(entry.source, 'manual')
    assert.equal(entry.lifecycle, 'long', '人工值必须原样保留')
  } finally {
    restore()
  }
})

test('H-0065：分类器不可用（null）→ 落保守默认 long，source=default 不伪装 auto', async () => {
  const uid = 'fallback-classify-user'
  await fs.mkdir(path.join(usersRoot, uid, '.grok', 'memory'), { recursive: true })
  const restore = mcpStub()
  try {
    await applyMemoryOps(uid, [{
      id: 'f1', kind: 'create', path: 'grok/manual/2026-08-09/f1.md',
      workspace: 'default', project: 'main', content: '# 内容\n\n随便写点。\n',
      pinned: false, expiresAt: null,
    }], { port: 1, token: 't' }, { classify: async () => null })
  } finally {
    restore()
  }
  const { createMemoryLifecycleStore } = await import('../lib/memory-lifecycle.mjs')
  const store = createMemoryLifecycleStore({ root: memoryRoot })
  const entry = await store.get(uid, { workspace: 'default', project: 'main', path: 'grok/manual/2026-08-09/f1.md' })
  assert.equal(entry.lifecycle, 'long', '兜底必须保守（宁长勿短）')
  assert.equal(entry.source, 'default')
  assert.equal(entry.confidence, undefined)
})

test('H-0065：补标只动 default 页、尊重限量与 3 次尝试上限', async () => {
  const uid = 'backfill-user'
  const { createMemoryLifecycleStore, memoryPageKey } = await import('../lib/memory-lifecycle.mjs')
  const { classifyUnlabeledPages } = await import('../lib/memory-mirror.mjs')
  const store = createMemoryLifecycleStore({ root: memoryRoot })
  const mkPage = (p, classifySource) => ({ workspace: 'default', project: 'main', path: p, classifySource, tier: 'semantic', content: `# ${p}\n\n内容。\n` })
  // 页1 无条目（待补）；页2 manual（跳过）；页3 已试满 3 次（跳过）；页4 待补但超限量
  await store.set(uid, { workspace: 'default', project: 'main', path: 'p2.md' }, { lifecycle: 'long' }, 'semantic', { source: 'manual' })
  await store.set(uid, { workspace: 'default', project: 'main', path: 'p3.md' }, {}, 'semantic', { source: 'default', classifyAttempts: 3 })
  const mirror = { pages: [mkPage('p1.md', 'default'), mkPage('p2.md', 'manual'), mkPage('p3.md', 'default'), mkPage('p4.md', 'default')] }
  const seen = []
  const classify = async (text) => { seen.push(text); return { ok: true, lifecycle: 'long', cognitiveType: 'semantic', kind: 'fact', confidence: 0.9, reason: 'x' } }
  const r = await classifyUnlabeledPages(uid, mirror, { limit: 1, classify })
  assert.equal(r.classified, 1)
  assert.equal(seen.length, 1, '限量=1 只允许一次分类调用')
  assert.match(seen[0], /p1\.md/, '必须先补第一个待补页')
  const e1 = await store.get(uid, { workspace: 'default', project: 'main', path: 'p1.md' })
  assert.equal(e1.source, 'auto')
  const e2 = await store.get(uid, { workspace: 'default', project: 'main', path: 'p2.md' })
  assert.equal(e2.source, 'manual', 'manual 页绝不被补标触碰')
  const e3 = await store.get(uid, { workspace: 'default', project: 'main', path: 'p3.md' })
  assert.equal(e3.source, 'default', '试满 3 次的页保持终态')
  void memoryPageKey
})

test('H-0065：补标失败记 attempts，三轮后停手不再烧 LLM', async () => {
  const uid = 'backfill-attempts-user'
  const { createMemoryLifecycleStore } = await import('../lib/memory-lifecycle.mjs')
  const { classifyUnlabeledPages } = await import('../lib/memory-mirror.mjs')
  const store = createMemoryLifecycleStore({ root: memoryRoot })
  const mirror = { pages: [{ workspace: 'default', project: 'main', path: 'bad.md', classifySource: 'default', tier: 'semantic', content: '# bad\n' }] }
  let calls = 0
  const classify = async () => { calls += 1; return null }
  for (let round = 0; round < 5; round += 1) {
    await classifyUnlabeledPages(uid, mirror, { limit: 3, classify })
  }
  assert.equal(calls, 3, '3 次尝试后必须停，实际调用 ' + calls)
  const entry = await store.get(uid, { workspace: 'default', project: 'main', path: 'bad.md' })
  assert.equal(entry.classifyAttempts, 3)
  assert.equal(entry.source, 'default')
})

// —— 2026-08-11 话术活人感：SOUL「说话风格」节级增量迁移（契约 2026-08-11.4）——
// 验收基准是川哥原话：「不能直接覆盖已自定义 soul 的用户，应该是增量更新，
// 保留自定义的部分」。

const OLD_SPEECH_SECTION = `## 说话风格
- 结论先行：第一句就给答案或结果，细节放后面。
- 简洁直接，不寒暄、不铺垫、不复述我的问题。
- 长内容用短列表或表格，不要大段散文。
- 不确定就说不确定，不要编。`

test('已自定义 SOUL：说话风格节仍是旧模板 → 只换这一节，自定义全保留', async () => {
  const uid = 'soul-speech-incremental'
  await fs.mkdir(path.join(usersRoot, uid), { recursive: true })
  const customized = `# 我的助手人格（SOUL.md）

## 怎么称呼我
- 称呼我：南鸽
- 我使用的语言：中文。

${OLD_SPEECH_SECTION}

## 我的项目黑话
- 「上会」= 周三评审会，别解释成开董事会。

## 做事偏好
- 改完东西自己先验证一遍（跑一下、读回来看看），失败就自己再试。
`
  await fs.writeFile(path.join(usersRoot, uid, 'SOUL.md'), customized)
  const { migrated } = await ensureProfileScaffold(uid)
  assert.ok(migrated.includes('soul-speech'), '节级迁移必须上报，实际 ' + migrated.join(','))
  const after = await fs.readFile(path.join(usersRoot, uid, 'SOUL.md'), 'utf8')
  assert.ok(after.includes('像靠谱同事在飞书里回消息'), '新语气节要进来')
  assert.ok(after.includes('禁客服腔与模板句'), '反模板禁令要进来')
  assert.ok(!after.includes('不复述我的问题'), '旧模板句要被替换掉')
  assert.ok(after.includes('称呼我：南鸽'), '用户改过的称呼必须保留')
  assert.ok(after.includes('「上会」= 周三评审会'), '用户自定义节必须保留')
  assert.ok(after.includes('改完东西自己先验证一遍'), '未动的其它节必须保留')
  // 幂等：再跑一遍不许再动
  const second = await ensureProfileScaffold(uid)
  assert.ok(!second.migrated.includes('soul-speech'), '重复跑必须 no-op')
  const again = await fs.readFile(path.join(usersRoot, uid, 'SOUL.md'), 'utf8')
  assert.equal(again, after, '幂等：内容逐字节不变')
})

test('用户改过说话风格节 → 人的决定优先，整节一个字不碰', async () => {
  const uid = 'soul-speech-user-owned'
  await fs.mkdir(path.join(usersRoot, uid), { recursive: true })
  const owned = `# 我的助手人格（SOUL.md）

## 怎么称呼我
- 称呼我：老板

## 说话风格
- 一律正式书面语，称「您」，汇报用固定三段式。

## 做事偏好
- 多步任务连续做完再报，不要每步都停下来问我。
`
  await fs.writeFile(path.join(usersRoot, uid, 'SOUL.md'), owned)
  const { migrated } = await ensureProfileScaffold(uid)
  assert.ok(!migrated.includes('soul-speech'), '用户自写的语气节禁止迁移')
  const after = await fs.readFile(path.join(usersRoot, uid, 'SOUL.md'), 'utf8')
  assert.ok(after.includes('一律正式书面语，称「您」，汇报用固定三段式。'), '用户语气主张必须原样保留')
  assert.ok(!after.includes('像靠谱同事'), '不得往用户自写节里塞平台措辞')
})
