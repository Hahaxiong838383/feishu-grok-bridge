/**
 * E3 · skills-sync 附件对账单测：装载 / 本地删除自愈 / 远端删除跟随 /
 * 手放文件不删 / 老控制面（无 refsSha）零行为。
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createSkillsSync } from '../lib/skills-sync.mjs'

const sha = (s) => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex')
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64')

const SKILL_CONTENT = '---\nname: demo\n---\n# demo skill\n'
const REF_A = '# ref A（示例 user@example.com 合法）\n'
const REF_B = '{"version":2}\n'

function makeEnv({ refs = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-refs-'))
  const sharedRoot = path.join(root, 'shared')
  const orgsRoot = path.join(root, 'orgs')
  const usersRoot = path.join(root, 'users')
  fs.mkdirSync(sharedRoot, { recursive: true })
  fs.mkdirSync(orgsRoot, { recursive: true })
  fs.mkdirSync(usersRoot, { recursive: true })
  const state = {
    refs: refs, // {path: content} 或 null=无附件；undefined=老控制面
    calls: { list: 0, ref: 0 },
  }
  const client = {
    enabled: true,
    async fetchSkills() {
      const meta = { key: 'demo', name: 'demo', layer: 'platform', sha256: sha(SKILL_CONTENT), size: 1 }
      if (state.refs !== undefined) {
        meta.refsSha = state.refs
          ? computeSha(Object.entries(state.refs).map(([p, c]) => ({ path: p, sha256: sha(c) })))
          : null
      }
      return { ok: true, skills: [meta] }
    },
    async fetchSkillContent() {
      return { ok: true, skill: { name: 'demo', layer: 'platform', sha256: sha(SKILL_CONTENT), content: SKILL_CONTENT } }
    },
    async fetchSkillRefs() {
      state.calls.list += 1
      return {
        ok: true,
        refs: Object.entries(state.refs || {}).map(([p, c]) => ({ path: p, sha256: sha(c), size: c.length })),
      }
    },
    async fetchSkillRef(_key, p) {
      state.calls.ref += 1
      return { ok: true, ref: { path: p, contentBase64: b64(state.refs[p]) } }
    },
    async reportSkillInstalled() {
      return { ok: true }
    },
  }
  const sync = createSkillsSync({
    client,
    sharedRoot,
    orgsRoot,
    usersRoot,
    manifestFile: path.join(root, 'manifest.json'),
  })
  const dir = path.join(sharedRoot, 'skills', 'demo')
  return { sync, state, dir, manifestFile: path.join(root, 'manifest.json') }
}

function computeSha(list) {
  if (!list.length) return null
  const lines = [...list].sort((a, b) => (a.path < b.path ? -1 : 1)).map((r) => `${r.path}\n${r.sha256}\n`)
  return crypto.createHash('sha256').update(Buffer.from(lines.join(''), 'utf8')).digest('hex')
}

test('附件随 SKILL.md 一起装载并记入 manifest', async () => {
  const { sync, dir, manifestFile } = makeEnv({ refs: { 'references/a.md': REF_A, 'templates/t.json': REF_B } })
  await sync.runOnce()
  assert.equal(fs.readFileSync(path.join(dir, 'references/a.md'), 'utf8'), REF_A)
  assert.equal(fs.readFileSync(path.join(dir, 'templates/t.json'), 'utf8'), REF_B)
  const m = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
  assert.deepEqual(Object.keys(m.installed.demo.refs).sort(), ['references/a.md', 'templates/t.json'])
  assert.ok(m.installed.demo.refsSha)
})

test('本地误删附件 → 下一轮自愈补回', async () => {
  const { sync, dir } = makeEnv({ refs: { 'references/a.md': REF_A } })
  await sync.runOnce()
  fs.rmSync(path.join(dir, 'references/a.md'))
  await sync.runOnce()
  assert.equal(fs.readFileSync(path.join(dir, 'references/a.md'), 'utf8'), REF_A)
})

test('本地被改写 → 以远端为准盖回', async () => {
  const { sync, dir } = makeEnv({ refs: { 'references/a.md': REF_A } })
  await sync.runOnce()
  fs.writeFileSync(path.join(dir, 'references/a.md'), 'tampered')
  await sync.runOnce()
  assert.equal(fs.readFileSync(path.join(dir, 'references/a.md'), 'utf8'), REF_A)
})

test('远端删除 → 跟踪文件删除；手放文件永不动', async () => {
  const env = makeEnv({ refs: { 'references/a.md': REF_A } })
  await env.sync.runOnce()
  // 管理员手放一个未跟踪文件
  fs.writeFileSync(path.join(env.dir, 'hand-placed.md'), 'admin file')
  env.state.refs = {} // 远端清空
  await env.sync.runOnce()
  assert.equal(fs.existsSync(path.join(env.dir, 'references/a.md')), false)
  assert.equal(fs.readFileSync(path.join(env.dir, 'hand-placed.md'), 'utf8'), 'admin file')
})

test('老控制面（无 refsSha 字段）→ 附件零行为', async () => {
  const env = makeEnv({ refs: undefined })
  await env.sync.runOnce()
  assert.equal(fs.existsSync(path.join(env.dir, 'SKILL.md')), true)
  assert.equal(env.state.calls.list, 0)
  const m = JSON.parse(fs.readFileSync(env.manifestFile, 'utf8'))
  assert.equal(m.installed.demo.refs, undefined)
})

test('稳态不重复拉取（快路径）', async () => {
  const env = makeEnv({ refs: { 'references/a.md': REF_A } })
  await env.sync.runOnce()
  const listCalls = env.state.calls.list
  await env.sync.runOnce()
  await env.sync.runOnce()
  assert.equal(env.state.calls.list, listCalls) // 指纹未变且本地完好 → 不再拉清单
})

test('危险/隐私内容附件被拒且不落盘', async () => {
  const env = makeEnv({ refs: { 'references/bad.md': '主责 ou_6bde3a204c8499a3b6c26677c7c9a070\n' } })
  await env.sync.runOnce()
  assert.equal(fs.existsSync(path.join(env.dir, 'references/bad.md')), false)
  // 失败不记指纹 → 下一轮仍会重试
  const m = JSON.parse(fs.readFileSync(env.manifestFile, 'utf8'))
  assert.equal(m.installed.demo.refsSha, null)
})
