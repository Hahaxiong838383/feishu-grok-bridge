#!/usr/bin/env node
/**
 * Unit tests for P0/P1 modules (no Feishu network).
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { acquireAppLock, releaseAppLock } from '../lib/app-lock.mjs'
import {
  appendHistory,
  formatHistoryForPrompt,
  loadHistory,
} from '../lib/chat-history.mjs'
import { MessageDedupe } from '../lib/dedupe.mjs'
import { buildSessionKey, legacyMapKey } from '../lib/session-key.mjs'
import { SessionMapStore } from '../lib/session-map.mjs'
import { createSessionQueue } from '../lib/session-queue.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
let passed = 0
function ok(name) {
  passed += 1
  console.log('  ✓', name)
}

async function withTemp(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fgb-test-'))
  try {
    await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

async function testSessionKey() {
  console.log('session-key')
  const dm1 = buildSessionKey({
    chatType: 'p2p',
    chatId: 'oc_chat',
    openId: 'ou_alice',
    cwd: '/home/chuan/feishu-grok-bridge/workspace',
  })
  assert.match(dm1, /^feishu:dm:ou_alice:/)
  const dm2 = buildSessionKey({
    chatType: 'p2p',
    openId: 'ou_bob',
    cwd: '/home/chuan/feishu-grok-bridge/workspace',
  })
  assert.notEqual(dm1, dm2)

  const gAlice = buildSessionKey({
    chatType: 'group',
    chatId: 'oc_group1',
    openId: 'ou_alice',
    cwd: '/tmp/w',
    groupSessionsPerUser: true,
  })
  const gBob = buildSessionKey({
    chatType: 'group',
    chatId: 'oc_group1',
    openId: 'ou_bob',
    cwd: '/tmp/w',
    groupSessionsPerUser: true,
  })
  assert.notEqual(gAlice, gBob)
  assert.match(gAlice, /^feishu:group:oc_group1:ou_alice:/)

  const gShared = buildSessionKey({
    chatType: 'group',
    chatId: 'oc_group1',
    openId: 'ou_alice',
    cwd: '/tmp/w',
    groupSessionsPerUser: false,
    groupSessionScope: 'group',
  })
  assert.match(gShared, /^feishu:group:oc_group1:[a-f0-9]{10}$/)
  ok('dm/group isolation keys')
}

async function testDedupe() {
  console.log('dedupe')
  await withTemp(async (dir) => {
    const file = path.join(dir, 'dedupe.json')
    const d = new MessageDedupe(file)
    assert.equal(await d.claim('m1'), 'claimed')
    assert.equal(await d.claim('m1'), 'inflight')
    await d.commit('m1')
    assert.equal(await d.claim('m1'), 'duplicate')
    assert.equal(await d.claim(''), 'invalid')
    await d.forget('m1')
    assert.equal(await d.claim('m1'), 'claimed')
    await d.commit('m1')
    await d.flush()

    const d2 = new MessageDedupe(file)
    assert.equal(await d2.claim('m1'), 'duplicate')
    ok('claim/commit/persist across restart')
  })
}

async function testQueue() {
  console.log('session-queue')
  const q = createSessionQueue({ maxParallel: 2 })
  const order = []
  const start = Date.now()

  const p1 = q.enqueue('a', async () => {
    order.push('a1-start')
    await new Promise((r) => setTimeout(r, 80))
    order.push('a1-end')
  })
  const p2 = q.enqueue('a', async () => {
    order.push('a2')
  })
  const p3 = q.enqueue('b', async () => {
    order.push('b1')
  })

  await Promise.all([p1, p2, p3])
  // a serial: a1-start before a1-end before a2
  assert.ok(order.indexOf('a1-start') < order.indexOf('a1-end'))
  assert.ok(order.indexOf('a1-end') < order.indexOf('a2'))
  // b can finish while a1 runs (parallel keys)
  assert.ok(order.includes('b1'))
  assert.ok(Date.now() - start < 400)
  ok('per-key serial + cross-key parallel')
}

async function testMapMigrate() {
  console.log('session-map migrate')
  await withTemp(async (dir) => {
    const file = path.join(dir, 'map.json')
    const store = new SessionMapStore(file)
    const chatId = 'oc_e54fd014c552ff2de2a8599528b009a7'
    const cwd = '/home/chuan/feishu-grok-bridge/workspace'
    const leg = legacyMapKey(chatId, cwd)
    await store.setEntry(leg, {
      sessionId: '6479ee4a-c7ed-44fb-9225-2cb36261f8e2',
      updatedAt: '2026-07-19T06:14:42.191Z',
    })

    const sessionKey = buildSessionKey({
      chatType: 'p2p',
      chatId,
      openId: 'ou_6bde3a204c8499a3b6c26677c7c9a070',
      cwd,
    })
    const { entry, migrated } = await store.resolveEntry({
      sessionKey,
      chatId,
      cwd,
    })
    assert.equal(migrated, true)
    assert.equal(entry.sessionId, '6479ee4a-c7ed-44fb-9225-2cb36261f8e2')
    const again = await store.resolveEntry({ sessionKey, chatId, cwd })
    assert.equal(again.migrated, false)
    assert.equal(again.entry.sessionId, entry.sessionId)
    ok('legacy chatId:cwd → sessionKey')
  })
}

async function testAppLock() {
  console.log('app-lock')
  await withTemp(async (dir) => {
    const lockPath = path.join(dir, 'app.lock')
    const a = acquireAppLock(lockPath, { appId: 'cli_test' })
    assert.equal(a.ok, true)
    // simulate other pid by writing fake live-looking lock — hard without real pid
    // same process re-entry ok
    const b = acquireAppLock(lockPath, { appId: 'cli_test' })
    assert.equal(b.ok, true)
    a.release()
    releaseAppLock(lockPath, process.pid)
    ok('acquire/release')
  })
}

async function testHistory() {
  console.log('chat-history')
  await withTemp(async (dir) => {
    const key = 'feishu:dm:ou_x:abc'
    await appendHistory(dir, key, { role: 'user', text: 'hello', openId: 'ou_x' })
    await appendHistory(dir, key, { role: 'assistant', text: 'hi there' })
    const rows = await loadHistory(dir, key, 10)
    assert.equal(rows.length, 2)
    const fmt = formatHistoryForPrompt(rows)
    assert.match(fmt, /hello/)
    assert.match(fmt, /hi there/)
    ok('append/load/format')
  })
}

async function main() {
  console.log('P0/P1 unit tests')
  await testSessionKey()
  await testDedupe()
  await testQueue()
  await testMapMigrate()
  await testAppLock()
  await testHistory()
  console.log(`\nAll ${passed} checks passed.`)
}

main().catch((err) => {
  console.error('FAIL', err)
  process.exit(1)
})
