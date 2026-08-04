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
