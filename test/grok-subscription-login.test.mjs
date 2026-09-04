/**
 * 订阅登录灰度（v1.68.0，2026-09-04）。
 *
 * 被测的核心不是「能写出 auth.json」，而是**三件事成套**：
 * 写 session + 不注入 XAI_API_KEY + 剜掉 per-model 覆盖块。
 * 真机实测过：同一份有效 auth.json，只要注入一个无效 XAI_API_KEY 就立刻 401
 * （grok 每请求鉴权序 per-model env_key > session）。所以「注入了没有」这条
 * 集成断言比任何单元断言都重要——它才是这次改造真正的成败判据。
 *
 * 另一半重点是 fail-safe：令牌拿不到 / 过期 / 写失败，都必须**原样退回**
 * 老的 API key 路径，绝不能把「订阅登录不可用」升级成「这个 bot 跑不了」。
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
import {
  applySubscriptionLogin,
  buildTenantAuthRecord,
  clearTenantAuth,
  isSubscriptionLoginUid,
  isTokenUsable,
  parseSubscriptionLoginUids,
  readOwnerAuth,
} from '../lib/grok-subscription-login.mjs'

const ISSUER = 'https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828'

/** owner auth.json 的真实形状（字段名取自真机，值是假的）。 */
function ownerDoc(expiresAt) {
  return {
    [ISSUER]: {
      key: 'fake-access-token-value',
      auth_mode: 'oidc',
      user_id: '99ea2fac-0e73-4f46-984a-0a86c2162d55',
      email: 'someone@example.com',
      refresh_token: 'fake-refresh',
      expires_at: expiresAt,
      oidc_issuer: 'https://auth.x.ai',
      oidc_client_id: 'b1a00492-073a-47ea-816f-4c329264a828',
      principal_type: 'User',
      create_time: '2026-09-01T02:23:50.211453788Z',
      first_name: 'chuan',
      team_id: 'team-x',
    },
  }
}

async function mkOwnerHome(t, expiresAt) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-sublogin-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const gh = path.join(root, '.grok')
  await fsp.mkdir(gh, { recursive: true })
  await fsp.writeFile(path.join(gh, 'auth.json'), JSON.stringify(ownerDoc(expiresAt), null, 2))
  return { root, ownerGrokHome: gh }
}

// ── 灰度闸门 ────────────────────────────────────────────────────────────────

test('灰度解析：空=全关，all=全量，逗号列表=按名单', () => {
  assert.equal(parseSubscriptionLoginUids('').mode, 'off')
  assert.equal(parseSubscriptionLoginUids(undefined).mode, 'off')
  assert.equal(parseSubscriptionLoginUids('all').mode, 'all')
  const g = parseSubscriptionLoginUids(' rayman.chen , u-001422f6e5 ')
  assert.equal(g.mode, 'list')
  assert.equal(isSubscriptionLoginUid('rayman.chen', g), true)
  assert.equal(isSubscriptionLoginUid('u-001422f6e5', g), true)
  // 负向锚：名单外的租户绝不能命中——这条红了就是「悄悄把全平台切了」。
  assert.equal(isSubscriptionLoginUid('u-01481f4a32', g), false)
  assert.equal(isSubscriptionLoginUid('u-9a037b10f7', g), false)
  // 全关时连 owner 自己也不命中
  assert.equal(isSubscriptionLoginUid('rayman.chen', parseSubscriptionLoginUids('')), false)
})

// ── 令牌可用性 ──────────────────────────────────────────────────────────────

test('令牌可用性：过期/无 expires_at 一律判不可用（宁保守勿赌）', () => {
  const now = Date.parse('2026-09-04T15:00:00Z')
  const mk = (exp) => ({ key: 'k', expires_at: exp })
  assert.equal(isTokenUsable(mk('2026-09-04T18:52:35Z'), { now }), true)
  assert.equal(isTokenUsable(mk('2026-09-04T14:00:00Z'), { now }), false, '已过期')
  // 只剩 1 分钟：任务可能跑到一半过期，按 skew 判不可用
  assert.equal(isTokenUsable(mk('2026-09-04T15:01:00Z'), { now }), false, '不足 skew')
  // 负向锚：解析不出时间 → false（「不知道」≠「没过期」）
  assert.equal(isTokenUsable(mk('not-a-date'), { now }), false)
  assert.equal(isTokenUsable(mk(undefined), { now }), false)
  assert.equal(isTokenUsable({ expires_at: '2099-01-01T00:00:00Z' }, { now }), false, '没有 key')
})

// ── 记录派生 ────────────────────────────────────────────────────────────────

