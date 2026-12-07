/**
 * H-P1.3 · bwrap OS-level sandbox for user-app grok processes.
 *
 * Why: P1.2 acceptance exposed that cwd/GROK_ALLOWED_ROOTS confinement is not
 * filesystem isolation — a shell-capable grok could `cat` any absolute owner
 * path. bwrap mounts ONLY the user's own tree (+ read-only platform layers),
 * so out-of-sandbox paths are physically absent (No such file), not "denied".
 *
 * Layout inside the sandbox (fixed, engine-agnostic):
 *   /home/agent            user root  (rw)  <- /srv/h-platform/users/<uid>
 *   /home/agent/workspace  task cwd   (rw)
 *   /home/agent/.grok      user grok home: auth.json / sessions / logs / skills (L2)
 *   /shared                platform layer L0 (ro) <- /srv/h-platform/shared
 *   /org                   org layer L1 (ro, only when the user has an org)
 *   /opt/grok/grok         grok binary (ro, static-pie — no dynamic libs)
 *   /opt/node              node runtime (ro)
 *   /usr /etc ...          system dirs (ro; /etc carries resolv.conf + CA certs)
 *
 * NOT mounted => physically unreachable: /home/chuan, owner ~/.grok,
 * bridge checkout, /srv/h-platform/users (parent dir of other users).
 *
 * Env policy: bwrap gets --clearenv + an explicit allowlist. The bridge
 * process env carries FEISHU_CREDENTIAL_SECRET / encrypt keys etc — none of
 * that may leak into a user sandbox.
 *
 * P2 TODO: --share-net still shares the host loopback (user agent could hit
 * host-local ports). Acceptable for P1 closed beta; narrow later via
 * slirp4netns or a proxy-only netns.
 */
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
// SOUL.md 默认样板与用户后台的「恢复默认」共用同一真源，防两边漂移
import { DEFAULT_SOUL } from './profile-files.mjs'

export const SANDBOX_HOME = '/home/agent'
export const SANDBOX_WORKSPACE = path.join(SANDBOX_HOME, 'workspace')
export const SANDBOX_GROK_HOME = path.join(SANDBOX_HOME, '.grok')
export const SANDBOX_GROK_BIN = '/opt/grok/grok'
// H-P1.4: kimi engine (BYOS). kimi is dynamically linked but only against
// /usr libs (ldd verified 2026-07-24) which are already ro-bind mounted.
export const SANDBOX_KIMI_HOME = path.join(SANDBOX_HOME, '.kimi-code')
export const SANDBOX_KIMI_BIN = '/opt/kimi/kimi'
// Phase B: omp（oh-my-pi）通用 runner——承载 apikey 型国产订阅（智谱/MiniMax）。
// 挂整个 ~/.bun（bun 单二进制 + 全局包），spike 实测（2026-07-26）bun 动态依赖
// 全在 /usr，零补挂载；omp 的 ~/.omp 状态落在用户可写树内（HOME=/home/agent）。
export const SANDBOX_OMP_DIR = '/opt/bun'
export const SANDBOX_OMP_BIN = `${SANDBOX_OMP_DIR}/bin/omp`
/** engine 值属于 omp 承载的 provider 集合（与控制面 providers.mjs 对齐）。 */
export function isOmpEngine(engine) {
  return engine === 'zhipu' || engine === 'minimax'
}
/**
 * 执行面唯一的 engine 规范化点。**不许在别处写「kimi 否则 grok」式三元**
 * （test/omp-engine.test.mjs 有全仓扫描钉着）——2026-07-26 真机事故：
 * app-registry 里两个漏网三元把 minimax 吞成 grok，热加载 diff 恒等，
 * 用户切了引擎却仍被 grok 回复，且全程无任何报错。
 */
export function sanitizeEngine(engine) {
  return engine === 'kimi' || engine === 'antigravity' || isOmpEngine(engine) ? engine : 'grok'
}
export const SANDBOX_NODE_DIR = '/opt/node'
export const SANDBOX_SHARED = '/shared'
export const SANDBOX_ORG = '/org'

/**
 * lark-cli 调用审计（2026-07-30）。
 *
 * 由来：Bot 会声称"已更新飞书表格"而实际一次写命令都没发过（实证：某用户 Bot
 * 全天只跑了 `wiki spaces` + `sheets +cells-get` 两条读命令，却回复"已写入 A35
 * 并标红"）。L0 方法论早有"写完回读拿证据"铁律仍被违反 → 平台需要一份**不依赖
 * Bot 自述**的调用事实。
 *
 * 做法：ro-bind 覆盖 lark-cli 的 **Go 二进制**本身（不是 PATH 里的 symlink）——
 * `scripts/run.js` 用 `path.join(__dirname,"..","bin","lark-cli")` 调它，所以连
 * "绕过 PATH 直接调二进制"也会经过 wrapper。真二进制换挂到 SANDBOX_LARK_REAL。
 *
 * wrapper 只记命令结构（域/子命令/flag 名），flag 值一律不记 —— 载荷里可能有
 * 用户的人事数据。wrapper 自身 fail-open：记录失败也照样 exec 真二进制。
 */
export const SANDBOX_LARK_REAL = '/opt/lark-cli-real'
export const SANDBOX_LARK_AUDIT_LOG = '/var/lark-audit'
/** P1 · 平台 hooks 脚本目录（宿主 shared/hooks ro-bind 至此；Stop 验证门等）。 */
export const SANDBOX_PLATFORM_HOOKS = '/opt/h-hooks'
/** 沙箱内 lark-cli Go 二进制的位置（被 wrapper 覆盖的那个路径）。 */
export const SANDBOX_LARK_CLI_BIN = `${SANDBOX_NODE_DIR}/lib/node_modules/@larksuite/cli/bin/lark-cli`

/**
 * 灰度判定：`H_LARK_AUDIT` 为空/`0` → 关；`all`/`1` → 全开；
 * 否则按逗号分隔的 uid 白名单（首发只给 owner）。
 */
export function larkAuditEnabledFor(uid, env = process.env) {
  const raw = String(env.H_LARK_AUDIT || '').trim()
  if (!raw || raw === '0' || raw === 'off') return false
  if (raw === 'all' || raw === '1') return true
  if (!uid) return false
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(uid)
}

export const DEFAULT_BWRAP_BIN = '/usr/bin/bwrap'

/**
 * Build the sandbox spec for a ctx. Owner (or anything not kind==='user')
 * gets null — callers must treat null as "spawn exactly as before".
 *
 * IO-free: binary/node locations come from opts/env with static fallbacks;
 * use resolveSandboxSpec() at startup to realpath-resolve them once.
 *
 * @param {{ kind: string, uid?: string, cwd?: string, allowedRoots?: string[] }} ctx
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   grokBinHost?: string,   // real grok binary on host (not the ~/.grok/bin symlink)
 *   nodeDirHost?: string,
 *   sharedHost?: string,
 *   orgHost?: string|null,
 *   bwrapBin?: string,
 * }} [opts]
 * @returns {object|null}
 */
