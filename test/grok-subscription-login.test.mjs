/**
 * 订阅登录灰度（v1.68.0）。
 *
 * 被测核心不是「能写出 auth.json」，而是**三件事成套**：
 * 写 session + 不注入 XAI_API_KEY + 剜掉 per-model 覆盖块。
 * 真机实测：同一份有效 auth.json，只要注入一个无效 XAI_API_KEY 就立刻 401
 * （grok 每请求鉴权序 per-model env_key > session）。所以「注入了没有」这条
 * 集成断言才是这次改造真正的成败判据。
 *
 * 另一半是 fail-safe：令牌过期 / 非 device 模式 / 写失败，都必须**原样退回**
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
  clearTenantAuth,
  isDeviceModeCreds,
  isSubscriptionLoginUid,
  isTokenUsable,
  parseSubscriptionLoginUids,
} from '../lib/grok-subscription-login.mjs'

const ISSUER_KEY = 'https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828'

/** 控制面 /internal/creds 实际下发的形状（字段名取自真机，值是假的）。 */
function deviceCreds(expiresAt, over = {}) {
  return {
    ok: true,
    wrote: 'grok',
    xaiApiKey: 'fake-oidc-access-token',
    xaiBaseUrl: '',
    xaiModel: '',
    xaiContextWindow: 0,
    xaiMode: 'device',
    xaiExpiresAt: expiresAt,
    xaiEmail: 'someone@example.com',
    xaiUserId: 'd2e99c4c-9b46-45c9-aa48-e43962177b27',
    ...over,
  }
}

async function mkTenant(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-sublogin-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const gh = path.join(root, 'user', '.grok')
  await fsp.mkdir(gh, { recursive: true })
  await fsp.writeFile(path.join(gh, 'config.toml'), '[models]\ndefault = "grok-4.6"\n')
  return { root, grokHomeHost: gh }
}

// ── 灰度闸门 ────────────────────────────────────────────────────────────────

test('灰度解析：空=全关，all=全量，逗号列表=按名单', () => {
  assert.equal(parseSubscriptionLoginUids('').mode, 'off')
  assert.equal(parseSubscriptionLoginUids(undefined).mode, 'off')
  assert.equal(parseSubscriptionLoginUids('all').mode, 'all')
  const g = parseSubscriptionLoginUids(' rayman.chen , u-001422f6e5 ')
  assert.equal(g.mode, 'list')
  assert.equal(isSubscriptionLoginUid('rayman.chen', g), true)
  // 负向锚：名单外绝不能命中 —— 这条红了就是「悄悄把全平台切了」。
  assert.equal(isSubscriptionLoginUid('u-01481f4a32', g), false)
  assert.equal(isSubscriptionLoginUid('rayman.chen', parseSubscriptionLoginUids('')), false)
})

// ── 凭据判定 ────────────────────────────────────────────────────────────────

test('只有 device 模式的凭据能走 session（端点 key 不是 OIDC 令牌）', () => {
  assert.equal(isDeviceModeCreds(deviceCreds('2099-01-01T00:00:00Z')), true)
  // 负向锚：端点模式的 key 写进 auth.json 只会 401
  assert.equal(isDeviceModeCreds({ xaiMode: 'endpoint' }), false)
  assert.equal(isDeviceModeCreds({ xaiMode: '' }), false)
  assert.equal(isDeviceModeCreds(null), false)
})

test('令牌可用性：过期/无 expires_at 一律判不可用（宁保守勿赌）', () => {
  const now = Date.parse('2026-09-04T15:00:00Z')
  assert.equal(isTokenUsable(deviceCreds('2026-09-04T18:52:35Z'), { now }), true)
  assert.equal(isTokenUsable(deviceCreds('2026-09-04T14:00:00Z'), { now }), false, '已过期')
  assert.equal(isTokenUsable(deviceCreds('2026-09-04T15:01:00Z'), { now }), false, '不足 skew')
  // 负向锚：解析不出时间 → false（「不知道」≠「没过期」）
  assert.equal(isTokenUsable(deviceCreds('not-a-date'), { now }), false)
  assert.equal(isTokenUsable(deviceCreds(undefined), { now }), false)
  assert.equal(isTokenUsable({ xaiExpiresAt: '2099-01-01T00:00:00Z' }, { now }), false, '没有 token')
})

// ── 编排 + fail-safe ────────────────────────────────────────────────────────

test('命中灰度 + device + 令牌有效 → 写出 auth.json（refresh 空、含 create_time）', async (t) => {
  const { grokHomeHost } = await mkTenant(t)
  const r = await applySubscriptionLogin(
    { uid: 'u-9a037b10f7', grokHomeHost },
    { creds: deviceCreds('2099-01-01T00:00:00Z'), gate: parseSubscriptionLoginUids('u-9a037b10f7') },
  )
  assert.equal(r.applied, true)
  const doc = JSON.parse(await fsp.readFile(path.join(grokHomeHost, 'auth.json'), 'utf8'))
  const rec = doc[ISSUER_KEY]
  assert.ok(rec, 'issuer::client_id 作为 key')
  assert.equal(rec.key, 'fake-oidc-access-token')
  assert.equal(rec.refresh_token, '', '平台不持有 refresh —— 实测可空，且避开 rotation war')
  assert.ok(rec.create_time, 'create_time 是实测唯一必需的 profile 字段')
  assert.equal(rec.auth_mode, 'oidc')
  assert.equal(rec.user_id, 'd2e99c4c-9b46-45c9-aa48-e43962177b27')
  const st = await fsp.stat(path.join(grokHomeHost, 'auth.json'))
  assert.equal(st.mode & 0o777, 0o600, '凭据文件必须 0600')
})