test('派生租户记录：10 字段、refresh 置空、profile 装饰字段不带出去', () => {
  const rec = buildTenantAuthRecord(ownerDoc('2026-09-04T18:52:35Z')[ISSUER])
  assert.equal(rec.refresh_token, '', '平台不持有 refresh —— 实测置空可用，且避开 rotation war')
  assert.equal(rec.auth_mode, 'oidc')
  assert.ok(rec.create_time, 'create_time 是实测唯一必需的 profile 字段')
  for (const dropped of ['first_name', 'team_id']) {
    assert.equal(dropped in rec, false, `装饰字段 ${dropped} 不该带进租户记录`)
  }
  assert.equal(buildTenantAuthRecord({}), null)
  assert.equal(buildTenantAuthRecord(null), null)
})

test('派生租户记录：owner 没有 create_time 时用当下时间自造（实测可用）', () => {
  const src = { ...ownerDoc('2026-09-04T18:52:35Z')[ISSUER] }
  delete src.create_time
  const rec = buildTenantAuthRecord(src, { now: new Date('2026-09-04T15:04:37Z') })
  assert.equal(rec.create_time, '2026-09-04T15:04:37.000Z')
})

// ── 编排 + fail-safe ────────────────────────────────────────────────────────

test('命中灰度 + 令牌有效 → 写出 auth.json', async (t) => {
  const { root, ownerGrokHome } = await mkOwnerHome(t, '2099-01-01T00:00:00Z')
  const tenant = path.join(root, 'tenant', '.grok')
  const r = await applySubscriptionLogin(
    { uid: 'rayman.chen', grokHomeHost: tenant },
    { ownerGrokHome, gate: parseSubscriptionLoginUids('rayman.chen') },
  )
  assert.equal(r.applied, true)
  const doc = JSON.parse(await fsp.readFile(path.join(tenant, 'auth.json'), 'utf8'))
  assert.equal(Object.keys(doc)[0], ISSUER)
  assert.equal(doc[ISSUER].refresh_token, '')
  assert.equal(doc[ISSUER].key, 'fake-access-token-value')
  const st = await fsp.stat(path.join(tenant, 'auth.json'))
  assert.equal(st.mode & 0o777, 0o600, '凭据文件必须 0600')
})

test('负向锚：名单外的租户不写任何文件（否则等于悄悄全平台切换）', async (t) => {
  const { root, ownerGrokHome } = await mkOwnerHome(t, '2099-01-01T00:00:00Z')
  const tenant = path.join(root, 'other', '.grok')
  const r = await applySubscriptionLogin(
    { uid: 'u-9a037b10f7', grokHomeHost: tenant },
    { ownerGrokHome, gate: parseSubscriptionLoginUids('rayman.chen') },
  )
  assert.equal(r.applied, false)
  assert.equal(r.reason, 'not-in-gate')
  await assert.rejects(fsp.access(path.join(tenant, 'auth.json')))
})

test('fail-safe：令牌过期 → 不启用，且清掉租户里已有的那份（防止拿过期 session 一路 401）', async (t) => {
  const { root, ownerGrokHome } = await mkOwnerHome(t, '2000-01-01T00:00:00Z')
  const tenant = path.join(root, 'tenant', '.grok')
  await fsp.mkdir(tenant, { recursive: true })
  await fsp.writeFile(path.join(tenant, 'auth.json'), '{"stale":1}')
  const r = await applySubscriptionLogin(
    { uid: 'rayman.chen', grokHomeHost: tenant },
    { ownerGrokHome, gate: parseSubscriptionLoginUids('all') },
  )
  assert.equal(r.applied, false)
  assert.equal(r.reason, 'token-unusable')
  await assert.rejects(fsp.access(path.join(tenant, 'auth.json')), '过期时必须清掉旧 session')
})

test('fail-safe：owner 没有 auth.json → 不启用，不抛异常', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-sublogin-none-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const r = await applySubscriptionLogin(
    { uid: 'rayman.chen', grokHomeHost: path.join(root, 't', '.grok') },
    { ownerGrokHome: path.join(root, 'nope', '.grok'), gate: parseSubscriptionLoginUids('all') },
  )
  assert.equal(r.applied, false)
  assert.equal(r.reason, 'no-owner-auth')
  assert.equal(await readOwnerAuth(path.join(root, 'nope', '.grok')), null)
})

test('clearTenantAuth：没有文件时返回 false 而不是抛', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-sublogin-clr-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  assert.equal(await clearTenantAuth(root), false)
})

// ── 集成：三件事成套（这次改造真正的成败判据）──────────────────────────────

