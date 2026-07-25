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
import path from 'node:path'

export const SANDBOX_HOME = '/home/agent'
export const SANDBOX_WORKSPACE = path.join(SANDBOX_HOME, 'workspace')
export const SANDBOX_GROK_HOME = path.join(SANDBOX_HOME, '.grok')
export const SANDBOX_GROK_BIN = '/opt/grok/grok'
// H-P1.4: kimi engine (BYOS). kimi is dynamically linked but only against
// /usr libs (ldd verified 2026-07-24) which are already ro-bind mounted.
export const SANDBOX_KIMI_HOME = path.join(SANDBOX_HOME, '.kimi-code')
export const SANDBOX_KIMI_BIN = '/opt/kimi/kimi'
export const SANDBOX_NODE_DIR = '/opt/node'
export const SANDBOX_SHARED = '/shared'
export const SANDBOX_ORG = '/org'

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
  const engine = ctx.engine === 'kimi' ? 'kimi' : 'grok'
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
  return {
    kind: 'user',
    uid: ctx.uid || null,
    engine,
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
    nodeDirHost:
      opts.nodeDirHost || env.SANDBOX_NODE_DIR || path.join(home, '.local', 'node'),
    sharedHost: opts.sharedHost || env.H_SHARED_ROOT || '/srv/h-platform/shared',
    orgHost: opts.orgHost || null,
    bwrapBin: opts.bwrapBin || env.BWRAP_BIN || DEFAULT_BWRAP_BIN,
    // sandbox-side fixed paths
    home: SANDBOX_HOME,
    cwd: SANDBOX_WORKSPACE,
    grokHome: SANDBOX_GROK_HOME,
    grokBin: SANDBOX_GROK_BIN,
    kimiHome: SANDBOX_KIMI_HOME,
    kimiBin: SANDBOX_KIMI_BIN,
  }
}

/**
 * Async variant: realpath-resolves grok binary + node dir once (bwrap binds
 * the resolved target, so a later `grok upgrade` symlink flip cannot silently
 * swap the sandboxed binary mid-flight).
 */
export async function resolveSandboxSpec(ctx, opts = {}) {
  const spec = buildSandboxSpec(ctx, opts)
  if (!spec) return null
  const engineBinKey = spec.engine === 'kimi' ? 'kimiBinHost' : 'grokBinHost'
  for (const key of [engineBinKey, 'nodeDirHost']) {
    try {
      spec[key] = await fs.realpath(spec[key])
    } catch {
      /* keep unresolved path; bwrap will fail loudly if truly absent */
    }
  }
  // H-P1.4: direct-connect engines (kimi) resolve hostnames themselves, but the
  // host /etc/resolv.conf is usually a symlink into /run (systemd-resolved stub)
  // which the sandbox does NOT mount → dangling symlink → DNS dead →
  // APIConnectionError. We can't bind-mount over a dangling symlink on the
  // read-only /etc, so instead we mount the /run dir the symlink points into,
  // making the EXISTING symlink resolve (the stub @127.0.0.53 is reachable via
  // --share-net). grok is unaffected (dials the proxy by IP; no DNS).
  spec.resolvRunDir = await detectResolvRunDir()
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
  const env = {
    HOME: spec.home,
    PATH: `${SANDBOX_NODE_DIR}/bin:/usr/bin:/usr/sbin:/bin:/sbin`,
    TERM: base.TERM || 'xterm-256color',
    LANG: base.LANG || 'C.UTF-8',
    CI: '1',
  }
  if (isKimi) {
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
export function buildBwrapArgs(specOrCtx, opts = {}) {
  let spec = specOrCtx
  if (spec && spec.grokBin === undefined) {
    // raw ctx passed — build a spec (owner => null)
    spec = buildSandboxSpec(spec, opts)
  }
  if (!spec) return null
  const args = [
    // system layer, read-only
    '--ro-bind', '/usr', '/usr',
    '--symlink', 'usr/bin', '/bin',
    '--symlink', 'usr/lib', '/lib',
    '--symlink', 'usr/lib64', '/lib64',
    '--symlink', 'usr/sbin', '/sbin',
    '--ro-bind', '/etc', '/etc',
    // node runtime, read-only
    '--ro-bind', spec.nodeDirHost, SANDBOX_NODE_DIR,
  ]
  // Mount the /run dir that /etc/resolv.conf symlinks into, so DNS works for
  // direct-connect engines (see resolveSandboxSpec). Skipped when resolv.conf
  // is a plain file (already covered by the /etc ro-bind).
  if (spec.resolvRunDir) {
    args.push('--ro-bind-try', spec.resolvRunDir, spec.resolvRunDir)
  }
  // engine binary, read-only (only the selected engine is mounted)
  if (spec.engine === 'kimi') {
    args.push('--ro-bind', spec.kimiBinHost, SANDBOX_KIMI_BIN)
  } else {
    args.push('--ro-bind', spec.grokBinHost, SANDBOX_GROK_BIN)
  }
  args.push(
    // user tree, the ONLY writable persistent mount
    '--bind', spec.userRootHost, spec.home,
    // platform layer L0, read-only
    '--ro-bind', spec.sharedHost, SANDBOX_SHARED,
  )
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
  args.push('--chdir', spec.cwd)
  return args
}

/**
 * SOUL.md 缺省样板（H-P0，2026-07-25 川哥要求「先填上完整样板内容」）。
 * 写成**可直接用、也可直接改**的完整示例：新用户不必对着空文件发呆，
 * 照着替换即可。每段都带一句说明它影响什么。
 */
const DEFAULT_SOUL = `# 我的助手人格（SOUL.md）

> 这份文件决定助手怎么称呼你、怎么说话、默认怎么做事。
> 改完保存，下一轮对话生效。也可以直接在飞书对助手说「以后…」，让它自己改这里。
> 下面是一份可直接使用的样板——按你的习惯改就行，不需要的整段删掉。

## 怎么称呼我
- 称呼我：老板
- 我说中文，回复也一律用中文。

## 说话风格
- 结论先行：第一句就给答案或结果，细节放后面。
- 简洁直接，不寒暄、不铺垫、不复述我的问题。
- 长内容用短列表或表格，不要大段散文。
- 不确定就说不确定，不要编。

## 做事偏好
- 能自己动手就别只给步骤：该查的查、该改的改、该跑的跑，做完汇报结果。
- 多步任务连续做完再报，不要每步都停下来问我。
- 改完东西自己先验证一遍（跑一下、读回来看看），失败就自己再试。
- 涉及删除、覆盖、对外发送这类不可逆操作，先问我一句。

## 我的固定信息
- 工作时间：（例：工作日 9:00–19:00，晚上 10 点后不接会议）
- 常用工具：（例：飞书、GitHub、阿里云）
- 我关心的项目：（例：XX 项目，重点是进度与风险）

## 其它约定
- （在这里补充任何你想让助手长期记住的习惯，一行一条）
`

const USER_GROK_CONFIG_TEMPLATE = `# Auto-generated by feishu-grok-bridge (H-P1.3 sandbox). Paths are SANDBOX paths.
[cli]
installer = "internal"
auto_update = false

[ui]
permission_mode = "always-approve"
yolo = false

[models]
default = "grok-code-fast-1"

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