export function buildSandboxSpec(ctx, opts = {}) {
  if (!ctx || ctx.kind !== 'user') return null
  const env = opts.env || process.env
  const engine = sanitizeEngine(ctx.engine)
  const userRootHost =
    ctx.allowedRoots && ctx.allowedRoots.length
      ? ctx.allowedRoots[0]
      : ctx.cwd
        ? path.dirname(ctx.cwd)
        : null
  if (!userRootHost) {
    throw new Error(`sandbox: user ctx uid=${ctx.uid} has no root path`)
  }
  const home = env.HOME || ''
  const runtime = String(opts.runtime || env.H_USER_SANDBOX_MODE || 'bwrap').trim()
  if (runtime !== 'bwrap' && runtime !== 'native') {
    throw new Error(`sandbox: unsupported runtime ${runtime}`)
  }
  const spec = {
    kind: 'user',
    uid: ctx.uid || null,
    engine,
    runtime,
    // host-side paths
    userRootHost,
    grokHomeHost: path.join(userRootHost, '.grok'),
    kimiHomeHost: path.join(userRootHost, '.kimi-code'),
    cwdHost: ctx.cwd || path.join(userRootHost, 'workspace'),
    grokBinHost:
      opts.grokBinHost ||
      env.SANDBOX_GROK_BIN ||
      path.join(home, '.grok', 'bin', 'grok'),
    kimiBinHost:
      opts.kimiBinHost ||
      env.SANDBOX_KIMI_BIN ||
      path.join(home, '.kimi-code', 'bin', 'kimi'),
    ompDirHost: opts.ompDirHost || env.SANDBOX_OMP_DIR_HOST || path.join(home, '.bun'),
    nodeDirHost:
      opts.nodeDirHost || env.SANDBOX_NODE_DIR || path.join(home, '.local', 'node'),
    sharedHost: opts.sharedHost || env.H_SHARED_ROOT || '/srv/h-platform/shared',
    orgHost: opts.orgHost || null,
    bwrapBin: opts.bwrapBin || env.BWRAP_BIN || DEFAULT_BWRAP_BIN,
    // lark-cli 审计（灰度）：三者缺一即整体降级为不审计（见 resolveSandboxSpec）
    larkAudit: larkAuditEnabledFor(ctx.uid || null, env),
    larkAuditWrapperHost:
      opts.larkAuditWrapperHost ||
      env.H_LARK_AUDIT_WRAPPER ||
      path.join(opts.sharedHost || env.H_SHARED_ROOT || '/srv/h-platform/shared', 'bin', 'lark-cli-audit'),
    larkAuditLogHost:
      opts.larkAuditLogHost ||
      path.join(env.H_LARK_AUDIT_DIR || '/srv/h-platform/audit/lark-cli', `${ctx.uid || 'unknown'}.log`),
    platformHooksHost:
      opts.platformHooksHost ||
      env.H_PLATFORM_HOOKS_DIR ||
      path.join(opts.sharedHost || env.H_SHARED_ROOT || '/srv/h-platform/shared', 'hooks'),
    larkAuditOffset: 0,
    // sandbox-side fixed paths
    home: SANDBOX_HOME,
    cwd: SANDBOX_WORKSPACE,
    grokHome: SANDBOX_GROK_HOME,
    grokBin: SANDBOX_GROK_BIN,
    kimiHome: SANDBOX_KIMI_HOME,
    kimiBin: SANDBOX_KIMI_BIN,
    ompBin: SANDBOX_OMP_BIN,
  }
  if (runtime === 'native') {
    spec.home = spec.userRootHost
    spec.cwd = spec.cwdHost
    spec.grokHome = spec.grokHomeHost
    spec.grokBin = spec.grokBinHost
    spec.kimiHome = spec.kimiHomeHost
    spec.kimiBin = spec.kimiBinHost
    spec.ompBin = path.join(spec.ompDirHost, 'bin', 'omp')
    spec.larkAudit = false
    spec.larkAuditSkipReason = 'native-runtime'
  }
  return spec
}

/**
 * Async variant: realpath-resolves grok binary + node dir once (bwrap binds
 * the resolved target, so a later `grok upgrade` symlink flip cannot silently
 * swap the sandboxed binary mid-flight).
 */
export async function resolveSandboxSpec(ctx, opts = {}) {
  const spec = buildSandboxSpec(ctx, opts)
  if (!spec) return null
  const engineBinKey =
    spec.engine === 'kimi' ? 'kimiBinHost' : isOmpEngine(spec.engine) ? 'ompDirHost' : 'grokBinHost'
  for (const key of [engineBinKey, 'nodeDirHost']) {
    try {
      // 保留 resolve 前的原始路径（通常是 ~/.grok/bin/grok 这类 symlink）：
      // grok 自动更新会删掉旧版本目录，resolve 缓存的真实路径随之变死——
      // bind 前靠这个原始入口重新解析（见 liveBindSource / 2026-08-30 事故）。
      spec[key + 'Source'] = spec[key]
      spec[key] = await fs.realpath(spec[key])
    } catch {
      /* keep unresolved path; bwrap will fail loudly if truly absent */
    }
  }
  if (spec.runtime === 'native') {
    spec.grokBin = spec.grokBinHost
    spec.kimiBin = spec.kimiBinHost
    spec.ompBin = path.join(spec.ompDirHost, 'bin', 'omp')
    return spec
  }
  // H-P1.4: direct-connect engines (kimi) resolve hostnames themselves, but the
  // host /etc/resolv.conf is usually a symlink into /run (systemd-resolved stub)
  // which the sandbox does NOT mount → dangling symlink → DNS dead →
  // APIConnectionError. We can't bind-mount over a dangling symlink on the
  // read-only /etc, so instead we mount the /run dir the symlink points into,
  // making the EXISTING symlink resolve (the stub @127.0.0.53 is reachable via
  // --share-net). grok is unaffected (dials the proxy by IP; no DNS).
  spec.resolvRunDir = await detectResolvRunDir()
  // lark-cli 审计的**降级门**：wrapper / 真二进制 / 日志文件三者缺一即整体关掉。
  // 这条是 R1（"wrapper 挂坏 → 全平台 lark-cli 中断"）的主防线：
  // 宁可不审计，也绝不让 bwrap 因为挂载源不存在而拒绝启动（那会连带所有任务）。
  if (spec.larkAudit) {
    spec.larkCliRealHost = path.join(
      spec.nodeDirHost,
      'lib/node_modules/@larksuite/cli/bin/lark-cli',
    )
    // 审计日志是 `--bind` 的挂载源，**必须先存在**——bwrap 不会替你建，缺了就
    // 直接撞下面的降级门。而平台从来没有创建它的地方（2026-07-31 实测：10 个租户
    // 只有 2 个有日志文件，那两个还是人工 touch 出来的）。于是把 H_LARK_AUDIT 开到
    // all **对另外 8 个等于没开，且零报错** —— 又一例"改了共享层但没到达租户"。
    // 补建失败（权限/只读盘）时什么都不做，交给降级门，绝不让 bwrap 起不来。
    try {
      await fs.mkdir(path.dirname(spec.larkAuditLogHost), { recursive: true })
      const fh = await fs.open(spec.larkAuditLogHost, 'a')
      await fh.close()
    } catch {
      /* 交给下面的降级门 */
    }
    const needed = [spec.larkAuditWrapperHost, spec.larkCliRealHost, spec.larkAuditLogHost]
    for (const p of needed) {
      try {
        await fs.access(p)
      } catch {
        spec.larkAudit = false
        spec.larkAuditSkipReason = `missing:${path.basename(p)}`
        break
      }
    }
    // P1 · Stop 验证门的「本任务起点」偏移：spawn 前采一次日志大小注入 env，
    // hook 在收尾时读 offset 之后的增量=本 CLI 进程生命周期内的全部调用。
    if (spec.larkAudit) {
      try {
        spec.larkAuditOffset = (await fs.stat(spec.larkAuditLogHost)).size
      } catch {
        spec.larkAuditOffset = 0
      }
    }
  }
  return spec
}

