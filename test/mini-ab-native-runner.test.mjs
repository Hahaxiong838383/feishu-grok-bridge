import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { createGrokRunner } from '../lib/grok-runner.mjs'
import { createLiveSessionTracker } from '../lib/grok-session.mjs'
import { buildSandboxSpec } from '../lib/sandbox.mjs'

test('Mini native user runner uses host paths without bwrap and keeps owner path untouched', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-mini-native-runner-'))
  const cwd = path.join(root, 'workspace')
  await fs.mkdir(cwd, { recursive: true })
  await fs.writeFile(path.join(root, 'SOUL.md'), '# Test\n')
  await fs.writeFile(path.join(cwd, 'AGENTS.md'), '# Rules\n')
  await fs.writeFile(path.join(cwd, 'BEHAVIORAL_RULES.md'), '# Behavior\n')

  const sandbox = buildSandboxSpec(
    { kind: 'user', uid: 'u-native', engine: 'grok', cwd, allowedRoots: [root] },
    {
      runtime: 'native',
      env: { HOME: '/Users/test' },
      grokBinHost: '/Users/test/.grok/bin/grok',
      nodeDirHost: '/Users/test/.nvm/versions/node/v22.12.0',
      sharedHost: path.join(root, 'shared'),
    },
  )
  const saved = {
    GROK_CONTINUE_ON_MAX_TURNS: process.env.GROK_CONTINUE_ON_MAX_TURNS,
    GROK_FORCE_MEMORY_ON_FULL: process.env.GROK_FORCE_MEMORY_ON_FULL,
  }
  process.env.GROK_CONTINUE_ON_MAX_TURNS = '0'
  process.env.GROK_FORCE_MEMORY_ON_FULL = '0'
  t.after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await fs.rm(root, { recursive: true, force: true })
  })

  const calls = []
  function spawnStub(bin, args, opts) {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdio = [null, child.stdout, child.stderr]
    child.kill = () => true
    calls.push({ bin, args, opts })
    queueMicrotask(() => {
      child.stdout.end('native-ok')
      child.emit('close', 0)
    })
    return child
  }

  const runner = createGrokRunner({
    spawn: spawnStub,
    sandbox,
    extraEnv: { GROK_ALLOWED_ROOTS: root },
    syncCredentials: async () => ({ ok: true, xaiApiKey: 'test-token-not-secret' }),
    liveTracker: createLiveSessionTracker(),
    archiveSessionDir: async () => ({ ok: true }),
    log: () => {},
  })
  const result = await runner.runGrok('执行 Mini 原生探针', {
    sessionKey: 'mini:native',
    chatId: 'oc_test',
    cwd,
    mapStore: {
      resolveEntry: async () => ({ entry: null }),
      setEntry: async () => {},
    },
    historyText: '',
    sessionRuntime: null,
    taskMode: { mode: 'full', maxTurns: 10, reason: 'test' },
  })

  assert.equal(result, 'native-ok')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].bin, sandbox.grokBinHost)
  assert.equal(calls[0].opts.cwd, cwd)
  assert.equal(calls[0].opts.env.HOME, root)
  assert.equal(calls[0].opts.env.GROK_ALLOWED_ROOTS, root)
  assert.equal(calls[0].opts.env.XAI_API_KEY, 'test-token-not-secret')
  assert.equal(calls[0].opts.stdio.length, 3)
  assert.ok(!calls[0].args.includes('--args'))
  assert.notEqual(calls[0].bin, sandbox.bwrapBin)
})
