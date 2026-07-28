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
  assert.equal(profiles.find((p) => p.key === 'soul').content, '# 新人格\n')
  assert.equal(profiles.find((p) => p.key === 'rules').content, '# 新规则\n')

  await writeProfile(uid, 'rules', null, { reset: true })
  profiles = await readProfiles(uid)
  assert.equal(profiles.find((p) => p.key === 'rules').content, DEFAULT_BEHAVIORAL_RULES)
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
  assert.equal(after.find((p) => p.key === 'rules').content, custom)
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