/**
 * If /etc/resolv.conf is a symlink into a /run subdir, return that subdir to
 * ro-bind (so the symlink resolves inside the sandbox). Returns null when
 * resolv.conf is a plain file (already exposed by the /etc mount).
 */
async function detectResolvRunDir() {
  try {
    const st = await fs.lstat('/etc/resolv.conf')
    if (!st.isSymbolicLink()) return null
    const target = await fs.readlink('/etc/resolv.conf')
    const abs = path.resolve('/etc', target) // resolve ../run/... against /etc
    if (abs.startsWith('/run/')) return path.dirname(abs)
  } catch {
    /* no resolv.conf / not readable */
  }
  return null
}

/** Map a host path into the sandbox view (user root prefix -> /home/agent). */
export function toSandboxPath(spec, hostPath) {
  if (!spec || !hostPath) return hostPath
  const root = spec.userRootHost.endsWith('/')
    ? spec.userRootHost.slice(0, -1)
    : spec.userRootHost
  if (hostPath === root) return spec.home
  if (hostPath.startsWith(root + '/')) {
    return spec.home + hostPath.slice(root.length)
  }
  return hostPath
}

/**
 * Environment that the sandboxed grok sees. Strict allowlist — never spread
 * the bridge process env in here.
 * @param {object} spec
 * @param {{ baseEnv?: NodeJS.ProcessEnv, extraEnv?: Record<string,string> }} [opts]
 */
export function buildSandboxEnv(spec, opts = {}) {
  const base = opts.baseEnv || process.env
  const extra = opts.extraEnv || {}
  const isKimi = spec.engine === 'kimi'
  const isOmp = isOmpEngine(spec.engine)
  const nodeBin = spec.runtime === 'native' ? path.join(spec.nodeDirHost, 'bin') : `${SANDBOX_NODE_DIR}/bin`
  const ompBin = spec.runtime === 'native' ? path.join(spec.ompDirHost, 'bin') : `${SANDBOX_OMP_DIR}/bin`
  const env = {
    HOME: spec.home,
    // omp 的 CLI 入口 shebang 是 `#!/usr/bin/env bun` —— bun 必须能从 PATH 找到
    PATH: `${isOmp ? `${ompBin}:` : ''}${nodeBin}:/usr/bin:/usr/sbin:/bin:/sbin`,
    TERM: base.TERM || 'xterm-256color',
    LANG: base.LANG || 'C.UTF-8',
    CI: '1',
  }
  if (isOmp) {
    // 国产订阅端点在境内（open.bigmodel.cn / api.minimaxi.com），与 kimi 同款
    // 直连姿态：不注入任何 proxy env。API key 不在这里——runner 每次 spawn
    // 经 --args FD 注入（见 buildSecretArgsPayload），env 快照里永远没有它。
    env.NO_PROXY = '*'
    env.no_proxy = '*'
  } else if (isKimi) {
    // H-P1.4 kimi = DIRECT connect (川哥拍板：kimi 不走 xray)。
    // 刻意不注入任何 proxy env → kimi 直连 api.kimi.com。KIMI_CODE_HOME 落在
    // 用户可写树内（config.toml + credentials + sessions 都在这）。
    env.KIMI_CODE_HOME = spec.kimiHome
    env.NO_PROXY = '*'
    env.no_proxy = '*'
  } else {
    env.GROK_HEADLESS = '1'
    // proxy trio passes through so grok can reach xAI via the host xray;
    // NO_PROXY keeps Feishu domains direct (values come from the bridge .env).
    const proxyKeys = [
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'ALL_PROXY',
      'NO_PROXY',
      'http_proxy',
      'https_proxy',
      'all_proxy',
      'no_proxy',
    ]
    for (const k of proxyKeys) {
      const v = base[k] || base[k.toUpperCase()] || base[k.toLowerCase()]
      if (v) env[k] = v
    }
    if (!env.NO_PROXY) env.NO_PROXY = 'localhost,127.0.0.1'
    if (!env.no_proxy) env.no_proxy = env.NO_PROXY
  }
  // extraEnv (e.g. BRIDGE_ENGINE, GROK_ALLOWED_ROOTS) — path-like values are
  // remapped to the sandbox view so they stay meaningful inside.
  for (const [k, v] of Object.entries(extra)) {
    if (v == null) continue
    if (k === 'GROK_ALLOWED_ROOTS') {
      env[k] = String(v)
        .split(':')
        .filter(Boolean)
        .map((p) => toSandboxPath(spec, p))
        .join(':')
    } else {
      env[k] = String(v)
    }
  }
  return env
}

/**
 * Full bwrap argv (WITHOUT the trailing program). Runner spawns:
 *   spawn(spec.bwrapBin, [...buildBwrapArgs(spec, {env}), spec.grokBin, ...grokArgs])
 *
 * Accepts a ctx too (convenience for tests): owner ctx -> null.
 *
 * @param {object|null} specOrCtx  spec from buildSandboxSpec(), or a raw ctx
 * @param {{ env?: Record<string,string> }} [opts]  env = sandbox env map
 * @returns {string[]|null}
 */
/**
 * bind 源活性校验（2026-08-30 事故回归）。
 *
 * resolveSandboxSpec 在 app 启动时把引擎二进制 realpath 一次并缓存——设计意图
 * 是防任务中途 `grok upgrade` 翻转 symlink 静默换二进制。但 grok 自动更新会
 * **删掉旧版本文件**（保留最近两版）：进程活得比版本久时，缓存路径变成死路径，
 * 每个租户任务 `bwrap: Can't find source path` 直接 exit 1，且不重启不自愈。
 *
 * 语义：缓存仍在 → 原样用（零成本，保持原设计）；缓存已死 → 沿保留的原始
 * symlink 重新解析（拿到当前版本，等价于「这个任务启动时才 resolve」）；
 * 重解析也失败 → 返回原值 fail-open，让 bwrap 大声报错——绝不静默换路径。
 */
function liveBindSource(resolved, source, log) {
  if (!resolved) return resolved
  try {
    fsSync.accessSync(resolved)
    return resolved
  } catch {}
  try {
    const fresh = fsSync.realpathSync(source || resolved)
    if (log) log('sandbox bind source refreshed', `${resolved} → ${fresh}`)
    return fresh
  } catch {
    return resolved
  }
}

