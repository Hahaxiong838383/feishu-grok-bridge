/**
 * L2 fork 的附件必须跟随同名共享版（2026-07-30）。
 *
 * 真实缺口：控制面只给 platform/org 存附件（fork 语义是"正文可改"，附件属共享
 * 资源）。执行面此前拿 fork 自己的 key 取附件 → refsSha 永远 null → fork 目录里的
 * references/ 永远停在人工铺过的那一版。实测某用户 144 个附件里，当晚重写过的那个
 * 模板就落后了一版，Bot 顺着链接读到的是旧模板（不报错、只是照旧版做）。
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
const SKILL = '---\nname: demo\n---\n# demo\n'
const FORK = '---\nname: demo\n---\n<!--\n复制自 H 平台共享 skill「demo」（系统全局层）\n-->\n# demo\n'

function refsShaOf(list) {
  if (!list.length) return null
  const lines = [...list].sort((a, b) => (a.path < b.path ? -1 : 1)).map((r) => `${r.path}\n${r.sha256}\n`)
  return sha(lines.join(''))
}

function makeEnv(sharedRefs, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-refs-'))
  const usersRoot = path.join(root, 'users')
  for (const d of ['shared', 'orgs', 'users']) fs.mkdirSync(path.join(root, d), { recursive: true })
  const state = { refs: sharedRefs, fetchedKeys: [] }
  const refList = () => Object.entries(state.refs).map(([p, c]) => ({ path: p, sha256: sha(c), size: c.length }))
  const client = {
    enabled: true,
    async fetchSkills() {
      const rs = refsShaOf(refList())
      return {
        ok: true,
        skills: [
          { key: 'demo', name: 'demo', layer: 'platform', sha256: sha(SKILL), size: 1, refsSha: rs },
          { key: 'user:u-1/demo', name: 'demo', layer: 'user:u-1', sha256: sha(FORK), size: 1, refsSha: null },
        ],
      }
    },
    async fetchSkillContent(key) {
      const content = key === 'demo' ? SKILL : FORK
      return { ok: true, skill: { name: 'demo', layer: key === 'demo' ? 'platform' : 'user:u-1', sha256: sha(content), content } }
    },
    async fetchSkillRefs(key) {
      state.fetchedKeys.push(key)
      return { ok: true, refs: refList() }
    },
    async fetchSkillRef(key, p) {
      state.fetchedKeys.push(`${key}:${p}`)
      return { ok: true, ref: { path: p, contentBase64: b64(state.refs[p]) } }
    },
    async reportSkillInstalled() {
      return { ok: true }
    },
  }
  const sync = createSkillsSync({
    client,
    sharedRoot: path.join(root, 'shared'),
    orgsRoot: path.join(root, 'orgs'),
    usersRoot,
    manifestFile: path.join(root, 'manifest.json'),
    allowedUserUids: options.allowedUserUids,
  })
  return {
    sync,
    state,
    forkDir: path.join(usersRoot, 'u-1', '.grok', 'skills', 'demo'),
    manifestFile: path.join(root, 'manifest.json'),
  }
}

test('fork 目录拿到共享版的附件（refsSha 为 null 也要跟随源）', async () => {
  const env = makeEnv({ 'references/tpl.md': '模板 v1\n' })
  await env.sync.runOnce()
  assert.equal(fs.readFileSync(path.join(env.forkDir, 'references/tpl.md'), 'utf8'), '模板 v1\n')
  // 取附件时用的必须是共享版的 key，不是 fork 自己的 key
  assert.ok(env.state.fetchedKeys.includes('demo'), `应按共享 key 取附件，实际：${env.state.fetchedKeys.join(',')}`)
  assert.equal(env.state.fetchedKeys.some((k) => k.startsWith('user:')), false, '不该用 fork 的 key 取附件')
})

test('共享版附件更新后 fork 目录跟着更新（本次事故的回归锁）', async () => {
  const env = makeEnv({ 'references/tpl.md': '模板 v1\n' })
  await env.sync.runOnce()
  env.state.refs = { 'references/tpl.md': '模板 v2 含新章节\n' }
  await env.sync.runOnce()
  assert.match(fs.readFileSync(path.join(env.forkDir, 'references/tpl.md'), 'utf8'), /v2 含新章节/)
})

test('fork 目录里手放的文件不被删', async () => {
  const env = makeEnv({ 'references/tpl.md': '模板 v1\n' })
  await env.sync.runOnce()
  fs.writeFileSync(path.join(env.forkDir, 'references/mine.md'), '用户自己放的')
  env.state.refs = { 'references/tpl.md': '模板 v3\n' }
  await env.sync.runOnce()
  assert.equal(fs.readFileSync(path.join(env.forkDir, 'references/mine.md'), 'utf8'), '用户自己放的')
})

test('站点范围外的用户 skill 不安装，也不删除既有 manifest 记录', async () => {
  const env = makeEnv({ 'references/tpl.md': '模板 v1\n' }, { allowedUserUids: new Set() })
  const preservedDir = env.forkDir
  fs.mkdirSync(preservedDir, { recursive: true })
  fs.writeFileSync(path.join(preservedDir, 'SKILL.md'), FORK)
  fs.writeFileSync(env.manifestFile, JSON.stringify({
    installed: {
      'user:u-1/demo': { layer: 'user:u-1', dir: preservedDir, sha256: sha(FORK) },
    },
  }))

  await env.sync.runOnce()

  assert.equal(fs.existsSync(path.join(preservedDir, 'SKILL.md')), true)
  const manifest = JSON.parse(fs.readFileSync(env.manifestFile, 'utf8'))
  assert.ok(manifest.installed['user:u-1/demo'])
})
