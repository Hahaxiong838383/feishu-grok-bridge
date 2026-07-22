#!/usr/bin/env node
/**
 * 方案 L 身份解析 / session key / cwd 单元测试
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  createRoleStickyStore,
  cwdForRole,
  parseRoleDirectives,
  resolveRole,
  roleBadge,
  roleStickyKey,
  stickyMs,
} from '../lib/role-identity.mjs'
import { buildSessionKey } from '../lib/session-key.mjs'
import { buildAgentRules } from '../lib/grok-session.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
let passed = 0
function ok(name) {
  passed += 1
  console.log('  ✓', name)
}

async function withTemp(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fgb-role-'))
  try {
    await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

function testParse() {
  console.log('parseRoleDirectives')
  let r = parseRoleDirectives('本周 P2 任务列一下')
  assert.equal(r.explicitRole, null)
  assert.equal(r.body, '本周 P2 任务列一下')
  ok('plain text no role')

  r = parseRoleDirectives('产品：更新打包工艺')
  assert.equal(r.explicitRole, 'pm')
  assert.equal(r.body, '更新打包工艺')
  ok('产品： prefix')

  r = parseRoleDirectives('【AI】分析 bridge 延迟')
  assert.equal(r.explicitRole, 'ai')
  assert.equal(r.body, '分析 bridge 延迟')
  ok('【AI】 prefix')

  r = parseRoleDirectives('管理：周报口径')
  assert.equal(r.explicitRole, 'leader')
  assert.equal(r.clearSticky, true)
  assert.equal(r.body, '周报口径')
  ok('管理： clears sticky')

  r = parseRoleDirectives('换管理')
  assert.equal(r.explicitRole, 'leader')
  assert.equal(r.switchOnly, true)
  assert.equal(r.clearSticky, true)
  ok('换管理 switchOnly')

  r = parseRoleDirectives('换产品')
  assert.equal(r.explicitRole, 'pm')
  assert.equal(r.switchOnly, true)
  ok('换产品 switchOnly')

  r = parseRoleDirectives('换产品身份')
  assert.equal(r.explicitRole, 'pm')
  assert.equal(r.switchOnly, true)
  assert.equal(r.body, '')
  ok('换产品身份 switchOnly')

  r = parseRoleDirectives(
    '换产品身份：\n多维表格视图 https://example.com 改定义',
  )
  assert.equal(r.explicitRole, 'pm')
  assert.equal(r.switchOnly, false)
  assert.match(r.body, /^多维表格视图/)
  ok('换产品身份：+任务')

  r = parseRoleDirectives('切到产品身份')
  assert.equal(r.explicitRole, 'pm')
  assert.equal(r.switchOnly, true)
  ok('切到产品身份')

  r = parseRoleDirectives('产品身份：更新打包工艺')
  assert.equal(r.explicitRole, 'pm')
  assert.equal(r.body, '更新打包工艺')
  ok('产品身份： prefix')

  r = parseRoleDirectives('换 AI')
  assert.equal(r.explicitRole, 'ai')
  assert.equal(r.switchOnly, true)
  ok('换 AI switchOnly')

  r = parseRoleDirectives('换AI身份')
  assert.equal(r.explicitRole, 'ai')
  assert.equal(r.switchOnly, true)
  assert.equal(r.body, '')
  ok('换AI身份 switchOnly')

  r = parseRoleDirectives('换 AI 身份')
  assert.equal(r.explicitRole, 'ai')
  assert.equal(r.switchOnly, true)
  assert.equal(r.body, '')
  ok('换 AI 身份 not body=身份')

  r = parseRoleDirectives('换技术身份')
  assert.equal(r.explicitRole, 'ai')
  assert.equal(r.switchOnly, true)
  ok('换技术身份 → ai')

  r = parseRoleDirectives('换工程身份：改 bridge')
  assert.equal(r.explicitRole, 'ai')
  assert.equal(r.switchOnly, false)
  assert.equal(r.body, '改 bridge')
  ok('换工程身份：+任务')

  r = parseRoleDirectives('研发身份：跑测试')
  assert.equal(r.explicitRole, 'ai')
  assert.equal(r.body, '跑测试')
  ok('研发身份： prefix')

  r = parseRoleDirectives('AI身份')
  assert.equal(r.explicitRole, 'ai')
  assert.equal(r.switchOnly, true)
  ok('AI身份 bare switch')

  r = parseRoleDirectives('产品身份')
  assert.equal(r.explicitRole, 'pm')
  assert.equal(r.switchOnly, true)
  ok('产品身份 bare switch')

  r = parseRoleDirectives('用AI通道')
  assert.equal(r.explicitRole, 'ai')
  assert.equal(r.switchOnly, true)
  ok('用AI通道 not truncated')

  r = parseRoleDirectives('换管理身份')
  assert.equal(r.explicitRole, 'leader')
  assert.equal(r.clearSticky, true)
  assert.equal(r.switchOnly, true)
  ok('换管理身份')

  r = parseRoleDirectives('停')
  assert.equal(r.isStop, true)
  ok('停')

  r = parseRoleDirectives('新话题')
  assert.equal(r.isNewTopic, true)
  ok('新话题')

  r = parseRoleDirectives('帮助')
  assert.equal(r.isHelp, true)
  ok('帮助')
}

function testResolve() {
  console.log('resolveRole')
  const now = Date.now()

  let r = resolveRole({ text: '随便问问', stickyEntry: null, now })
  assert.equal(r.role, 'leader')
  assert.equal(r.fromSticky, false)
  ok('default leader')

  r = resolveRole({
    text: '继续改文档',
    stickyEntry: { role: 'pm', expiresAt: now + 10 * 60_000 },
    now,
  })
  assert.equal(r.role, 'pm')
  assert.equal(r.fromSticky, true)
  ok('sticky pm')

  r = resolveRole({
    text: '继续',
    stickyEntry: { role: 'pm', expiresAt: now - 1000 },
    now,
  })
  assert.equal(r.role, 'leader')
  assert.equal(r.fromSticky, false)
  ok('expired sticky → leader')

  r = resolveRole({
    text: '换管理',
    stickyEntry: { role: 'ai', expiresAt: now + 999999 },
    now,
  })
  assert.equal(r.role, 'leader')
  assert.equal(r.clearSticky, true)
  ok('换管理 overrides sticky')

  r = resolveRole({
    text: '停',
    stickyEntry: { role: 'ai', expiresAt: now + 999999 },
    now,
  })
  assert.equal(r.role, 'ai')
  assert.equal(r.isStop, true)
  ok('stop uses sticky role')

  r = resolveRole({ text: 'AI：跑测试', stickyEntry: null, now })
  assert.equal(r.role, 'ai')
  assert.equal(r.body, '跑测试')
  ok('AI： explicit')

  r = resolveRole({
    text: '换产品身份：\n继续改 Feature List',
    stickyEntry: null,
    now,
  })
  assert.equal(r.role, 'pm')
  assert.equal(r.fromSticky, false)
  assert.match(r.body, /^继续改/)
  ok('换产品身份 resolves pm + body')
}

function testBadge() {
  console.log('roleBadge')
  assert.equal(roleBadge('leader'), '【管理】')
  assert.match(
    roleBadge('pm', { fromSticky: true, stickyRemainingMs: 28 * 60_000 }),
    /【产品 · 粘滞 \d+min】/,
  )
  assert.equal(roleBadge('ai'), '【AI】')
  ok('badges')
}

function testSessionKey() {
  console.log('session-key role')
  const base = {
    chatType: 'p2p',
    openId: 'ou_alice',
    cwd: '/home/chuan/feishu-grok-bridge/workspace',
  }
  const kLeader = buildSessionKey({ ...base, role: 'leader' })
  const kPlain = buildSessionKey({ ...base })
  const kPm = buildSessionKey({ ...base, role: 'pm' })
  const kAi = buildSessionKey({
    ...base,
    role: 'ai',
    cwd: '/home/chuan/feishu-grok-bridge',
  })
  assert.equal(kLeader, kPlain)
  assert.match(kPm, /:pm:/)
  assert.match(kAi, /:ai:/)
  assert.notEqual(kLeader, kPm)
  ok('role segment isolation')
}

function testCwd() {
  console.log('cwdForRole')
  const root = '/home/chuan/feishu-grok-bridge'
  const def = path.join(root, 'workspace')
  assert.equal(
    cwdForRole('leader', { root, defaultCwd: def }),
    path.join(root, 'workspace', 'leader'),
  )
  assert.equal(cwdForRole('pm', { root, defaultCwd: def }), def)
  assert.equal(cwdForRole('ai', { root, defaultCwd: def }), root)
  ok('cwd mapping')
}

async function testRules() {
  console.log('buildAgentRules')
  const r = await buildAgentRules({ cwd: '/tmp/x', role: 'leader' })
  assert.match(r, /当前身份：管理/)
  const p = await buildAgentRules({ cwd: '/tmp/x', role: 'pm' })
  assert.match(p, /当前身份：产品/)
  ok('rules extras')
}

async function testStickyStore() {
  console.log('roleStickyStore')
  await withTemp(async (dir) => {
    const store = createRoleStickyStore(path.join(dir, 'sticky.json'))
    const key = roleStickyKey({
      chatType: 'p2p',
      openId: 'ou_x',
      chatId: 'oc_x',
    })
    await store.set(key, 'pm')
    const e = await store.get(key)
    assert.equal(e.role, 'pm')
    assert.ok(e.expiresAt > Date.now())
    await store.clear(key)
    assert.equal(await store.get(key), null)
    await store.set(key, 'leader')
    assert.equal(await store.get(key), null)
    ok('sticky set/get/clear; leader not stored')
  })
}

async function main() {
  testParse()
  testResolve()
  testBadge()
  testSessionKey()
  testCwd()
  await testRules()
  await testStickyStore()
  console.log(`\nrole-L: ${passed} passed`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
