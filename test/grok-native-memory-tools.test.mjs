/**
 * 沙箱租户关掉 grok 自带 memory_search/memory_get（2026-09-06，uid 灰度门）。
 *
 * 为什么：它们搜的 `.grok/memory/` 树全部来自平台写入且已整棵导入 ai-memory，是内容更少、
 * 中文 FTS 命中靠运气的重复品；真正代价是双工具摇摆（08-02 事故）。7 天 22 次调用 9 次空。
 *
 * 判据先过负锚：门关着不加 flag；门开着但 owner（无 sandbox）不加；命中灰度的沙箱租户加，
 * 且只加 `--disallowed-tools memory_search,memory_get`，不动 `--experimental-memory`。
 */

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import fsp from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { createGrokRunner } from '../lib/grok-runner.mjs'
import { createLiveSessionTracker } from '../lib/grok-session.mjs'
import { parseUidGate, isUidInGate } from '../lib/uid-gate.mjs'

test('uid 门：空=off、all、名单；名单外不命中', () => {
  assert.equal(parseUidGate('').mode, 'off')
  assert.equal(parseUidGate('  ').mode, 'off')
  assert.equal(parseUidGate('all').mode, 'all')
  const g = parseUidGate('u-a, u-b ,')
  assert.equal(g.mode, 'list')
  assert.equal(isUidInGate('u-a', g), true)
  assert.equal(isUidInGate('u-b', g), true)
  assert.equal(isUidInGate('u-c', g), false)
  assert.equal(isUidInGate('u-c', parseUidGate('all')), true)
  assert.equal(isUidInGate('', parseUidGate('all')), false, 'all 也不放行空 uid')
  assert.equal(isUidInGate('u-a', parseUidGate('')), false)
})

async function runOnce(t, { uid, gateEnv, sandbox = true }) {
  const saved = process.env.H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS
  if (gateEnv === undefined) delete process.env.H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS
  else process.env.H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS = gateEnv
  t.after(() => {
    if (saved === undefined) delete process.env.H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS
    else process.env.H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS = saved
  })
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-nativemem-'))
  t.after(() => fsp.rm(home, { recursive: true, force: true }))
  const calls = []
  const runner = createGrokRunner({
    log: () => {},
    liveTracker: createLiveSessionTracker(),
    archiveSessionDir: async () => ({ ok: true }),
    engine: 'grok',
    sandbox: sandbox
      ? {
          uid,
          grokHomeHost: path.join(home, '.grok'),
          userRootHost: home,
          runtime: 'native',
          cwdHost: os.tmpdir(),
          grokBinHost: '/bin/echo',
          engine: 'grok',
          home: os.tmpdir(),
          nodeDirHost: os.tmpdir(),
          ompDirHost: os.tmpdir(),
        }
      : null,
    // 沙箱租户走凭据同步；这里给一个端点模式的假凭据，让 runner 不因 no_xai_binding 提前返回
    syncCredentials: sandbox
      ? async () => ({ ok: true, xaiApiKey: 'fake-key', xaiBaseUrl: 'https://example.invalid/v1', xaiModel: 'grok-4.6', xaiMode: 'endpoint' })
      : undefined,
    spawn: (bin, args, opts) => {
      calls.push({ bin, args, opts })
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdio = [null, child.stdout, child.stderr]
      child.kill = () => true
      queueMicrotask(() => {
        child.stdout.end('ok')
        child.emit('close', 0)
      })
      return child
    },
  })
  await runner.runGrok('probe', {
    sessionKey: 'k:1',
    chatId: 'oc_x',
    cwd: os.tmpdir(),
    mapStore: { resolveEntry: async () => ({ entry: null }), setEntry: async () => {} },
    historyText: '',
    sessionRuntime: null,
    taskMode: { mode: 'full', maxTurns: 5, reason: 'test' },
  })
  return calls
}

function disallowedOf(args) {
  const i = args.indexOf('--disallowed-tools')
  return i >= 0 ? args[i + 1] : null
}

test('门关着：沙箱租户不加 --disallowed-tools（负锚）', async (t) => {
  const calls = await runOnce(t, { uid: 'u-a', gateEnv: undefined })
  assert.ok(calls.length >= 1, '没有 spawn 就什么都没验')
  assert.equal(disallowedOf(calls[0].args), null)
})

test('门=all：沙箱租户加且只加 memory_search,memory_get；--experimental-memory 仍在', async (t) => {
  const calls = await runOnce(t, { uid: 'u-a', gateEnv: 'all' })
  assert.equal(disallowedOf(calls[0].args), 'memory_search,memory_get')
  assert.ok(calls[0].args.includes('--experimental-memory'), '只动工具面，不能顺手关掉原生记忆（写侧管线靠它）')
  // 只出现一次，别在续跑/重试的 buildArgs 里叠加
  assert.equal(calls[0].args.filter((a) => a === '--disallowed-tools').length, 1)
})

test('门=名单：名单内加、名单外不加', async (t) => {
  const hit = await runOnce(t, { uid: 'u-a', gateEnv: 'u-a,u-b' })
  assert.equal(disallowedOf(hit[0].args), 'memory_search,memory_get')
  const miss = await runOnce(t, { uid: 'u-z', gateEnv: 'u-a,u-b' })
  assert.equal(disallowedOf(miss[0].args), null)
})

test('owner（无 sandbox）即使门=all 也不加（川哥拍板：沙箱外先不动）', async (t) => {
  const calls = await runOnce(t, { uid: 'owner', gateEnv: 'all', sandbox: false })
  assert.ok(calls.length >= 1)
  assert.equal(disallowedOf(calls[0].args), null)
})
