#!/usr/bin/env node
/**
 * H-P1.3 · bwrap 沙箱单元测试
 * buildSandboxSpec（owner=null / user=spec）/ buildBwrapArgs（挂载矩阵断言：
 * 不挂 /home/chuan、用户目录 rw、平台层 ro、clearenv+ns 隔离）/
 * buildSandboxEnv（白名单防 bridge secret 泄漏 + 路径映射）/ toSandboxPath /
 * ensureUserGrokScaffold / grok-session per-app grokHome 参数化
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { ownerCtx, userCtx } from '../lib/app-registry.mjs'
import {
  SANDBOX_GROK_BIN,
  SANDBOX_GROK_HOME,
  SANDBOX_HOME,
  SANDBOX_NODE_DIR,
  SANDBOX_SHARED,
  SANDBOX_WORKSPACE,
  buildBwrapArgs,
  buildSandboxEnv,
  buildSandboxSpec,
  buildSecretArgsPayload,
  ensureUserGrokScaffold,
  toSandboxPath,
} from '../lib/sandbox.mjs'
import { grokHome, sessionDirFor } from '../lib/grok-session.mjs'

let passed = 0
function ok(name) {
  passed += 1
  console.log('  ✓', name)
}

const TEST_USER = {
  uid: 'u-test',
  name: 'Test',
  feishuOpenId: '',
  appId: 'cli_fake',
  engine: 'grok',
}
const SPEC_OPTS = {
  env: { HOME: '/home/chuan' },
  grokBinHost: '/home/chuan/.grok/downloads/grok-0.2.111-linux-x86_64',
  nodeDirHost: '/home/chuan/.local/node',
  sharedHost: '/srv/h-platform/shared',
  bwrapBin: '/usr/bin/bwrap',
}

function userSpec() {
  return buildSandboxSpec(userCtx(TEST_USER), SPEC_OPTS)
}

/**
 * 挂载类 op 全集——**必须含 *-try 变体**：`--ro-bind-try` / `--bind-try` 与非
 * try 版挂载语义完全相同（只是源不存在时跳过而不报错，bwrap 0.11.1 --help 实
 * 证）。安全断言若只认非 try 版，一条 `--bind-try` 就能把 owner 树 rw 挂进沙箱
 * 而全矩阵断言毫无察觉。现网已有两条 try 挂载：L1 org 层（40060e2 起）、
 * /run/systemd/resolve（DNS stub，resolveSandboxSpec 注入）。
 */
const MOUNT_OPS = [
  '--ro-bind',
  '--ro-bind-try',
  '--bind',
  '--bind-try',
  '--dev-bind',
  '--dev-bind-try',
  '--symlink',
]
/** 可写挂载 op（rw 唯一性断言用）——ro 系与 symlink 不计入。 */
const RW_OPS = ['--bind', '--bind-try', '--dev-bind', '--dev-bind-try']
/** 只读 bind op（含 try 变体）。 */
const RO_OPS = ['--ro-bind', '--ro-bind-try']

/** 把 bwrap argv 解析成 [op, src, dest] 三元组列表（op 为挂载类指令时）。 */
function mounts(args) {
  const out = []
  for (let i = 0; i < args.length; i++) {
    if (MOUNT_OPS.includes(args[i])) {
      out.push([args[i], args[i + 1], args[i + 2]])
      i += 2
    }
  }
  return out
}

// ---------- buildSandboxSpec ----------
{
  assert.equal(buildSandboxSpec(ownerCtx({ cwd: '/x' }), SPEC_OPTS), null)
  ok('owner ctx → spec 为 null（不产生沙箱）')

  assert.equal(buildBwrapArgs(ownerCtx({ cwd: '/x' }), SPEC_OPTS), null)
  ok('owner ctx → buildBwrapArgs 为 null（不产生 bwrap）')

  const spec = userSpec()
  assert.equal(spec.userRootHost, '/srv/h-platform/users/u-test')
  assert.equal(spec.grokHomeHost, '/srv/h-platform/users/u-test/.grok')
  assert.equal(spec.cwdHost, '/srv/h-platform/users/u-test/workspace')
  assert.equal(spec.home, SANDBOX_HOME)
  assert.equal(spec.cwd, SANDBOX_WORKSPACE)
  assert.equal(spec.grokBin, SANDBOX_GROK_BIN)
  ok('user ctx → spec 宿主/容器路径成对正确')
}