export function buildBwrapArgs(specOrCtx, opts = {}) {
  let spec = specOrCtx
  if (spec && spec.grokBin === undefined) {
    // raw ctx passed — build a spec (owner => null)
    spec = buildSandboxSpec(spec, opts)
  }
  if (!spec) return null
  if (spec.runtime === 'native') {
    throw new Error('buildBwrapArgs called for native sandbox runtime')
  }
  const args = [
    // system layer, read-only
    '--ro-bind', '/usr', '/usr',
    '--symlink', 'usr/bin', '/bin',
    '--symlink', 'usr/lib', '/lib',
    '--symlink', 'usr/lib64', '/lib64',
    '--symlink', 'usr/sbin', '/sbin',
    '--ro-bind', '/etc', '/etc',
    // node runtime, read-only
    '--ro-bind', liveBindSource(spec.nodeDirHost, spec.nodeDirHostSource, opts.log), SANDBOX_NODE_DIR,
  ]
  // Mount the /run dir that /etc/resolv.conf symlinks into, so DNS works for
  // direct-connect engines (see resolveSandboxSpec). Skipped when resolv.conf
  // is a plain file (already covered by the /etc ro-bind).
  if (spec.resolvRunDir) {
    args.push('--ro-bind-try', spec.resolvRunDir, spec.resolvRunDir)
  }
  // engine binary, read-only (only the selected engine is mounted)
  if (spec.engine === 'kimi') {
    args.push('--ro-bind', liveBindSource(spec.kimiBinHost, spec.kimiBinHostSource, opts.log), SANDBOX_KIMI_BIN)
  } else if (isOmpEngine(spec.engine)) {
    // 挂整个 .bun：bun 二进制 + omp 全局包（bin/omp 是相对 symlink，整目录
    // 挂载后在沙箱内自然解析）。别的引擎二进制一概不挂。
    args.push('--ro-bind', liveBindSource(spec.ompDirHost, spec.ompDirHostSource, opts.log), SANDBOX_OMP_DIR)
  } else {
    let source = spec.grokBinHostSource || spec.grokBinHost
    try { source = fsSync.realpathSync(source) } catch {}
    args.push('--ro-bind', source, SANDBOX_GROK_BIN)
  }
  args.push(
    // user tree, the ONLY writable persistent mount
    '--bind', spec.userRootHost, spec.home,
    // platform layer L0, read-only
    '--ro-bind', spec.sharedHost, SANDBOX_SHARED,
  )
  // lark-cli 审计：必须排在 nodeDirHost 的 ro-bind **之后**（bwrap 按顺序应用，
  // 后挂覆盖先挂），否则整目录挂载会把 wrapper 盖回去。
  // 只 bind 日志**文件本身**而非目录 —— bind-mount 的文件内核禁止 unlink，
  // 沙箱内的 Bot 删不掉它（truncate 仍可能，靠 host 侧 nonce 行检测，见 lark-audit.mjs）。
  if (spec.larkAudit && spec.larkCliRealHost) {
    args.push(
      '--ro-bind', spec.larkCliRealHost, SANDBOX_LARK_REAL,
      '--ro-bind', spec.larkAuditWrapperHost, SANDBOX_LARK_CLI_BIN,
      '--bind', spec.larkAuditLogHost, SANDBOX_LARK_AUDIT_LOG,
    )
  }
  // P1 · 平台 hooks 脚本（Stop 验证门）。try：目录未建时跳过不崩，
  // ~/.grok/hooks/h-verify.json 引用的脚本不存在 → grok hook 失败 fail-open。
  if (spec.platformHooksHost) {
    args.push('--ro-bind-try', spec.platformHooksHost, SANDBOX_PLATFORM_HOOKS)
  }
  if (spec.orgHost) {
    // ro-bind-try：org 目录尚未建（admin 未配 org skills）时跳过，不崩；
    // config.toml 的 /org/skills path 指向空/不存在，grok 忽略即可。
    args.push('--ro-bind-try', spec.orgHost, SANDBOX_ORG)
  }
  args.push(
    '--tmpfs', '/tmp',
    '--proc', '/proc',
    '--dev', '/dev',
    '--unshare-all',
    '--share-net',
    '--die-with-parent',
    '--clearenv',
  )
  const env = opts.env || {}
  for (const [k, v] of Object.entries(env)) {
    if (v == null) continue
    args.push('--setenv', k, String(v))
  }
  // 审计 wrapper 要读的三个变量。必须在 `--clearenv` 之后 push，否则会被清掉。
  // 值都是沙箱内的固定路径与 uid，无敏感载荷，走 argv 无泄露风险（对比 XAI_API_KEY
  // 必须走 --args FD，见下方 sensitiveSetenvPayload 的说明）。
  if (spec.larkAudit && spec.larkCliRealHost) {
    args.push(
      '--setenv', 'H_AUDIT_UID', String(spec.uid || 'unknown'),
      '--setenv', 'H_LARK_REAL', SANDBOX_LARK_REAL,
      '--setenv', 'H_LARK_AUDIT_LOG', SANDBOX_LARK_AUDIT_LOG,
      // Stop 验证门读增量的起点（本任务 spawn 前的日志字节数）
      '--setenv', 'H_AUDIT_OFFSET', String(spec.larkAuditOffset || 0),
    )
  }
  args.push('--chdir', spec.cwd)
  return args
}

/**
 * 敏感 setenv 的载荷（bwrap `--args FD` 用，NUL 分隔）。
 *
 * **为什么不能走 argv**：`--setenv XAI_API_KEY <token>` 会让 token 明文出现在
 * bwrap 进程的命令行里，`/proc/<pid>/cmdline` 对本机任何用户可读 —— 一条 `ps`
 * 就抄走了用户的订阅令牌（2026-07-26 排查别的问题时撞见，A/B 实测：旧法 ps 里
 * 命中 2 行，新法 0 行，沙箱内注入效果完全一致）。
 *
 * bwrap 0.11.1 起 `--args FD` 从文件描述符读 NUL 分隔的参数，正是为这种场景。
 * 空载荷也合法（bwrap 读到 EOF 就当没有额外参数），所以调用方可以无条件挂 fd。
 *
 * @param {Record<string,string>} secrets
 * @returns {Buffer} 可能是空 Buffer —— 仍然要写并 end()，否则 bwrap 读 fd 会阻塞
 */
export function buildSecretArgsPayload(secrets = {}) {
  const parts = []
  for (const [k, v] of Object.entries(secrets)) {
    if (v == null || v === '') continue
    parts.push('--setenv', k, String(v))
  }
  return Buffer.from(parts.length ? `${parts.join('\0')}\0` : '')
}

/** 传敏感 setenv 的 fd 号。node spawn 的 stdio 数组下标即子进程 fd 号。 */
export const SECRET_ARGS_FD = 3

/**
 * 租户 grok 主模型的平台默认值（P0b，2026-08-03）。
 * ⚠️ 历史教训：模板曾写死 `grok-code-fast-1`，该模型从 API 池下架后 grok CLI
 * **静默 fallback 到池子第一个**——实测四个租户 6/22/29/70 次任务全跑在
 * `grok-4.20-0309-non-reasoning`（非推理档），而 owner 走订阅通道跑 grok-4.5。
 * 「租户和 owner 差距大」的主根因。默认值必须是当前 API 池里真实存在的型号，
 * 且配套 ensureGrokModelPin 每任务校验存在性，绝不允许再静默 fallback。
 */