test('负向锚：名单外的租户不写任何文件', async (t) => {
  const { grokHomeHost } = await mkTenant(t)
  const r = await applySubscriptionLogin(
    { uid: 'u-818bd25470', grokHomeHost },
    { creds: deviceCreds('2099-01-01T00:00:00Z'), gate: parseSubscriptionLoginUids('u-9a037b10f7') },
  )
  assert.equal(r.applied, false)
  assert.equal(r.reason, 'not-in-gate')
  await assert.rejects(fsp.access(path.join(grokHomeHost, 'auth.json')))
})

test('fail-safe：端点模式凭据 → 不启用（那个 key 不是 OIDC 令牌）', async (t) => {
  const { grokHomeHost } = await mkTenant(t)
  const r = await applySubscriptionLogin(
    { uid: 'u-9a037b10f7', grokHomeHost },
    {
      creds: deviceCreds('2099-01-01T00:00:00Z', { xaiMode: 'endpoint' }),
      gate: parseSubscriptionLoginUids('all'),
    },
  )
  assert.equal(r.applied, false)
  assert.equal(r.reason, 'not-device-mode')
  await assert.rejects(fsp.access(path.join(grokHomeHost, 'auth.json')))
})

test('fail-safe：令牌过期 → 不启用，且清掉已有的那份（防止拿过期 session 一路 401）', async (t) => {
  const { grokHomeHost } = await mkTenant(t)
  await fsp.writeFile(path.join(grokHomeHost, 'auth.json'), '{"stale":1}')
  const r = await applySubscriptionLogin(
    { uid: 'u-9a037b10f7', grokHomeHost },
    { creds: deviceCreds('2000-01-01T00:00:00Z'), gate: parseSubscriptionLoginUids('all') },
  )
  assert.equal(r.applied, false)
  assert.equal(r.reason, 'token-unusable')
  await assert.rejects(fsp.access(path.join(grokHomeHost, 'auth.json')), '过期时必须清掉旧 session')
})

test('clearTenantAuth：没有文件时返回 false 而不是抛', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-sublogin-clr-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  assert.equal(await clearTenantAuth(root), false)
})

// ── 集成：三件事成套（这次改造真正的成败判据）──────────────────────────────

async function runTenant(t, { uid, gateEnv, creds, tenantHome }) {
  const saved = { g: process.env.H_GROK_SUBSCRIPTION_LOGIN_UIDS }
  if (gateEnv === undefined) delete process.env.H_GROK_SUBSCRIPTION_LOGIN_UIDS
  else process.env.H_GROK_SUBSCRIPTION_LOGIN_UIDS = gateEnv
  t.after(() => {
    if (saved.g === undefined) delete process.env.H_GROK_SUBSCRIPTION_LOGIN_UIDS
    else process.env.H_GROK_SUBSCRIPTION_LOGIN_UIDS = saved.g
  })

  const calls = []
  const runner = createGrokRunner({
    log: () => {},
    liveTracker: createLiveSessionTracker(),
    archiveSessionDir: async () => ({ ok: true }),
    engine: 'grok',
    sandbox: {
      uid,
      grokHomeHost: tenantHome,
      userRootHost: path.dirname(tenantHome),
      runtime: 'native',
      cwdHost: os.tmpdir(),
      grokBinHost: '/bin/echo',
      engine: 'grok',
      home: os.tmpdir(),
      nodeDirHost: os.tmpdir(),
      ompDirHost: os.tmpdir(),
    },
    syncCredentials: async () => creds,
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
  const { grokHomeHost } = await mkTenant(t)
  const calls = await runTenant(t, {
    uid: 'u-9a037b10f7',
    gateEnv: 'u-9a037b10f7',
    creds: deviceCreds('2099-01-01T00:00:00Z'),
    tenantHome: grokHomeHost,
  })
  assert.equal(calls.length, 1)
  assert.equal(
    (calls[0].opts.env || {}).XAI_API_KEY,
    undefined,
    '命中灰度时绝不能注入 XAI_API_KEY —— 注入了 session 就被架空（真机 401 实测）',
  )
  const doc = JSON.parse(await fsp.readFile(path.join(grokHomeHost, 'auth.json'), 'utf8'))
  assert.equal(doc[ISSUER_KEY].refresh_token, '')
})

test('集成负向锚：未命中灰度 → 老路径逐字节不变（照常注入，不写 session）', async (t) => {
  const { grokHomeHost } = await mkTenant(t)
  const calls = await runTenant(t, {
    uid: 'u-818bd25470',
    gateEnv: 'u-9a037b10f7',
    creds: deviceCreds('2099-01-01T00:00:00Z'),
    tenantHome: grokHomeHost,
  })
  assert.equal(
    (calls[0].opts.env || {}).XAI_API_KEY,
    'fake-oidc-access-token',
    '名单外租户必须保持原有 API key 注入',
  )
  await assert.rejects(fsp.access(path.join(grokHomeHost, 'auth.json')), '名单外不得写 session')
})

test('集成：开关未设（全关）时，名单里的人也走老路径', async (t) => {
  const { grokHomeHost } = await mkTenant(t)
  const calls = await runTenant(t, {
    uid: 'u-9a037b10f7',
    gateEnv: undefined,
    creds: deviceCreds('2099-01-01T00:00:00Z'),
    tenantHome: grokHomeHost,
  })
  assert.equal((calls[0].opts.env || {}).XAI_API_KEY, 'fake-oidc-access-token')
})
