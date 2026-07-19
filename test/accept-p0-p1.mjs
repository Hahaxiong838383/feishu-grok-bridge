#!/usr/bin/env node
/**
 * Acceptance checks for P0/P1 (offline + live lock against running bridge).
 * Exit 0 = pass.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsP from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

import { acquireAppLock, defaultLockPath, releaseAppLock } from '../lib/app-lock.mjs'
import { MessageDedupe } from '../lib/dedupe.mjs'
import { buildSessionKey, legacyMapKey } from '../lib/session-key.mjs'
import { SessionMapStore } from '../lib/session-map.mjs'
import { createSessionQueue } from '../lib/session-queue.mjs'
import {
  appendHistory,
  formatHistoryForPrompt,
  loadHistory,
} from '../lib/chat-history.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')
let n = 0
function ok(msg) {
  n += 1
  console.log(`  ✓ ${msg}`)
}

async function withTemp(fn) {
  const dir = await fsP.mkdtemp(path.join(os.tmpdir(), 'fgb-accept-'))
  try {
    await fn(dir)
  } finally {
    try {
      await fsP.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      /* best-effort cleanup */
    }
  }
}

async function testParallelSessions() {
  console.log('[A1] per-session parallel / same-session serial')
  const q = createSessionQueue({ maxParallel: 3 })
  const events = []
  const t0 = Date.now()
  await Promise.all([
    q.enqueue('s1', async () => {
      events.push('s1a')
      await new Promise((r) => setTimeout(r, 100))
      events.push('s1b')
    }),
    q.enqueue('s1', async () => {
      events.push('s1c')
    }),
    q.enqueue('s2', async () => {
      events.push('s2')
    }),
  ])
  assert.ok(events.indexOf('s1a') < events.indexOf('s1b'))
  assert.ok(events.indexOf('s1b') < events.indexOf('s1c'))
  assert.ok(events.includes('s2'))
  assert.ok(Date.now() - t0 < 350, 'cross-session should overlap')
  ok('same key serial, different keys parallel')
}

async function testDedupeRedelivery() {
  console.log('[A2] message redelivery dedupe')
  await withTemp(async (dir) => {
    const d = new MessageDedupe(path.join(dir, 'd.json'))
    assert.equal(await d.claim('msg-1'), 'claimed')
    assert.equal(await d.claim('msg-1'), 'inflight')
    await d.commit('msg-1')
    await d.flush()
    assert.equal(await d.claim('msg-1'), 'duplicate')
    const d2 = new MessageDedupe(path.join(dir, 'd.json'))
    assert.equal(await d2.claim('msg-1'), 'duplicate')
    ok('claim/commit survives restart; redelivery suppressed')
  })
}

async function testGroupIsolation() {
  console.log('[A3] group session isolation')
  const a = buildSessionKey({
    chatType: 'group',
    chatId: 'oc_g',
    openId: 'ou_a',
    cwd: '/tmp/w',
    groupSessionsPerUser: true,
  })
  const b = buildSessionKey({
    chatType: 'group',
    chatId: 'oc_g',
    openId: 'ou_b',
    cwd: '/tmp/w',
    groupSessionsPerUser: true,
  })
  assert.notEqual(a, b)
  assert.match(a, /ou_a/)
  assert.match(b, /ou_b/)
  ok('group keys differ by open_id')
}

async function testMapMigrate() {
  console.log('[A4] legacy map migration')
  await withTemp(async (dir) => {
    const file = path.join(dir, 'map.json')
    const store = new SessionMapStore(file)
    const chatId = 'oc_e54fd014c552ff2de2a8599528b009a7'
    const cwd = '/home/chuan/feishu-grok-bridge/workspace'
    const leg = legacyMapKey(chatId, cwd)
    await store.setEntry(leg, { sessionId: '6479ee4a-c7ed-44fb-9225-2cb36261f8e2' })
    const sk = buildSessionKey({
      chatType: 'p2p',
      chatId,
      openId: 'ou_6bde3a204c8499a3b6c26677c7c9a070',
      cwd,
    })
    const r = await store.resolveEntry({ sessionKey: sk, chatId, cwd })
    assert.equal(r.migrated, true)
    assert.equal(r.entry.sessionId, '6479ee4a-c7ed-44fb-9225-2cb36261f8e2')
    ok('legacy → sessionKey migrate')
  })
}

async function testDualLock() {
  console.log('[A5] dual instance lock')
  const lockPath = defaultLockPath(ROOT, 'cli_a9f1cd1366751bc7')
  if (!fs.existsSync(lockPath)) {
    console.log('  · skip (no live lock file — bridge may be stopped)')
    ok('lock path checked (skipped live dual)')
    return
  }
  let live = {}
  try {
    live = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
  } catch {
    live = {}
  }
  if (!live.pid) {
    ok('lock file present without pid')
    return
  }
  // try acquire while other pid holds
  const fake = path.join(ROOT, 'logs', 'bridge-accept-test.lock')
  // simulate held lock with live pid from production
  fs.writeFileSync(
    fake,
    JSON.stringify({ pid: live.pid, appId: 'test', at: new Date().toISOString() }, null, 2),
  )
  const r = acquireAppLock(fake, { appId: 'test' })
  assert.equal(r.ok, false, 'should refuse second lock while pid alive')
  try {
    fs.unlinkSync(fake)
  } catch {
    /* ignore */
  }
  ok(`second lock rejected while pid=${live.pid} alive`)
}

async function testHistoryLayer() {
  console.log('[A6] history window')
  await withTemp(async (dir) => {
    const key = 'feishu:dm:ou_x:abc'
    await appendHistory(dir, key, { role: 'user', text: '任务A', openId: 'ou_x' })
    await appendHistory(dir, key, { role: 'assistant', text: '完成A' })
    const rows = await loadHistory(dir, key, 5)
    const fmt = formatHistoryForPrompt(rows)
    assert.match(fmt, /任务A/)
    assert.match(fmt, /完成A/)
    ok('history append/load/format')
  })
}

async function testCredentialCheck() {
  console.log('[A7] bridge --check')
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bridge.mjs'), '--check'], {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (d) => {
      out += d
    })
    child.stderr.on('data', (d) => {
      out += d
    })
    child.on('close', (code) => {
      if (code === 0 && /check ok/.test(out)) {
        ok('credential + tenant token')
        resolve()
      } else {
        reject(new Error(`--check failed code=${code} ${out.slice(-300)}`))
      }
    })
  })
}

async function testServiceLockConsistency() {
  console.log('[A8] service lock ↔ process')
  const lockPath = defaultLockPath(ROOT, 'cli_a9f1cd1366751bc7')
  if (!fs.existsSync(lockPath)) {
    console.log('  · skip no lock')
    ok('service lock skip')
    return
  }
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
  try {
    process.kill(lock.pid, 0)
    ok(`lock pid ${lock.pid} is alive`)
  } catch {
    throw new Error(`lock pid ${lock.pid} is dead — stale lock`)
  }
}

async function main() {
  console.log('=== P0/P1 acceptance ===\n')
  await testParallelSessions()
  await testDedupeRedelivery()
  await testGroupIsolation()
  await testMapMigrate()
  await testDualLock()
  await testHistoryLayer()
  await testCredentialCheck()
  await testServiceLockConsistency()
  console.log(`\nP0/P1 acceptance: ${n} checks passed.`)
}

main().catch((e) => {
  console.error('\nACCEPT FAIL', e)
  process.exit(1)
})
