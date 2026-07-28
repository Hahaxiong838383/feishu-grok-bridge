/**
 * Phase B · omp 引擎（zhipu/minimax）的沙箱矩阵与分发不变量。
 *
 * 跑：node --test test/omp-engine.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  SANDBOX_OMP_BIN,
  SANDBOX_OMP_DIR,
  buildBwrapArgs,
  buildSandboxEnv,
  buildSandboxSpec,
  buildSecretArgsPayload,
  isOmpEngine,
} from '../lib/sandbox.mjs'

const CTX = (engine) => ({
  kind: 'user',
  uid: 'u-omp-test',
  engine,
  cwd: '/srv/h-platform/users/u-omp-test/workspace',
  allowedRoots: ['/srv/h-platform/users/u-omp-test'],
})

test('isOmpEngine 只认 zhipu/minimax', () => {
  assert.equal(isOmpEngine('zhipu'), true)
  assert.equal(isOmpEngine('minimax'), true)
  assert.equal(isOmpEngine('grok'), false)
  assert.equal(isOmpEngine('kimi'), false)
  assert.equal(isOmpEngine(''), false)
})

test('engine=zhipu 的 spec：engine 保留原值 + ompDirHost/ompBin 就位', () => {
  const spec = buildSandboxSpec(CTX('zhipu'))
  assert.equal(spec.engine, 'zhipu')
  assert.ok(spec.ompDirHost.endsWith('/.bun'))
  assert.equal(spec.ompBin, SANDBOX_OMP_BIN)
  // 未知引擎值必须兜回 grok——engine 来自控制面同步，坏值不能变成挂载错乱
  assert.equal(buildSandboxSpec(CTX('evil-engine')).engine, 'grok')
})

test('omp 引擎挂 /opt/bun，且绝不同时挂 grok/kimi 二进制', () => {
  const spec = buildSandboxSpec(CTX('minimax'))
  const args = buildBwrapArgs(spec, { env: buildSandboxEnv(spec) })
  const s = args.join(' ')
  assert.ok(s.includes(`${spec.ompDirHost} ${SANDBOX_OMP_DIR}`), '没挂 .bun')
  assert.ok(!s.includes('/opt/grok'), '不该挂 grok 二进制')
  assert.ok(!s.includes('/opt/kimi'), '不该挂 kimi 二进制')
  // grok 引擎反向对照：不挂 /opt/bun
  const g = buildSandboxSpec(CTX('grok'))
  assert.ok(!buildBwrapArgs(g, { env: buildSandboxEnv(g) }).join(' ').includes(SANDBOX_OMP_DIR))
})

test('omp 引擎 env：PATH 带 bun、直连无 proxy、api key 不在 env 快照里', () => {
  const spec = buildSandboxSpec(CTX('zhipu'))
  const env = buildSandboxEnv(spec)
  assert.ok(env.PATH.startsWith(`${SANDBOX_OMP_DIR}/bin:`), 'PATH 没带 bun（shebang env bun 会死）')
  assert.equal(env.NO_PROXY, '*')
  assert.equal(env.GROK_HEADLESS, undefined)
  assert.equal(env.KIMI_CODE_HOME, undefined)
  // key 走 --args FD，env 构造函数里出现任何 *_API_KEY 都是泄露面回归
  assert.ok(!Object.keys(env).some((k) => k.includes('API_KEY')), 'env 快照里混进了 key')
})

test('secrets payload：envVar 动态键成形，空值被剔除', () => {
  const buf = buildSecretArgsPayload({ ZHIPU_API_KEY: 'sk-x', EMPTY: '' })
  const parts = buf.toString('utf8').split('\0').filter(Boolean)
  assert.deepEqual(parts, ['--setenv', 'ZHIPU_API_KEY', 'sk-x'])
})

test('worker 分发与 bridge scaffold：omp 引擎有自己的分支，不落 grok 管线', async () => {
  const worker = await readFile(new URL('../runner-worker.mjs', import.meta.url), 'utf8')
  assert.ok(/isOmpEngine\(engine\)[\s\S]*?createOmpRunner/.test(worker), 'worker 分发缺 omp 分支')
  const src = await readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
  // scaffold 三分支：omp 分支必须存在（否则 zhipu 用户会被灌 grok 的 memory 管线）
  assert.ok(/else if \(isOmpEngine\(sandbox\.engine\)\)/.test(src), 'scaffold 缺 omp 分支')
})

test('pickModel：厂商候选 ∩ omp catalog 取最新，逐级降级', async () => {
  const { pickModel } = await import('../lib/omp-runner.mjs')
  const catalog = new Map([['minimax-code-cn', new Set(['MiniMax-M3', 'MiniMax-M2.1'])]])
  const base = {
    ompProvider: 'minimax-code-cn',
    fallbackModel: 'MiniMax-M2.1',
    candidates: ['MiniMax-M4-new', 'MiniMax-M3', 'MiniMax-M2.1'],
  }
  // 首选在 catalog → 原样用
  assert.equal(pickModel({ ...base, model: 'minimax-code-cn/MiniMax-M3' }, catalog), 'minimax-code-cn/MiniMax-M3')
  // 首选是厂商刚发、omp 未收录的 → 降到候选里第一个 catalog 有的
  assert.equal(pickModel({ ...base, model: 'minimax-code-cn/MiniMax-M4-new' }, catalog), 'minimax-code-cn/MiniMax-M3')
  // 候选全不在 → fallback
  assert.equal(
    pickModel({ ...base, model: 'minimax-code-cn/X', candidates: ['X', 'Y'] }, catalog),
    'minimax-code-cn/MiniMax-M2.1',
  )
  // 拿不到 catalog → 信控制面首选（别把不知道当不存在）
  assert.equal(pickModel({ ...base, model: 'minimax-code-cn/MiniMax-M4-new' }, null), 'minimax-code-cn/MiniMax-M4-new')
})

test('omp runner 注入引擎身份声明（历史自我强化防线，v1.7.1 同款）', async () => {
  // 真机实锤：M2.1 真在跑，却照着 grok 时代的注入历史自称 xai。
  const src = await readFile(new URL('../lib/omp-runner.mjs', import.meta.url), 'utf8')
  assert.ok(src.includes("'--append-system-prompt'"), '缺身份声明注入')
  assert.ok(src.includes('身份自称不适用于你'), '声明没讲清历史自称不作数')
  assert.ok(/identityNote[\s\S]*ompArgs/.test(src), '声明必须进 ompArgs')
})

test('control-client：omp 引擎凭据不落盘（返回内存态，不出现写文件）', async () => {
  const src = await readFile(new URL('../lib/control-client.mjs', import.meta.url), 'utf8')
  const ep = src.match(/engine === 'zhipu' \|\| engine === 'minimax'[\s\S]*?\n      \}/)[0]
  assert.ok(/apiKey: sub\.api_key/.test(ep), '没把 key 返回给 runner')
  assert.ok(!/writeFile|fs\./.test(ep), 'omp 凭据分支出现了写盘调用——不落盘是刻意设计')
})

test('engine 规范化不许再写三元硬编码——全仓扫描（app-registry 漏网实锤后加）', async () => {
  // 2026-07-26 真机事故：控制面已切 minimax，执行面 app-registry.mjs 两处
  // `=== 'kimi' ? 'kimi' : 'grok'` 把它吞回 grok → 热加载 diff 恒等 → 用户
  // 以为在用 MiniMax，实际 grok 在回。规范化必须走 sanitizeEngine 单点。
  const { readFile } = await import('node:fs/promises')
  const { readdir } = await import('node:fs/promises')
  const files = ['../bridge.mjs', ...(await readdir(new URL('../lib', import.meta.url))).map((f) => `../lib/${f}`)]
  const bad = []
  for (const f of files) {
    if (!f.endsWith('.mjs')) continue
    const src = await readFile(new URL(f, import.meta.url), 'utf8')
    for (const m of src.matchAll(/=== 'kimi' \? 'kimi' : 'grok'/g)) {
      const line = src.slice(0, m.index).split('\n').length
      bad.push(`${f.replace('../', '')}:${line}`)
    }
  }
  assert.deepEqual(bad, [], `这些位置仍在用三元硬编码吞掉新引擎值，改用 sanitizeEngine：${bad.join(' ')}`)
})

test('F2 三引擎 skills 接线不变量：omp 走 overlay、kimi 三层、无人再挂 --no-skills', async () => {
  const omp = await readFile(new URL('../lib/omp-runner.mjs', import.meta.url), 'utf8')
  assert.ok(!omp.includes("'--no-skills'"), 'omp 仍在关 skills')
  assert.ok(/'--config',\s*\n?\s*OMP_SKILLS_OVERLAY/.test(omp), 'omp 缺 --config overlay')
  assert.ok(/ensureOmpSkillsConfig\(sandbox/.test(omp), 'omp 每任务前没 ensure overlay')
  const kimi = await readFile(new URL('../lib/kimi-runner.mjs', import.meta.url), 'utf8')
  for (const dir of ['SANDBOX_GROK_HOME}/skills', 'SANDBOX_ORG}/skills', 'SANDBOX_SHARED}/skills']) {
    assert.ok(kimi.includes(dir), `kimi 缺 skills 层：${dir}`)
  }
})
