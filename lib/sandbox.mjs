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
    // host-side paths
    userRootHost,
    grokHomeHost: path.join(userRootHost, '.grok'),
    cwdHost: ctx.cwd || path.join(userRootHost, 'workspace'),
    grokBinHost:
      opts.grokBinHost ||
      env.SANDBOX_GROK_BIN ||
      path.join(home, '.grok', 'bin', 'grok'),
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
  for (const key of ['grokBinHost', 'nodeDirHost']) {
    try {
      spec[key] = await fs.realpath(spec[key])
    } catch {
      /* keep unresolved path; bwrap will fail loudly if truly absent */
    }
  }
  return spec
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
  const env = {
    HOME: spec.home,
    PATH: `${SANDBOX_NODE_DIR}/bin:/usr/bin:/usr/sbin:/bin:/sbin`,
    TERM: base.TERM || 'xterm-256color',
    LANG: base.LANG || 'C.UTF-8',
    CI: '1',
    GROK_HEADLESS: '1',
  }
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
    // runtimes, read-only
    '--ro-bind', spec.nodeDirHost, SANDBOX_NODE_DIR,
    '--ro-bind', spec.grokBinHost, SANDBOX_GROK_BIN,
    // user tree, the ONLY writable persistent mount
    '--bind', spec.userRootHost, spec.home,
    // platform layer L0, read-only
    '--ro-bind', spec.sharedHost, SANDBOX_SHARED,
  ]
  if (spec.orgHost) {
    args.push('--ro-bind', spec.orgHost, SANDBOX_ORG)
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
enabled = false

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
}