/** 起一个带沙箱的 runner，返回 spawn 到的 env 与参数。 */
async function runTenant(t, { uid, gateEnv, ownerGrokHome, tenantHome }) {
  const saved = {}
  for (const k of ['XAI_API_KEY', 'H_GROK_SUBSCRIPTION_LOGIN_UIDS', 'HOME']) {
    saved[k] = process.env[k]
  }
  process.env.HOME = path.dirname(ownerGrokHome)
  if (gateEnv === undefined) delete process.env.H_GROK_SUBSCRIPTION_LOGIN_UIDS
  else process.env.H_GROK_SUBSCRIPTION_LOGIN_UIDS = gateEnv
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  const calls = []
  const runner = createGrokRunner({
    log: () => {},
    liveTracker: createLiveSessionTracker(),
    archiveSessionDir: async () => ({ ok: true }),
    engine: 'grok',
    // native 运行时：注入走 env，断言看得见（bwrap 那条腿走 fd，测不到值）
    sandbox: {
      uid,
      grokHomeHost: tenantHome,
      // trace / usage 采集读它；缺了会 path.join(undefined) 抛在 runGrok 里
      userRootHost: path.dirname(tenantHome),
      runtime: 'native',
      cwdHost: os.tmpdir(),
      grokBinHost: '/bin/echo',
      engine: 'grok',
      // buildSandboxEnv 在 native 分支要这三个，缺了会在 createGrokRunner
      // 构造时就抛（不是等到 runGrok）
      home: os.tmpdir(),
      nodeDirHost: os.tmpdir(),
      ompDirHost: os.tmpdir(),
    },
    syncCredentials: async () => ({
      ok: true,
      wrote: 'grok',
      xaiApiKey: 'tenant-api-key-should-not-be-injected',
      xaiBaseUrl: '',
      xaiModel: '',
      xaiContextWindow: 0,
    }),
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

test('集成：命中灰度 → 写 session 且【不注入 XAI_API_KEY】', async (t) => {
  const { root, ownerGrokHome } = await mkOwnerHome(t, '2099-01-01T00:00:00Z')
  const tenantHome = path.join(root, 'tenant', '.grok')
  await fsp.mkdir(tenantHome, { recursive: true })
  await fsp.writeFile(path.join(tenantHome, 'config.toml'), '[models]\ndefault = "grok-4.6"\n')

  const calls = await runTenant(t, {
    uid: 'rayman.chen',
    gateEnv: 'rayman.chen',
    ownerGrokHome,
    tenantHome,
  })
  assert.equal(calls.length, 1)
  const env = calls[0].opts.env || {}
  assert.equal(
    env.XAI_API_KEY,
    undefined,
    '命中灰度时绝不能注入 XAI_API_KEY —— 注入了 session 就被架空（真机 401 实测）',
  )
  const doc = JSON.parse(await fsp.readFile(path.join(tenantHome, 'auth.json'), 'utf8'))
  assert.equal(doc[ISSUER].refresh_token, '')
})

test('集成负向锚：未命中灰度 → 老路径逐字节不变（照常注入 XAI_API_KEY，不写 session）', async (t) => {
  const { root, ownerGrokHome } = await mkOwnerHome(t, '2099-01-01T00:00:00Z')
  const tenantHome = path.join(root, 'tenant2', '.grok')
  await fsp.mkdir(tenantHome, { recursive: true })
  await fsp.writeFile(path.join(tenantHome, 'config.toml'), '[models]\ndefault = "grok-4.6"\n')

  const calls = await runTenant(t, {
    uid: 'u-9a037b10f7',
    gateEnv: 'rayman.chen',
    ownerGrokHome,
    tenantHome,
  })
  const env = calls[0].opts.env || {}
  assert.equal(
    env.XAI_API_KEY,
    'tenant-api-key-should-not-be-injected',
    '名单外租户必须保持原有 API key 注入',
  )
  await assert.rejects(fsp.access(path.join(tenantHome, 'auth.json')), '名单外不得写 session')
})

test('集成：开关未设（全关）时，连 owner 自己也走老路径', async (t) => {
  const { root, ownerGrokHome } = await mkOwnerHome(t, '2099-01-01T00:00:00Z')
  const tenantHome = path.join(root, 'tenant3', '.grok')
  await fsp.mkdir(tenantHome, { recursive: true })
  await fsp.writeFile(path.join(tenantHome, 'config.toml'), '[models]\ndefault = "grok-4.6"\n')

  const calls = await runTenant(t, {
    uid: 'rayman.chen',
    gateEnv: undefined,
    ownerGrokHome,
    tenantHome,
  })
  assert.equal((calls[0].opts.env || {}).XAI_API_KEY, 'tenant-api-key-should-not-be-injected')
})