// ---------- buildBwrapArgs 挂载矩阵 ----------
{
  const spec = userSpec()
  const args = buildBwrapArgs(spec, { env: { HOME: SANDBOX_HOME } })
  const ms = mounts(args)

  // 1) 沙箱内不存在任何 /home/chuan 挂载点（owner home 物理不可达）
  assert.ok(
    ms.every(([, , dest]) => !String(dest).startsWith('/home/chuan')),
    'no mount dest under /home/chuan',
  )
  ok('无任何挂载点落在 /home/chuan（owner home 沙箱内不存在）')

  // 2) owner 敏感树绝不作为挂载源：~/.grok 整目录、bridge checkout、home 根
  for (const [, src] of ms) {
    assert.notEqual(src, '/home/chuan')
    assert.notEqual(src, '/home/chuan/.grok')
    assert.ok(!String(src).includes('feishu-grok-bridge'))
    assert.ok(!String(src).includes('fgb-h-p1'))
  }
  ok('挂载源不含 owner home 根 / owner ~/.grok 整目录 / bridge 源码')

  // 3) /home/chuan 下白名单源（grok 二进制、node）只允许 ro-bind 进 /opt
  for (const [op, src, dest] of ms) {
    if (String(src).startsWith('/home/chuan')) {
      assert.ok(RO_OPS.includes(op), `owner-home src 必须只读挂载，实际 ${op}`)
      assert.ok(String(dest).startsWith('/opt/'))
    }
  }
  ok('/home/chuan 下仅二进制/runtime 以 ro-bind 挂进 /opt')

  // 4) 用户目录 rw bind 到 /home/agent
  assert.ok(
    ms.some(
      ([op, src, dest]) =>
        op === '--bind' &&
        src === '/srv/h-platform/users/u-test' &&
        dest === SANDBOX_HOME,
    ),
  )
  ok('用户目录 --bind（rw）→ /home/agent')

  // 5) 唯一的 rw bind 就是用户目录（其余全 ro/tmpfs）
  const rw = ms.filter(([op]) => RW_OPS.includes(op))
  assert.equal(rw.length, 1)
  assert.deepEqual(rw[0], ['--bind', '/srv/h-platform/users/u-test', SANDBOX_HOME])
  ok('全矩阵唯一 rw bind = 用户目录（*-try 变体一并计数）')

  // 6) 平台层 L0 ro
  assert.ok(
    ms.some(
      ([op, src, dest]) =>
        op === '--ro-bind' &&
        src === '/srv/h-platform/shared' &&
        dest === SANDBOX_SHARED,
    ),
  )
  ok('L0 /shared 只读挂载')

  // 7) users 父目录绝不整体挂载（其他用户不可达）
  assert.ok(ms.every(([, src]) => src !== '/srv/h-platform/users'))
  assert.ok(ms.every(([, src]) => src !== '/srv/h-platform'))
  ok('users/ 父目录与平台根不挂载（其他用户物理不可达）')

  // 8) 隔离与 env 纪律
  for (const flag of [
    '--unshare-all',
    '--share-net',
    '--die-with-parent',
    '--clearenv',
    '--proc',
    '--dev',
    '--tmpfs',
  ]) {
    assert.ok(args.includes(flag), `missing ${flag}`)
  }
  ok('unshare-all + share-net + die-with-parent + clearenv + proc/dev/tmpfs 齐备')

  // 9) chdir 容器内 workspace；grok 二进制挂载点与 spec.grokBin 一致
  const ci = args.indexOf('--chdir')
  assert.equal(args[ci + 1], SANDBOX_WORKSPACE)
  assert.ok(
    ms.some(
      ([op, src, dest]) =>
        op === '--ro-bind' &&
        src === SPEC_OPTS.grokBinHost &&
        dest === SANDBOX_GROK_BIN,
    ),
  )
  assert.ok(
    ms.some(
      ([op, src, dest]) =>
        op === '--ro-bind' &&
        src === SPEC_OPTS.nodeDirHost &&
        dest === SANDBOX_NODE_DIR,
    ),
  )
  ok('chdir=/home/agent/workspace；grok/node 挂载点正确')

  // 10) org 层：无 org 不出现 /org；有 org 以 ro 挂
  assert.ok(!args.includes('/org'))
  const specOrg = buildSandboxSpec(userCtx(TEST_USER), {
    ...SPEC_OPTS,
    orgHost: '/srv/h-platform/orgs/acme',
  })
  const orgMs = mounts(buildBwrapArgs(specOrg, {}))
  // 实现刻意用 --ro-bind-try（40060e2）：admin 尚未建 org 目录时跳过，而不是让
  // bwrap 整个起不来。断言锁「挂载点 /org + 只读 + 源正确」，不锁 try 与否。
  const orgMount = orgMs.find(([, , dest]) => dest === '/org')
  assert.ok(orgMount, 'org 层必须挂进 /org')
  assert.ok(RO_OPS.includes(orgMount[0]), `org 必须只读挂载，实际 ${orgMount[0]}`)
  assert.equal(orgMount[1], '/srv/h-platform/orgs/acme')
  ok('org 层：缺省不挂 /org；有 org 时 ro 挂载（ro-bind-try 亦可）')

  // 11) 回归哨兵：解析器绝不能对 *-try 挂载失明。
  // 历史 bug：mounts() 只认 --ro-bind/--bind/--symlink，导致 org 与
  // /run/systemd/resolve 两条 --ro-bind-try 在上面全部安全断言里隐身，
  // 「唯一 rw 挂载」这条核心不变量因此形同虚设。
  const specDns = userSpec()
  specDns.resolvRunDir = '/run/systemd/resolve'
  const dnsMs = mounts(buildBwrapArgs(specDns, {}))
  assert.ok(
    dnsMs.some(
      ([op, src, dest]) =>
        op === '--ro-bind-try' &&
        src === '/run/systemd/resolve' &&
        dest === '/run/systemd/resolve',
    ),
    'mounts() 必须解析出 --ro-bind-try（DNS stub）',
  )
  // 反向哨兵：伪造一条 rw try 挂载把 owner home 挂进沙箱，必须被 rw 计数抓到。
  const forged = [
    ...buildBwrapArgs(userSpec(), {}),
    '--bind-try',
    '/home/chuan',
    '/home/agent/pwn',
  ]
  const forgedMs = mounts(forged)
  assert.equal(
    forgedMs.filter(([op]) => RW_OPS.includes(op)).length,
    2,
    '伪造的 --bind-try 必须被 rw 计数捕获（否则 rw 唯一性断言可被绕过）',
  )
  assert.ok(
    forgedMs.some(([, src]) => src === '/home/chuan'),
    '伪造的 owner-home try 挂载必须出现在解析结果里',
  )
  ok('解析器覆盖 *-try（org/DNS 不隐身；伪造 rw try 挂载会被抓）')
}

