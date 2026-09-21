/**
 * 2026-09-21 · 控制面不可达且沙箱无 session → 起模型前秒级报错（H_CONTROL_UNREACHABLE），
 * 而不是空手起 grok 让用户看到「Not signed in… grok login --device-code」。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { createGrokRunner } from '../lib/grok-runner.mjs'
import { createLiveSessionTracker } from '../lib/grok-session.mjs'
import { presentTaskFailure } from '../lib/task-failure.mjs'

async function setup(t, { syncResult, withAuthJson = false, owner = false }) {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-ctrl-unreach-'))
  t.after(() => fsp.rm(home, { recursive: true, force: true }))
  const grokHomeHost = path.join(home, '.grok')
  await fsp.mkdir(grokHomeHost, { recursive: true })
  if (withAuthJson) await fsp.writeFile(path.join(grokHomeHost, 'auth.json'), '{"x":1}')
  const calls = []
  const runner = createGrokRunner({
    log: () => {},
    liveTracker: createLiveSessionTracker(),
    archiveSessionDir: async () => ({ ok: true }),
    engine: 'grok',
    sandbox: owner ? null : {
      uid: 'u-a', grokHomeHost, userRootHost: home, runtime: 'native', cwdHost: os.tmpdir(),
      grokBinHost: '/bin/echo', engine: 'grok', home: os.tmpdir(), nodeDirHost: os.tmpdir(), ompDirHost: os.tmpdir(),
    },
    syncCredentials: async () => syncResult,
    spawn: (bin, args, opts) => {
      calls.push({ bin, args, opts })
      const child = new EventEmitter()
      child.stdout = new PassThrough(); child.stderr = new PassThrough()
      child.stdio = [null, child.stdout, child.stderr]; child.kill = () => true
      queueMicrotask(() => { child.stdout.end('ok'); child.emit('close', 0) })
      return child
    },
  })
  const run = () => runner.runGrok('随便问一句', {
    sessionKey: 'k:1', chatId: 'oc_x', cwd: os.tmpdir(),
    mapStore: { resolveEntry: async () => ({ entry: null }), setEntry: async () => {} },
    historyText: '', recallText: '', sessionRuntime: null,
    taskMode: { mode: 'full', maxTurns: 5, reason: 'test' },
  })
  return { run, calls }
}

const UNREACHABLE = { ok: false, error: 'fetch failed', transport: true }

test('正锚：控制面不可达 + 沙箱无 auth.json → 不 spawn，抛 CONTROL_UNREACHABLE，用户文案不提 login', async (t) => {
  const { run, calls } = await setup(t, { syncResult: UNREACHABLE })
  await assert.rejects(run, (err) => err.code === 'CONTROL_UNREACHABLE' && err.retryable === true && /H_CONTROL_UNREACHABLE/.test(err.message))
  assert.equal(calls.length, 0, '不得起 grok')
  const shown = presentTaskFailure('grok exit 1: 平台暂时连不上控制面，没拿到模型凭据（H_CONTROL_UNREACHABLE），本次任务未发出')
  assert.equal(shown.kind, 'control_unreachable')
  assert.doesNotMatch(shown.body, /login|device-code/i)
  assert.match(shown.body, /没有发出去/)
})

test('负锚 1：沙箱里有 session（auth.json）→ 放行让它走 session，照常 spawn', async (t) => {
  const { run, calls } = await setup(t, { syncResult: UNREACHABLE, withAuthJson: true })
  await run()
  assert.equal(calls.length, 1)
})

test('负锚 2：业务错误（不是 transport）不拦——例如 need_rebind_xai 走原有引导', async (t) => {
  const { run, calls } = await setup(t, { syncResult: { ok: false, error: 'need_rebind_xai' } })
  const reply = await run()
  assert.equal(calls.length, 0)
  assert.match(String(reply), /重新绑定/)
})

test('负锚 3：owner（无 sandbox）不拦，走本机 auth.json', async (t) => {
  const { run, calls } = await setup(t, { syncResult: UNREACHABLE, owner: true })
  await run()
  assert.equal(calls.length, 1)
})

test('负锚 4：拿到 stale 缓存凭据 → 正常注入、正常 spawn', async (t) => {
  const { run, calls } = await setup(t, { syncResult: { ok: true, stale: true, xaiApiKey: 'k-cached', xaiBaseUrl: 'https://gw.example/v1', xaiModel: 'grok-4.6', xaiMode: 'endpoint' } })
  await run()
  assert.equal(calls.length, 1)
})