// 2026-09-22：平台默认 grok-4.6 → grok-4.7（xAI 9-21 发布，价同 4.6；订阅池与端点网关池均已出现；
// 川哥拍板）。生产真值在 dev198 两份 unit drop-in `model-default.conf` 的 Environment 里
// （静态 import 早于 loadEnvFile，.env 不生效），这里只是兜底。池校验仍在：租户 models_cache
// 还没刷出 4.7 的，钉定跳过、保持 4.6，下一任务刷新池后再钉。
export const DEFAULT_GROK_MODEL = process.env.H_GROK_MODEL_DEFAULT || 'grok-4.7'

const USER_GROK_CONFIG_TEMPLATE = `# Auto-generated by feishu-grok-bridge (H-P1.3 sandbox). Paths are SANDBOX paths.
[cli]
installer = "internal"
auto_update = false

[ui]
permission_mode = "always-approve"
yolo = false

[models]
default = "${DEFAULT_GROK_MODEL}"

[memory]
# H-P3.5（2026-07-25）：写侧管线——grok 原生自动捕获（dream + 会话归档）。
# 产物 .grok/memory/*.md 由桥接 memory-sync.mjs 过隐私卡口后同步进该用户的
# ai-memory 实例；检索走 MCP memory_query（grok 自带检索腿中文已实测废）。
enabled = true

[skills]
# L2 (user) first, then L0 (platform shared). L1 (/org) is appended when the
# user belongs to an org. TODO(P1.x): verify grok's precedence for same-named
# skills across paths entries (assumed: earlier entry wins => L2 overrides L0;
# 2026-07-24 smoke observed once: shadow-test resolved to the L2 copy —
# single-run LLM observation, not protocol evidence). Keep the
# scripts/sandbox-smoke.mjs shadow probe until confirmed, before real users.
paths = [
    "${SANDBOX_GROK_HOME}/skills",
    "${SANDBOX_SHARED}/skills",
]
ignore = []
disabled = []
server_skill_dirs = []
bundled_skill_dirs = []
`

/**
 * Ensure the user's .grok scaffold exists on the host side:
 * .grok/{sessions,logs,skills} + a minimal config.toml (sandbox paths, no MCP,
 * no owner tokens, auto_update off). auth.json is NOT created here — BYOS
 * credentials arrive via the P1.4 flow; grok fails loudly ("not signed in")
 * until then, which is the desired signal.
 * Never overwrites an existing config.toml.
 */
export async function ensureUserGrokScaffold(spec, opts = {}) {
  const log = opts.log || (() => {})
  const grokHome = spec.grokHomeHost
  for (const d of ['sessions', 'logs', 'skills']) {
    await fs.mkdir(path.join(grokHome, d), { recursive: true })
  }
  const cfgPath = path.join(grokHome, 'config.toml')
  try {
    await fs.access(cfgPath)
  } catch {
    let cfg = USER_GROK_CONFIG_TEMPLATE
    if (spec.orgHost) {
      cfg = cfg.replace(
        `"${SANDBOX_SHARED}/skills",\n]`,
        `"${SANDBOX_SHARED}/skills",\n    "${SANDBOX_ORG}/skills",\n]`,
      )
    }
    if (spec.runtime === 'native') {
      cfg = cfg
        .replaceAll(SANDBOX_GROK_HOME, spec.grokHomeHost)
        .replaceAll(SANDBOX_SHARED, spec.sharedHost)
      if (spec.orgHost) cfg = cfg.replaceAll(SANDBOX_ORG, spec.orgHost)
    }
    await fs.writeFile(cfgPath, cfg, { mode: 0o600 })
    log('sandbox scaffold', `wrote ${cfgPath}`)
  }
  // H-P0 人格：SOUL.md 模板（用户在后台编辑，或直接让助手改；缺省中性人格）。
  // 放 userRoot（沙箱内 /home/agent/SOUL.md，rw）。已存在则绝不覆盖。
  const soulPath = path.join(spec.userRootHost, 'SOUL.md')
  try {
    await fs.access(soulPath)
  } catch {
    await fs.writeFile(soulPath, DEFAULT_SOUL, { mode: 0o600 })
    log('sandbox scaffold', `wrote ${soulPath}`)
  }
}

/**
 * H-P3.5 · 存量用户迁移：把已存在 config.toml 里的 `[memory] enabled = false`
 * 翻成 true（scaffold 对既有配置从不覆盖，所以模板改了存量吃不到）。
 * 只做这一个定点替换，幂等；用户手改过的其余内容一概不动。
 */
