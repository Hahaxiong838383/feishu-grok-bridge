/**
 * 回归：引擎二进制被自动更新删掉后，**已创建的 runner 再跑任务也必须能起来**。
 *
 * 2026-09-17 事故：worker 于 09-11 启动时把 bwrap 参数算好冻结，里面是
 * grok 1.0.25 的 realpath；grok 自动更新到 1.0.34 并删掉 1.0.25 后，
 * 全部沙箱租户的任务 bwrap 秒挂 `Can't find source path`，**七天不自愈，
 * 只有重启 worker 才好**。防护函数 liveBindSource（2026-08-30 就写了）
 * 被关在「创建时算一次」里，一次都没机会跑。
 *
 * 所以这条测试**不测 buildBwrapArgs 本身**（它一直是对的），
 * 测的是「runner 创建之后二进制被换掉，下一次 run 用的是新路径」。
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
import { resolveSandboxSpec } from '../lib/sandbox.mjs'

async function setupFakeGrokInstall(root, version) {
  const downloads = path.join(root, '.grok', 'downloads')
  const bin = path.join(root, '.grok', 'bin')
  await fsp.mkdir(downloads, { recursive: true })
  await fsp.mkdir(bin, { recursive: true })
  const target = path.join(downloads, `grok-${version}-linux-x86_64`)
  await fsp.writeFile(target, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const link = path.join(bin, 'grok')
  await fsp.rm(link, { force: true })
  await fsp.symlink(target, link)
  return { target, link }
}

test('runner 创建后引擎二进制被换版本：下一次任务必须用新路径（2026-09-17 事故回放）', async (t) => {
  // macOS 的 /var 是 /private/var 的 symlink，realpath 会展开——测试里先归一，
  // 否则断言比的是两种写法而不是两个路径。
  const home = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'h-binrot-')))
  t.after(() => fsp.rm(home, { recursive: true, force: true }))
  const userRoot = path.join(home, 'users', 'u-1')
  await fsp.mkdir(path.join(userRoot, 'workspace'), { recursive: true })
  await fsp.mkdir(path.join(home, 'node'), { recursive: true })

  const old = await setupFakeGrokInstall(home, '1.0.25')
  const spec = await resolveSandboxSpec(
    { kind: 'user', uid: 'u-1', engine: 'grok', cwd: path.join(userRoot, 'workspace') },
    { env: { HOME: home }, grokBinHost: old.link, nodeDirHost: path.join(home, 'node'), sharedHost: home },
  )
  assert.equal(spec.grokBinHost, old.target, '创建时解析到旧版本')
  assert.equal(spec.grokBinHostSource, old.link, 'Source 必须留着，否则救不回来')

  const spawns = []
  const runner = createGrokRunner({
    log: () => {},
    liveTracker: createLiveSessionTracker(),
    archiveSessionDir: async () => ({ ok: true }),
    engine: 'grok',
    sandbox: spec,
    syncCredentials: async () => ({ ok: true, xaiApiKey: 'k', xaiBaseUrl: 'https://x.invalid/v1', xaiModel: 'grok-4.6', xaiMode: 'endpoint' }),
    spawn: (bin, args) => {
      spawns.push(args)
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdio = [null, child.stdout, child.stderr, null, null]
      child.kill = () => true
      queueMicrotask(() => {
        child.stdout.end('ok')
        child.emit('close', 0)
      })
      return child
    },
  })

  const runOnce = () =>
    runner.runGrok('活儿', {
      sessionKey: 'k:1',
      chatId: 'oc_x',
      cwd: path.join(userRoot, 'workspace'),
      mapStore: { resolveEntry: async () => ({ entry: null }), setEntry: async () => {} },
      sessionRuntime: null,
      taskMode: { mode: 'full', maxTurns: 5, reason: 'test' },
    })

  await runOnce()
  assert.ok(spawns[0].includes(old.target), '第一次应绑旧版本路径')

  // 模拟 grok 自动更新：装新版、翻转 symlink、删掉旧版本目录
  const fresh = await setupFakeGrokInstall(home, '1.0.34')
  await fsp.rm(old.target, { force: true })

  await runOnce()
  const second = spawns[1]
  assert.ok(second.includes(fresh.target), `第二次必须用新路径，实际=${second.filter((a) => String(a).includes('grok-1.0'))}`)
  assert.equal(second.includes(old.target), false, '旧路径一个字节都不许再出现')
})