// ---------- buildSandboxEnv 白名单 ----------
{
  const spec = userSpec()
  const baseEnv = {
    HOME: '/home/chuan',
    PATH: '/home/chuan/.local/bin:/usr/bin',
    FEISHU_CREDENTIAL_SECRET: 'super-secret-value',
    FEISHU_ENCRYPT_KEY: 'enc-key',
    GROK_HOME: '/home/chuan/.grok',
    HTTP_PROXY: 'http://127.0.0.1:10808',
    HTTPS_PROXY: 'http://127.0.0.1:10808',
    NO_PROXY: 'localhost,127.0.0.1,.feishu.cn',
  }
  const env = buildSandboxEnv(spec, {
    baseEnv,
    extraEnv: {
      GROK_ALLOWED_ROOTS: '/srv/h-platform/users/u-test',
      BRIDGE_ENGINE: 'grok',
    },
  })
  assert.equal(env.FEISHU_CREDENTIAL_SECRET, undefined)
  assert.equal(env.FEISHU_ENCRYPT_KEY, undefined)
  assert.equal(env.GROK_HOME, undefined)
  ok('bridge 进程 secret/owner env 不进沙箱（白名单机制）')

  assert.equal(env.HOME, SANDBOX_HOME)
  assert.ok(env.PATH.startsWith(`${SANDBOX_NODE_DIR}/bin:`))
  assert.ok(!env.PATH.includes('/home/chuan'))
  ok('HOME/PATH 为容器内路径')

  assert.equal(env.HTTP_PROXY, 'http://127.0.0.1:10808')
  assert.equal(env.NO_PROXY, 'localhost,127.0.0.1,.feishu.cn')
  assert.equal(env.no_proxy, 'localhost,127.0.0.1,.feishu.cn')
  ok('proxy 三件套 + NO_PROXY 透传（含小写别名）')

  assert.equal(env.GROK_ALLOWED_ROOTS, SANDBOX_HOME)
  assert.equal(env.BRIDGE_ENGINE, 'grok')
  ok('extraEnv 注入且 GROK_ALLOWED_ROOTS 映射为容器路径')

  // env 进 bwrap argv 的 --setenv 形式
  const args = buildBwrapArgs(spec, { env })
  const si = args.indexOf('--setenv')
  assert.ok(si > -1)
  assert.ok(!args.includes('super-secret-value'))
  ok('bwrap argv 含 --setenv 且无 secret 值')
}

