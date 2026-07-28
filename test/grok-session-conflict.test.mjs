import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createGrokRunner } from '../lib/grok-runner.mjs'
import {
  createLiveSessionTracker,
  isSessionConflictError,
} from '../lib/grok-session.mjs'

test('会话冲突同时识别明确错误与 Grok exit 143', () => {
  assert.equal(
    isSessionConflictError(new Error('Session ID abc is already in use.')),
    true,
  )
  assert.equal(isSessionConflictError(new Error('grok exit 143:')), true)
  assert.equal(isSessionConflictError(new Error('grok timeout after 1000ms')), false)
  assert.equal(isSessionConflictError(new Error('stopped by user')), false)
})

test('sticky resume exit 143 后 mint 新会话，不再用旧 ID 走 -s', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grok-conflict-'))
  const cwd = path.join(root, 'workspace')
  const oldId = '6b1cad21-be25-49e3-8c87-4609dd935b04'
  await fs.mkdir(
    path.join(root, '.grok', 'sessions', encodeURIComponent(cwd), oldId),
    { recursive: true },
  )
  await fs.mkdir(cwd, { recursive: true })

  const savedEnv = {
    HOME: process.env.HOME,
    GROK_BIN: process.env.GROK_BIN,
    GROK_CONTINUE_ON_MAX_TURNS: process.env.GROK_CONTINUE_ON_MAX_TURNS,
    GROK_FORCE_MEMORY_ON_FULL: process.env.GROK_FORCE_MEMORY_ON_FULL,
  }
  process.env.HOME = root
  process.env.GROK_BIN = '/fake/grok'
  process.env.GROK_CONTINUE_ON_MAX_TURNS = '0'
  process.env.GROK_FORCE_MEMORY_ON_FULL = '0'
  t.after(async () => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await fs.rm(root, { recursive: true, force: true })
  })

  const calls = []
  function spawnStub(_bin, args) {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdio = []
    child.kill = () => true
    calls.push(args)
    queueMicrotask(() => {
      if (calls.length === 1) {
        child.emit('close', 143)
      } else {
        child.stdout.end('done')
        child.emit('close', 0)
      }
    })
    return child
  }

  const updates = []
  const mapStore = {
    resolveEntry: async () => ({ entry: { sessionId: oldId } }),
    setEntry: async (_key, entry) => updates.push(entry),
  }
  const runner = createGrokRunner({
    spawn: spawnStub,
    liveTracker: createLiveSessionTracker(),
    archiveSessionDir: async () => ({ ok: true }),
    log: () => {},
  })
  const result = await runner.runGrok('执行一个真实任务', {
    sessionKey: 'test:session-conflict',
    chatId: 'oc_test',
    cwd,
    mapStore,
    historyText: '',
    sessionRuntime: null,
    taskMode: { mode: 'full', maxTurns: 10, reason: 'test' },
  })

  assert.equal(result, 'done')
  assert.equal(calls.length, 2)
  assert.equal(calls[0][calls[0].indexOf('-r') + 1], oldId)
  const freshId = calls[1][calls[1].indexOf('-s') + 1]
  assert.notEqual(freshId, oldId)
  assert.equal(updates.at(-1)?.sessionId, freshId)
  assert.equal(updates.at(-1)?.reason, 'resume_conflict')
})