export async function ensureGrokMemoryEnabled(spec, opts = {}) {
  const log = opts.log || (() => {})
  const cfgPath = path.join(spec.grokHomeHost, 'config.toml')
  let cur
  try {
    cur = await fs.readFile(cfgPath, 'utf8')
  } catch {
    return { changed: false }
  }
  const next = cur.replace(/(\[memory\][^\[]*?\benabled\s*=\s*)false/, '$1true')
  if (next === cur) return { changed: false }
  await fs.writeFile(cfgPath, next, { mode: 0o600 })
  log('sandbox memory enabled', `uid=${spec.uid || '?'}`)
  return { changed: true }
}

// 托管块标记：注入/更新只动这两行之间，用户手改配置的其余部分永不被覆盖。
const MEM_BEGIN = '# >>> h-platform ai-memory (managed, do not edit) >>>'
const MEM_END = '# <<< h-platform ai-memory <<<'

/**
 * H-P3.1 · 把该用户**专属的** ai-memory 实例挂成沙箱内的 MCP server。
 *
 * 为什么是「每用户一实例」而不是一个实例多用户（2026-07-25 阶段 0 实测）：
 *   ai-memory 的多用户是**归属标注**不是隔离边界——新建用户的 token 实测能
 *   `GET /api/v1/projects` 读到全部 project、能 search 到 owner 的私有内容。
 *   所以隔离落到进程 + data-dir：每人一个端口、一份 DB、一个 token。
 *   实测跨实例双向 401，各自库互不可见。
 *
 * token 会落进用户自己的 config.toml（沙箱内可读）——**这是它自己的 token，
 * 本就该它持有**；真正的隔离在于它拿不到别人的 token，且 data-dir 在沙箱挂载
 * 之外（/srv/h-platform/memory/<uid>，不是 users/<uid>），碰不到 SQLite 本身。
 *
 * 幂等：整块用标记包住，重复调用只替换块内。
 */
export async function ensureUserMemoryMcp(spec, { port, token, log = () => {} } = {}) {
  if (!port || !token) return false
  const cfgPath = path.join(spec.grokHomeHost, 'config.toml')
  let cur = ''
  try {
    cur = await fs.readFile(cfgPath, 'utf8')
  } catch {
    return false // scaffold 还没建，等下一轮
  }
  const block = [
    MEM_BEGIN,
    '[mcp_servers.ai-memory]',
    `url = "http://127.0.0.1:${port}/mcp"`,
    'enabled = true',
    '',
    '[mcp_servers.ai-memory.headers]',
    `Authorization = "Bearer ${token}"`,
    MEM_END,
  ].join('\n')

  const i = cur.indexOf(MEM_BEGIN)
  const j = cur.indexOf(MEM_END)
  let next
  if (i >= 0 && j > i) {
    next = cur.slice(0, i) + block + cur.slice(j + MEM_END.length)
  } else {
    next = `${cur.replace(/\s*$/, '')}\n\n${block}\n`
  }
  if (next === cur) return false
  await fs.writeFile(cfgPath, next, { mode: 0o600 })
  log('memory mcp', `uid=${spec.uid || '?'} port=${port} → ${cfgPath}`)
  return true
}

/**
 * P1 · 把平台 Stop 验证门下发为该用户的 grok 全局 hook（幂等）。
 *
 * 落点 `<grokHomeHost>/hooks/h-verify.json`——grok 的全局 hooks 目录，
 * always trusted 无需 folder-trust（见 CLI docs 10-hooks.md Hook Locations）。
 * 脚本本体在共享目录（ro-bind 到 SANDBOX_PLATFORM_HOOKS），沙箱内只读，
 * Bot 改不了判定逻辑；用户侧这份 JSON 只是引用。
 *
 * 幂等：内容一致不重写。失败只 log 不抛——hook 缺失 = 回到无验证门的旧行为，
 * 不能阻断任务主链（与 wrapper/stop-verify 的 fail-open 同律）。
 */
export async function ensureUserGrokHooks(spec, { log = () => {} } = {}) {
  if (!spec?.grokHomeHost) return false
  const dir = path.join(spec.grokHomeHost, 'hooks')
  const file = path.join(dir, 'h-verify.json')
  const payload = `${JSON.stringify(
    {
      hooks: {
        Stop: [
          {
            matcher: '',
            hooks: [
              {
                type: 'command',
                command: `${SANDBOX_NODE_DIR}/bin/node ${SANDBOX_PLATFORM_HOOKS}/stop-verify.mjs`,
                timeout: 30,
              },
            ],
          },
        ],
      },
    },
    null,
    2,
  )}\n`
  try {
    let cur = ''
    try {
      cur = await fs.readFile(file, 'utf8')
    } catch {
      /* 不存在 → 写 */
    }
    if (cur === payload) return false
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(file, payload, { mode: 0o600 })
    log('grok hooks', `uid=${spec.uid || '?'} → ${file}`)
    return true
  } catch (e) {
    log('grok hooks ensure fail', String(e?.message || e).slice(0, 120))
    return false
  }
}

/**
 * P2a（契约 2026-08-03.5）· lark-cli 身份策略钉死：strict-mode=user。
 *
 * 为什么：租户 config.json 里有 appSecret，`--as bot`（tenant token）在沙箱内
 * 真实可用，而 defaultAs 默认 auto——用户 token 失效/缺权时存在静默降级为
 * bot 身份的通道。川哥拍板「飞书操作必须使用用户自己的权限」，这里是配置层
 * 的钉子；wrapper（ops/lark-cli-audit）拦 `--as bot` 与策略改回，是执行层的
 * 另一半。2026-08-03 真机验证：strict 下 auth scopes/status 探测、默认身份读
 * 全部正常，显式 --as bot 干净拒绝。
 *
 * 实现纪律：判断读 config.json（只读），**写必须走 CLI**（bypass_app_write_path
 * 教训——直改数据文件会丢隐形副作用）。每任务调用一次，配置漂移自愈。
 * fail-open：任何失败只 log，不阻断任务主链。
 */
export async function ensureLarkStrictMode(spec, { log = () => {}, run = null } = {}) {
  if (!spec?.userRootHost) return false
  const cfgPath = path.join(spec.userRootHost, '.lark-cli', 'config.json')
  let cfgRaw
  try {
    cfgRaw = await fs.readFile(cfgPath, 'utf8')
  } catch {
    return false // 还没绑定 lark-cli —— 没有可钉的
  }
  try {
    if (JSON.parse(cfgRaw)?.strictMode === 'user') return true
  } catch {
    /* config 解析不了也交给 CLI 处理 */
  }
  const cliBin =
    process.env.LARK_CLI_BIN ||
    path.join(process.env.HOME || '/home/chuan', '.local', 'node', 'bin', 'lark-cli')
  const doRun =
    run ||
    ((bin, args, env) =>
      new Promise((resolve, reject) => {
        const child = spawn(bin, args, { env, stdio: ['ignore', 'ignore', 'pipe'] })
        let stderr = ''
        child.stderr.on('data', (d) => {
          stderr += d
        })
        child.on('error', reject)
        child.on('close', (code) =>
          code === 0 ? resolve() : reject(new Error(`exit ${code}: ${stderr.slice(-160)}`)),
        )
        setTimeout(() => child.kill('SIGKILL'), 15_000).unref?.()
      }))
  try {
    await doRun(cliBin, ['config', 'strict-mode', 'user', '--global'], {
      HOME: spec.userRootHost,
      PATH: `${path.dirname(cliBin)}:/usr/bin:/bin`,
      LANG: 'C.UTF-8',
      LARK_CLI_NO_PROXY: '1',
    })
    log('lark strict-mode pinned', `uid=${spec.uid || '?'} → user`)
    return true
  } catch (e) {
    log('lark strict-mode ensure fail', `uid=${spec.uid || '?'}`, String(e?.message || e).slice(0, 120))
    return false
  }
}

/**
 * P0b（契约 2026-08-03.7）· 租户 grok 主模型钉死（每任务自愈 + 池校验）。
 *
 * 背景见 DEFAULT_GROK_MODEL 注释：钉死一个下架模型 = CLI 静默 fallback 到
 * 非推理档，全租户智力降级且平台零观测。所以这里的规则是：
 * - desired = 用户在平台自选的模型（registry 下发），缺省平台默认。
 * - **写之前查池**（models_cache.json，CLI 每次任务自己刷新的真值）：
 *   desired 不在池 → 回退平台默认；默认也不在池 → 不改写 + 告警——宁可保持
 *   现状等人来看，绝不再造一个「钉了个不存在的名字」的静默故障。
 *   池文件缺失/坏（首次任务）→ 跳过校验直接钉，下一任务缓存生成后自然补校。
 * - 幂等短路：目标行已一致则不写盘。
 * - fail-open：任何异常只 log；返回值给调用方挂到 sandbox 供 trace 记录。
 * @returns {Promise<{pinned: string|null, changed: boolean, reason?: string}>}
 */
/** 平台托管块的哨兵。改这两行会让存量块认不出来、变成永久垃圾，别动。 */
const CW_BLOCK_BEGIN = '# >>> h-platform managed: endpoint context window'
const CW_BLOCK_END = '# <<< h-platform managed'

/**
 * 剜掉与目标同名、但落在**哨兵块之外**的 `[model."<id>"]` 段。
 *
 * 为什么非有不可：下面那段「先剜旧块」只认哨兵，对**不带哨兵的同名段完全看不见**。
 * 于是追加的托管块和它撞成 TOML 重复表，grok 从此每次启动都
 * `Failed to load config: TOML parse error ... duplicate key` 直接 exit 1——
 * 不是某个功能坏了，是这个 grok home 整个报废。
 *
 * 2026-08-15 owner 真机事故：8/9 排障 env_key 假设时手工往 `~/.grok/config.toml`
 * 加过两段无哨兵的 `[model."grok-4.5"]` / `[model."grok-4.6"]`，10 分钟后把修复
 * 固化进本函数（e46f3cc），**手工那份忘了撤**。它潜伏了 6 天没发作——因为 owner
 * 一直走 device 模式，调用方的 `if (xaiBaseUrl)` 压根不进来。当天 owner 绑上
 * 自定义端点，第一个任务写下托管块，owner Bot 当场全挂。
 *
 * 语义：托管块是平台对**该模型**的唯一真源，同名手写段一律让路。只删同名那个——
 * 用户为别的模型手写的段不碰（它们与本次写入不相撞；真轮到它们时这里同样让路，
 * 自愈）。所以「今天没撞」不等于安全：owner 那段 grok-4.5 今天纯属没被选中，
 * 换个模型就是同一颗雷。
 *
 * ⚠️ 必须在剜完哨兵块**之后**调用：那之后文件里剩下的同名段，按定义都在哨兵外。
 */
function stripForeignModelTable(text, id) {
  const target = `[model."${id}"]`
  const lines = text.split('\n')
  const out = []
  let removed = 0
  for (let i = 0; i < lines.length; i += 1) {
    // 模型名白名单（下面的 MODEL_ID_RE 同款）已排除 `#`，剥行尾注释不会误伤 key
    if (lines[i].replace(/#.*$/, '').trim() !== target) {
      out.push(lines[i])
      continue
    }
    removed += 1
    // 连同该段的键值行一起吃掉，吃到下一个 table 头为止
    i += 1
    while (i < lines.length && !/^\s*\[/.test(lines[i])) i += 1
    i -= 1
  }
  return { text: out.join('\n'), removed }
}

/**
 * 自定义端点模式下，把用户填的上下文窗口写成 grok 的 `[model."<id>"]` 覆盖块
 * （v1.50.1）。
 *
 * 为什么非写不可：网关的 `/models` 不返回窗口大小，而 grok 在 custom endpoint
 * 模式下会**跳过内置模型表**（`resolve_model_list` 源码实证），拿不到真值就用
 * 兜底常量 `DEFAULT_CONTEXT_WINDOW = 256_000`。grok-4.5 实际 500k —— 差的这一半
 * 不报错，只让自动压缩提前一半触发，用户只会觉得「它怎么老忘事」。
 *
 * 合并语义已对源码确认：`resolve_model_list` 里 `let base = resolved.shift_remove(key)`
 * 把 prefetched 那条取出来当底，再 `effective.apply(key, base, ...)` 覆盖上去；
 * 而 `apply` 对 context_window 是 `if let Some(cw) = self.context_window { ... }`
 * ——只在提供时才改。所以这里**只写 context_window 一个字段**是安全的，
 * `model` / `base_url` 会从网关那条继承，不用我们重复。
 *
 * ⚠️ **绝不能顺手写 `[endpoints]`**：`EndpointsConfig::from_config_value` 是把
 * config 的 `[endpoints]` 覆盖到 env 之上的，写了就把 runner 注入的
 * `GROK_MODELS_BASE_URL` 废掉，整个自定义端点静默退回官方端点。
 *
 * 幂等：每次先按哨兵剜掉旧块再追加，所以反复调用不会堆积，也不会碰用户
 * 在同一个文件里手写的其它段。
 */
export async function ensureGrokEndpointModelConfig(
  spec,
  { model = '', contextWindow = 0, log = () => {} } = {},
) {
  try {
    const grokHome = spec?.grokHomeHost
    if (!grokHome) return { wrote: false, reason: 'no-grok-home' }
    const cfgPath = path.join(grokHome, 'config.toml')
    let cfg
    try {
      cfg = await fs.readFile(cfgPath, 'utf8')
    } catch {
      return { wrote: false, reason: 'no-config' }
    }
    // 先剜旧块（不管这次写不写，残留的旧值比没有更危险——用户清空了窗口设置，
    // 结果磁盘上还钉着上一次的数字）
    const begin = cfg.indexOf(CW_BLOCK_BEGIN)
    let next = cfg
    if (begin >= 0) {
      const endIdx = cfg.indexOf(CW_BLOCK_END, begin)
      const cut = endIdx >= 0 ? endIdx + CW_BLOCK_END.length : cfg.length
      next = (cfg.slice(0, begin) + cfg.slice(cut)).replace(/\n{3,}/g, '\n\n')
    }
    const cw = Number(contextWindow) || 0
    const id = String(model || '').trim()
    // 只有两者齐备且模型名形状合法才写。
    //
    // ⚠️ 这里**白名单校验、不做转义**。第一版只转义了 `"` 和 `\`，被自己的测试
    // 当场撬开：模型名里塞一个换行 + `[endpoints]` 就能凭空造出一个真的
    // `[endpoints]` 段——而那一段恰好能覆盖掉注入的 GROK_MODELS_BASE_URL，
    // 把整个自定义端点静默退回官方端点。转义要穷举所有能越狱的字符（引号、
    // 反斜杠、换行、回车…），漏一个就前功尽弃；白名单只需要说清「什么是合法的」。
    // 形状与控制面 discoverEndpointModels 的 MODEL_ID_RE 一致。
    const idOk = /^[A-Za-z0-9][A-Za-z0-9._\-/:]{0,79}$/.test(id)
    if (id && !idOk) {
      log('grok endpoint cw skip', `uid=${spec.uid || '?'}`, `模型名形状不合法，拒绝写入`)
    }
    if (idOk) {
      // 让路：同名的手写段会和下面追加的托管块撞成 TOML 重复表，整个 grok home
      // 报废（见 stripForeignModelTable 注释里的 2026-08-15 事故）。
      const stripped = stripForeignModelTable(next, id)
      if (stripped.removed > 0) {
        next = stripped.text.replace(/\n{3,}/g, '\n\n')
        log(
          'grok endpoint cw 剜掉手写同名段',
          `uid=${spec.uid || '?'}`,
          `[model."${id}"] ×${stripped.removed} —— 与托管块同名会撞成 TOML 重复表`,
        )
      }
      // TOML 里带点的键必须加引号（`grok-4.5` 不引会被解析成嵌套表 model.grok.4.5）
      //
      // v1.51.0 · `env_key` 必须写，且模型合法就写（不再要求 cw>0）：
      // grok 的**每请求**鉴权序是 per-model api_key/env_key > session(auth.json)
      // > 全局 XAI_API_KEY（官方 docs/user-guide/02-authentication.md §Auth
      // Precedence）。没有这一行时，本机若存在 auth.json（owner 就是），
      // session token 会压过注入的 XAI_API_KEY——grok 拿 SuperGrok token 去打
      // 用户网关，401 ×N 后报「Auth recovery succeeded but ... rejected」。
      // 租户沙箱恰好没有 auth.json 才一直没暴露（2026-08-09 owner 真机抓到）。
      // env_key 指向环境变量名，key 本身仍不落盘。
      const cwLine = cw > 0 ? `\ncontext_window = ${cw}` : ''
      next = `${next.trimEnd()}\n\n${CW_BLOCK_BEGIN}\n[model."${id}"]\nenv_key = "XAI_API_KEY"${cwLine}\n${CW_BLOCK_END}\n`
    }
    if (next === cfg) return { wrote: false, reason: 'unchanged' }
    await fs.writeFile(cfgPath, next, { mode: 0o600 })
    log(
      'grok endpoint context window',
      `uid=${spec.uid || '?'}`,
      idOk ? `${id} → env_key + cw=${cw || '(引擎默认)'}` : '已清除覆盖（回引擎默认）',
    )
    return { wrote: true, model: id, contextWindow: cw }
  } catch (err) {
    log('grok endpoint cw fail', `uid=${spec?.uid || '?'}`, String(err?.message || err).slice(0, 120))
    return { wrote: false, reason: 'error' }
  }
}

export async function ensureGrokModelPin(spec, { desired = null, log = () => {} } = {}) {
  try {
    const grokHome = spec?.grokHomeHost
    if (!grokHome) return { pinned: null, changed: false, reason: 'no-grok-home' }
    if (spec?.engine && spec.engine !== 'grok') return { pinned: null, changed: false, reason: 'not-grok' }
    let choice = String(desired || '').trim() || DEFAULT_GROK_MODEL
    try {
      const cache = JSON.parse(await fs.readFile(path.join(grokHome, 'models_cache.json'), 'utf8'))
      const pool = Object.keys(cache?.models || {})
      if (pool.length && !pool.includes(choice)) {
        if (choice !== DEFAULT_GROK_MODEL && pool.includes(DEFAULT_GROK_MODEL)) {
          log('grok model pin fallback', `uid=${spec.uid || '?'}`, `desired=${choice} 不在池内 → ${DEFAULT_GROK_MODEL}`)
          choice = DEFAULT_GROK_MODEL
        } else {
          log('grok model pin skipped', `uid=${spec.uid || '?'}`, `${choice} 不在池内（池 ${pool.length} 项），config 保持不动`)
          return { pinned: null, changed: false, reason: 'not-in-pool' }
        }
      }
    } catch {
      /* 池缓存缺失/坏 → 不校验直接钉 */
    }
    const cfgPath = path.join(grokHome, 'config.toml')
    let cfg
    try {
      cfg = await fs.readFile(cfgPath, 'utf8')
    } catch {
      return { pinned: null, changed: false, reason: 'no-config' }
    }
    const line = `default = "${choice}"`
    const section = cfg.match(/\[models\][^[]*/)?.[0]
    let next
    if (section) {
      const replaced = /(^|\n)\s*default\s*=\s*"[^"]*"/.test(section)
        ? section.replace(/((?:^|\n)\s*)default\s*=\s*"[^"]*"/, `$1${line}`)
        : `${section.trimEnd()}\n${line}\n\n`
      if (replaced === section) return { pinned: choice, changed: false }
      next = cfg.replace(section, replaced)
    } else {
      next = `${cfg.trimEnd()}\n\n[models]\n${line}\n`
    }
    // 2026-09-22：钉定现在会在任务进行中被调用（每任务 / 热补丁），而 grok CLI 可能
    // 正在读这份 config——writeFile 是「截断再写」，读方有机会撞上半截文件。改成
    // 同目录临时文件 + rename（POSIX 原子替换）：读方要么看到旧的、要么看到新的。
    // 文件模式沿用原文件（rename 换 inode，不沿用会把 0644 悄悄变 0600）。
    const prevMode = (await fs.stat(cfgPath).catch(() => null))?.mode & 0o777 || 0o600
    const tmpPath = `${cfgPath}.tmp-${process.pid}-${Date.now()}`
    await fs.writeFile(tmpPath, next, { mode: prevMode })
    await fs.rename(tmpPath, cfgPath)
    log('grok model pinned', `uid=${spec.uid || '?'}`, `model=${choice}`)
    return { pinned: choice, changed: true }
  } catch (err) {
    log('grok model pin fail', `uid=${spec?.uid || '?'}`, String(err?.message || err).slice(0, 120))
    return { pinned: null, changed: false, reason: 'error' }
  }
}

/**
 * 后台自选模型的取值口径（v1.50.2 起要求两处一致）：端点模式看 grokEndpointModel，
 * 否则看 grokModel；空 = 平台默认。纯函数，startApp / 每任务 / 热补丁三处共用同一份，
 * 不再各抄一遍三元表达式。
 */
export function desiredGrokModel(ctx = {}) {
  return (ctx?.endpointMode ? ctx?.grokEndpointModel : ctx?.grokModel) || null
}

/**
 * 2026-09-22 · 钉定从「App 启动时一次」改为「启动 + 每任务 + 热补丁即刻」。
 *
 * 真机（川哥 / 产品专家 Bot）：08:37 后台把模型从 grok-4.6 切到 grok-4.7，热补丁
 * 08:37:30 把 ctx.grokModel 改对了，「什么模型」卡片也说后台设置 grok-4.7；但
 * 08:46 的任务和 08:51 的定时任务照跑 grok-4.6。原因：订阅模式下 runner 的 `-m`
 * 只读租户 config.toml 的钉定值，而写钉定的 ensureGrokModelPin 只在 startApp 跑一次；
 * v1.50.5 把改模型做成不重启的热补丁时，误以为它是「用时才读」。结果是：后台改模型
 * 只有等下次平台重启才生效，卡片却承诺「下一条消息起生效」——执行错、自述对。
 *
 * 这里只做一件事：按 ctx 当前值算 desired → 交给 ensureGrokModelPin（池校验 / 幂等 /
 * fail-open 全在那边）→ 把结果挂回 spec.grokModelPinned。调用方不用再自己拼 desired。
 * @returns {Promise<{pinned: string|null, changed: boolean, reason?: string}>}
 */
export async function syncGrokModelPin(spec, ctx, { log = () => {} } = {}) {
  if (!spec) return { pinned: null, changed: false, reason: 'no-sandbox' }
  if ((spec.engine || 'grok') !== 'grok') return { pinned: null, changed: false, reason: 'not-grok' }
  const pin = await ensureGrokModelPin(spec, { desired: desiredGrokModel(ctx), log })
  spec.grokModelPinned = pin?.pinned || null
  return pin
}

/**
 * H-P1.4 · Kimi scaffold: ensure the user's KIMI_CODE_HOME tree exists on the
 * host side so the sandbox mount exposes a writable .kimi-code. config.toml is
 * (re)written per-run by the credential-sync path (fresh access token), so it
 * is NOT created here. kimi creates sessions/logs/credentials itself on run.
 */
export async function ensureUserKimiScaffold(spec, opts = {}) {
  const log = opts.log || (() => {})
  const home = spec.kimiHomeHost
  await fs.mkdir(path.join(home, 'credentials'), { recursive: true, mode: 0o700 })
  for (const d of ['sessions', 'logs']) {
    await fs.mkdir(path.join(home, d), { recursive: true })
  }
  log('kimi scaffold', `ensured ${home}`)
}
