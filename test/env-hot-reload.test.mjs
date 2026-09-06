/**
 * .env 热加载：只热应用白名单键；非热键只报「需重启」；删除热键=从 env 删掉；mtime 轮询与 SIGHUP。
 */
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { applyHotEnv, isHotEnvKey, parseEnvText, startEnvHotReload } from '../lib/env-hot-reload.mjs'

test('parseEnvText：跳过注释/空行，首个 = 切分，去成对引号', () => {
  const m = parseEnvText('# c\n\nA=1\nB="x=y"\nC=\'z\'\n=bad\nD\n')
  assert.deepEqual([...m], [['A', '1'], ['B', 'x=y'], ['C', 'z']])
})

test('isHotEnvKey：白名单 + H_*_UIDS 族；端口/凭据类不是热键', () => {
  assert.equal(isHotEnvKey('H_MEMORY_RECALL_INJECT_UIDS'), true)
  assert.equal(isHotEnvKey('H_ANY_NEW_FEATURE_UIDS'), true)
  assert.equal(isHotEnvKey('H_MEMORY_RECALL_TIMEOUT_MS'), true)
  assert.equal(isHotEnvKey('H_CONTROL_TOKEN'), false)
  assert.equal(isHotEnvKey('PORT'), false)
})

test('applyHotEnv：热键改值→应用；热键删除→从 env 删；非热键变化→只报需重启不应用', () => {
  const env = { H_MEMORY_RECALL_INJECT_UIDS: 'a', H_CONTROL_TOKEN: 'old', H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS: 'all' }
  const prev = new Map([['H_MEMORY_RECALL_INJECT_UIDS', 'a'], ['H_CONTROL_TOKEN', 'old'], ['H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS', 'all']])
  const next = new Map([['H_MEMORY_RECALL_INJECT_UIDS', 'a,b'], ['H_CONTROL_TOKEN', 'new'], ['H_NEW_PORT', '1']])
  const r = applyHotEnv({ prev, next, env })
  assert.deepEqual(r.applied, ['H_MEMORY_RECALL_INJECT_UIDS'])
  assert.deepEqual(r.removed, ['H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS'])
  assert.deepEqual(r.needsRestart.sort(), ['H_CONTROL_TOKEN', 'H_NEW_PORT'])
  assert.equal(env.H_MEMORY_RECALL_INJECT_UIDS, 'a,b')
  assert.equal(env.H_CONTROL_TOKEN, 'old', '非热键绝不偷偷应用')
  assert.equal('H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS' in env, false)
})

test('applyHotEnv：没变化 → 三个列表全空（负锚：不会把每次轮询都记成变更）', () => {
  const env = { H_MEMORY_RECALL_INJECT_UIDS: 'a' }
  const same = new Map([['H_MEMORY_RECALL_INJECT_UIDS', 'a'], ['H_CONTROL_TOKEN', 't']])
  const r = applyHotEnv({ prev: same, next: same, env })
  assert.deepEqual(r, { applied: [], removed: [], needsRestart: [] })
})

test('startEnvHotReload：启动只快照不应用；文件改动后 tick 应用热键；SIGHUP 立即重载；stop 后不再动', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-env-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, '.env')
  await fsp.writeFile(file, 'H_MEMORY_RECALL_INJECT_UIDS=a\nH_CONTROL_TOKEN=t\n')
  const env = { H_MEMORY_RECALL_INJECT_UIDS: 'a', H_CONTROL_TOKEN: 't' }
  const logs = []
  const r = startEnvHotReload({ file, intervalMs: 60_000, env, log: (...a) => logs.push(a.join(' ')), onSignal: false })
  await r.ready
  assert.equal(env.H_MEMORY_RECALL_INJECT_UIDS, 'a')
  // 改文件（mtime 一定变：写入不同内容 + 显式 utimes 往后拨）
  await fsp.writeFile(file, 'H_MEMORY_RECALL_INJECT_UIDS=all\nH_CONTROL_TOKEN=t2\n')
  const future = new Date(Date.now() + 5_000)
  await fsp.utimes(file, future, future)
  await r.tick()
  assert.equal(env.H_MEMORY_RECALL_INJECT_UIDS, 'all')
  assert.equal(env.H_CONTROL_TOKEN, 't', '非热键不动')
  assert.ok(logs.some((l) => l.startsWith('env hot reload') && l.includes('applied=H_MEMORY_RECALL_INJECT_UIDS')), logs.join('\n'))
  assert.ok(logs.some((l) => l.startsWith('env changed (needs restart)') && l.includes('H_CONTROL_TOKEN')), logs.join('\n'))
  // 手动 reload（SIGHUP 路径同一函数）
  await fsp.writeFile(file, 'H_CONTROL_TOKEN=t2\n')
  const res = await r.reload('SIGHUP')
  assert.deepEqual(res.removed, ['H_MEMORY_RECALL_INJECT_UIDS'])
  assert.equal('H_MEMORY_RECALL_INJECT_UIDS' in env, false)
  r.stop()
})