// ---------- toSandboxPath ----------
{
  const spec = userSpec()
  assert.equal(
    toSandboxPath(spec, '/srv/h-platform/users/u-test/workspace'),
    SANDBOX_WORKSPACE,
  )
  assert.equal(toSandboxPath(spec, '/srv/h-platform/users/u-test'), SANDBOX_HOME)
  assert.equal(
    toSandboxPath(spec, '/srv/h-platform/users/u-test2/x'),
    '/srv/h-platform/users/u-test2/x',
  )
  assert.equal(toSandboxPath(spec, '/etc/hosts'), '/etc/hosts')
  ok('toSandboxPath 前缀精确映射（不误吞相邻 uid 前缀）')
}

// ---------- native Mini runtime ----------
{
  const native = buildSandboxSpec(userCtx(TEST_USER, { usersRoot: '/Users/test/h-platform/users' }), {
    ...SPEC_OPTS,
    runtime: 'native',
    grokBinHost: '/Users/test/.grok/bin/grok',
    nodeDirHost: '/Users/test/.nvm/versions/node/v22.12.0',
    sharedHost: '/Users/test/h-platform/shared',
  })
  assert.equal(native.runtime, 'native')
  assert.equal(native.home, native.userRootHost)
  assert.equal(native.cwd, native.cwdHost)
  assert.equal(native.grokBin, native.grokBinHost)
  assert.equal(toSandboxPath(native, native.cwdHost), native.cwdHost)
  assert.throws(() => buildBwrapArgs(native), /native sandbox runtime/)
  const env = buildSandboxEnv(native, {
    baseEnv: { HOME: '/Users/test', HTTP_PROXY: 'http://127.0.0.1:1080' },
    extraEnv: { GROK_ALLOWED_ROOTS: native.userRootHost },
  })
  assert.equal(env.HOME, native.userRootHost)
  assert.equal(env.GROK_ALLOWED_ROOTS, native.userRootHost)
  assert.ok(env.PATH.startsWith('/Users/test/.nvm/versions/node/v22.12.0/bin:'))
  ok('native runtime 使用用户宿主路径且拒绝调用 bwrap')
}

