/**
 * 召回块在 grok-runner 的落点（2026-09-06）：历史块之后、当前任务之前；
 * 无块时 prompt 字节不变；有块无历史时块在最前。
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
import { RECALL_HEADER } from '../lib/memory-recall.mjs'

async function runWith(t, { historyText, recallText }) {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-recall-'))
  t.after(() => fsp.rm(home, { recursive: true, force: true }))
  const calls = []
  const runner = createGrokRunner({
    log: () => {},
    liveTracker: createLiveSessionTracker(),
    archiveSessionDir: async () => ({ ok: true }),
    engine: 'grok',
    sandbox: {
      uid: 'u-a',
      grokHomeHost: path.join(home, '.grok'),
      userRootHost: home,
      runtime: 'native',
      cwdHost: os.tmpdir(),
      grokBinHost: '/bin/echo',
      engine: 'grok',
      home: os.tmpdir(),
      nodeDirHost: os.tmpdir(),
      ompDirHost: os.tmpdir(),
    },
    syncCredentials: async () => ({ ok: true, xaiApiKey: 'fake-key', xaiBaseUrl: 'https://example.invalid/v1', xaiModel: 'grok-4.6', xaiMode: 'endpoint' }),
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
  await runner.runGrok('把周报发出去', {
    sessionKey: 'k:1',
    chatId: 'oc_x',
    cwd: os.tmpdir(),
    mapStore: { resolveEntry: async () => ({ entry: null }), setEntry: async () => {} },
    historyText,
    recallText,
    sessionRuntime: null,
    taskMode: { mode: 'full', maxTurns: 5, reason: 'test' },
  })
  const args = calls[0].args
  return args[args.indexOf('-p') + 1]
}

const BLOCK = `${RECALL_HEADER}\n- 《周报口径》：周报只发给直属上级\n【记忆结束】`

test('有历史 + 有召回：顺序 = 历史声明 < 历史 < 召回块 < 【当前任务】 < 原话', async (t) => {
  const p = await runWith(t, { historyText: '[user] 上周聊过周报\n[assistant] 好的', recallText: BLOCK })
  const iH = p.indexOf('【近期对话上下文')
  const iR = p.indexOf(RECALL_HEADER)
  const iT = p.indexOf('【当前任务】')
  const iP = p.indexOf('把周报发出去')
  assert.ok(iH >= 0 && iR > iH && iT > iR && iP > iT, `顺序不对：H=${iH} R=${iR} T=${iT} P=${iP}`)
  assert.equal(p.split('【当前任务】').length, 2, '当前任务标记只能出现一次')
})

test('无历史 + 有召回：召回块在最前，然后【当前任务】', async (t) => {
  const p = await runWith(t, { historyText: '', recallText: BLOCK })
  assert.ok(p.startsWith(RECALL_HEADER))
  assert.ok(p.indexOf('【当前任务】') > 0 && p.endsWith('把周报发出去'))
})

test('无召回：prompt 与此前完全一致（负锚：空块不引入任何字节）', async (t) => {
  const withHist = await runWith(t, { historyText: '[user] 上周聊过周报', recallText: '' })
  assert.equal(withHist.includes('【记忆结束】'), false)
  assert.equal(withHist.includes(RECALL_HEADER), false)
  const bare = await runWith(t, { historyText: '', recallText: undefined })
  assert.equal(bare, '把周报发出去')
})