// ---------- ensureUserGrokScaffold ----------
{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fgb-sandbox-'))
  try {
    const spec = buildSandboxSpec(
      { kind: 'user', uid: 'u-x', cwd: path.join(dir, 'workspace'), allowedRoots: [dir] },
      SPEC_OPTS,
    )
    await ensureUserGrokScaffold(spec)
    for (const d of ['sessions', 'logs', 'skills']) {
      const st = await fs.stat(path.join(dir, '.grok', d))
      assert.ok(st.isDirectory())
    }
    const cfg = await fs.readFile(path.join(dir, '.grok', 'config.toml'), 'utf8')
    assert.ok(cfg.includes('auto_update = false'))
    assert.ok(cfg.includes(`${SANDBOX_GROK_HOME}/skills`))
    assert.ok(cfg.includes(`${SANDBOX_SHARED}/skills`))
    assert.ok(!cfg.includes('mcp_servers'))
    assert.ok(!cfg.includes('Bearer'))
    ok('scaffold 建齐 sessions/logs/skills + config.toml（容器路径/无MCP/无token）')

    // 不覆盖已有 config
    await fs.writeFile(path.join(dir, '.grok', 'config.toml'), '# custom\n')
    await ensureUserGrokScaffold(spec)
    const again = await fs.readFile(path.join(dir, '.grok', 'config.toml'), 'utf8')
    assert.equal(again, '# custom\n')
    ok('scaffold 不覆盖已有 config.toml')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fgb-native-'))
  const shared = path.join(dir, 'shared')
  try {
    const spec = buildSandboxSpec(
      { kind: 'user', uid: 'u-native', cwd: path.join(dir, 'workspace'), allowedRoots: [dir] },
      { ...SPEC_OPTS, runtime: 'native', sharedHost: shared },
    )
    await ensureUserGrokScaffold(spec)
    const cfg = await fs.readFile(path.join(dir, '.grok', 'config.toml'), 'utf8')
    assert.ok(cfg.includes(`${path.join(dir, '.grok')}/skills`))
    assert.ok(cfg.includes(`${shared}/skills`))
    assert.ok(!cfg.includes(SANDBOX_HOME))
    assert.ok(!cfg.includes(`"${SANDBOX_SHARED}/skills"`))
    ok('native scaffold 写入 Mini 宿主 skills 路径')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

// ---------- grok-session per-app grokHome 参数化 ----------
{
  const prev = process.env.GROK_HOME
  delete process.env.GROK_HOME
  const legacy = grokHome()
  assert.equal(legacy, path.join(process.env.HOME || '', '.grok'))
  assert.equal(grokHome('/srv/h-platform/users/u-test/.grok'), '/srv/h-platform/users/u-test/.grok')
  ok('grokHome(override) 优先级：override > env > HOME 缺省')

  const d = sessionDirFor('/home/agent/workspace', 'sid-1', '/srv/h-platform/users/u-test/.grok')
  assert.equal(
    d,
    path.join(
      '/srv/h-platform/users/u-test/.grok',
      'sessions',
      encodeURIComponent('/home/agent/workspace'),
      'sid-1',
    ),
  )
  const dLegacy = sessionDirFor('/x/y', 'sid-2')
  assert.ok(dLegacy.startsWith(legacy))
  ok('sessionDirFor 第三参指向用户 .grok；缺省行为不变')
  if (prev !== undefined) process.env.GROK_HOME = prev
}


// ── 敏感 env 不得出现在命令行（2026-07-26 安全修复的回归闸）─────────────
// 起因：排查别的问题时一条 `ps` 就把用户的 SuperGrok access token 扫出来了——
// 它明文躺在 bwrap 的 argv 里，而 /proc/<pid>/cmdline 本机任何用户可读。
// 改走 `--args FD`（A/B 实测：旧法 ps 命中 2 行，新法 0 行，注入效果一致）。
{
  const buf = buildSecretArgsPayload({ XAI_API_KEY: 'tok-abc' })
  assert.equal(buf.toString(), '--setenv\0XAI_API_KEY\0tok-abc\0')
  ok('buildSecretArgsPayload 产出 NUL 分隔载荷')

  // 空载荷也必须写并 end()，否则 bwrap 读 fd 会一直阻塞
  assert.equal(buildSecretArgsPayload({}).length, 0)
  assert.equal(buildSecretArgsPayload({ XAI_API_KEY: '' }).length, 0)
  assert.equal(buildSecretArgsPayload({ XAI_API_KEY: null }).length, 0)
  ok('空/缺值载荷是空 Buffer')

  const spec = userSpec()
  const env = buildSandboxEnv(spec, { baseEnv: {} })
  const args = buildBwrapArgs(spec, { env })
  // 防的是"以后有人图省事把 key 塞进 env 白名单"——那样又会回到 argv 里
  const suspicious = args.filter((a) => /^(sk-|eyJ|xai-|Bearer )/.test(String(a)))
  assert.deepEqual(suspicious, [], `argv 里出现疑似凭据：${suspicious.join(', ')}`)
  const keyish = Object.keys(env).filter((k) => /(KEY|TOKEN|SECRET|PASSWORD)$/i.test(k))
  assert.deepEqual(keyish, [], `沙箱 env 白名单混进了敏感键：${keyish.join(', ')}`)
  ok('argv 与 env 白名单里都没有凭据形状的值')
}

console.log(`\nsandbox.test: ${passed} assertions passed`)

// ── 2026-08-30 事故回归：resolve 缓存的二进制路径被 grok 自动更新删除 ────────
//
// 真机事故：bridge 8-15 启动时把 ~/.grok/bin/grok realpath 成 1.0.4 的真实路径
// 缓存在 app 闭包里；8-30 04:36 grok 自动更新按「保留最近两版」清掉 1.0.4，
// 全部租户任务 bwrap: Can't find source path 直接 exit 1，共炸 30 次。
// 修复语义：bind 前校验 resolve 过的源路径；死了就沿保留的原始 symlink 重新
// 解析（拿到当前版本）；symlink 也死 → 保持原值 fail-open 让 bwrap 大声报错。
{
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'h-bindsrc-')))  // macOS /var→/private/var 归一化
  const dl = path.join(tmp, 'downloads')
  await fs.mkdir(dl, { recursive: true })
  await fs.writeFile(path.join(dl, 'grok-old'), '#!/bin/sh\n', { mode: 0o755 })
  const binDir = path.join(tmp, 'bin')
  await fs.mkdir(binDir)
  const symlink = path.join(binDir, 'grok')
  await fs.symlink(path.join(dl, 'grok-old'), symlink)

  const mkCtx = () => userCtx({ ...TEST_USER, uid: 'u-bindsrc' }, { usersRoot: path.join(tmp, 'users') })
  await fs.mkdir(path.join(tmp, 'users', 'u-bindsrc', 'workspace'), { recursive: true })

  const { resolveSandboxSpec } = await import('../lib/sandbox.mjs')
  const spec = await resolveSandboxSpec(mkCtx(), { grokBinHost: symlink })
  assert.equal(spec.grokBinHost, path.join(dl, 'grok-old'), 'resolve 应解析到真实路径')
  assert.equal(spec.grokBinHostSource, symlink, 'resolve 必须保留原始 symlink 供重解析')

  // 模拟 grok 自动更新：删旧版本、放新版本、翻转 symlink
  await fs.writeFile(path.join(dl, 'grok-new'), '#!/bin/sh\n', { mode: 0o755 })
  await fs.rm(path.join(dl, 'grok-old'))
  await fs.unlink(symlink)
  await fs.symlink(path.join(dl, 'grok-new'), symlink)

  const args = buildBwrapArgs(spec)
  const i = args.findIndex((a, n) => a === '--ro-bind' && args[n + 2] === SANDBOX_GROK_BIN)
  assert.notEqual(i, -1, '必须存在 grok 二进制的 ro-bind')
  assert.equal(args[i + 1], path.join(dl, 'grok-new'),
    'resolve 缓存已死时，bind 源必须沿 symlink 重解析到当前版本（事故回归）')
  ok('bind 源已死 → 沿保留 symlink 重解析到新版本')

  // 正常路径：缓存仍活 → 不改
  const spec2 = await resolveSandboxSpec(mkCtx(), { grokBinHost: symlink })
  const args2 = buildBwrapArgs(spec2)
  const i2 = args2.findIndex((a, n) => a === '--ro-bind' && args2[n + 2] === SANDBOX_GROK_BIN)
  assert.equal(args2[i2 + 1], path.join(dl, 'grok-new'), '缓存有效时用缓存值，不重解析')
  ok('bind 源仍活 → 用缓存值')

  // fail-open：symlink 也死 → 保持原值，让 bwrap 报错（别静默换成别的东西）
  await fs.rm(path.join(dl, 'grok-new'))
  await fs.unlink(symlink)
  const args3 = buildBwrapArgs(spec)
  const i3 = args3.findIndex((a, n) => a === '--ro-bind' && args3[n + 2] === SANDBOX_GROK_BIN)
  assert.equal(args3[i3 + 1], spec.grokBinHost,
    '重解析也失败 → 保持原值 fail-open（bwrap 会大声报错，不静默吞）')
  ok('symlink 也死 → 保持原值 fail-open')

  await fs.rm(tmp, { recursive: true, force: true })
}
