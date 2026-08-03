#!/usr/bin/env node
/**
 * H-P1.1/P1.2 · app-registry 单元测试
 * loadAllCredentials（多账号解密）/ loadUserRegistry（各分支）/
 * resolveUserCtx（owner 锚定三态：owner / user / 跳过）/ selectApps / buildAllowSet /
 * parseCwdDirective ctx allowedRoots 注入
 */
import assert from 'node:assert/strict'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  buildAllowSet,
  filterUsersForExecutionSite,
  loadAllCredentials,
  loadUserRegistry,
  mergeControlUsers,
  ownerCtx,
  resolveUserCtx,
  selectApps,
  userCtx,
  usersFilePath,
  usersRootPath,
} from '../lib/app-registry.mjs'
import { parseCwdDirective } from '../lib/grok-session.mjs'

let passed = 0
function ok(name) {
  passed += 1
  console.log('  ✓', name)
}

function testMergeControlUsers() {
  console.log('mergeControlUsers')
  const merged = mergeControlUsers(
    [
      { uid: 'legacy-alias', appId: 'cli_shared', name: '旧别名', engine: 'grok' },
      { uid: 'local-only', appId: 'cli_local', name: '本地保留', engine: 'grok' },
    ],
    [
      {
        uid: 'canonical',
        appId: 'cli_shared',
        active: true,
        name: '正式账号',
        openId: 'ou_current',
        engine: 'xai',
        botName: '正式 Bot',
      },
    ],
  )
  assert.deepEqual(merged.map((user) => user.uid).sort(), ['canonical', 'local-only'])
  assert.equal(merged.find((user) => user.uid === 'canonical').botName, '正式 Bot')
  ok('同 App 的旧 UID 别名被清理，真正本地独有账号保留')
}

async function withTemp(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fgb-registry-'))
  try {
    await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** 测试用 AES-256-GCM 加密（与 decryptSecret 存储格式互逆）。 */
function encryptSecret(secretKey, plain) {
  const key = createHash('sha256').update(secretKey, 'utf8').digest()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([
    cipher.update(plain, 'utf8'),
    cipher.final(),
  ])
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }
}

const TEST_SECRET = 'unit-test-secret-key-0123456789abcdef'

const OWNER_DEFAULTS = {
  cwd: '/home/chuan/feishu-grok-bridge/workspace',
  allowExtra: ['ou_extra1'],
  sessionMapPath: '/home/chuan/feishu-grok-bridge/workspace/.session-map.json',
}

async function testLoadAllCredentials() {
  console.log('loadAllCredentials')
  await withTemp(async (dir) => {
    const file = path.join(dir, 'accounts.json')
    await fs.writeFile(
      file,
      JSON.stringify({
        accounts: {
          cli_old: {
            appId: 'cli_old',
            appSecret: encryptSecret(TEST_SECRET, 'secret-old'),
            brand: 'feishu',
            openId: 'ou_owner',
            savedAt: '2026-07-17T02:23:13.879Z',
          },
          cli_new: {
            appId: 'cli_new',
            appSecret: encryptSecret(TEST_SECRET, 'secret-new'),
            brand: 'lark',
            openId: 'ou_user',
            savedAt: '2026-07-24T08:00:00.000Z',
          },
        },
      }),
      'utf8',
    )
    const env = {
      FEISHU_CREDENTIAL_SECRET: TEST_SECRET,
      FEISHU_ACCOUNTS_FILE: file,
    }
    const creds = await loadAllCredentials(env)
    assert.equal(creds.length, 2)
    // savedAt DESC：新→旧（[0] 即 legacy 模式选中的账号）
    assert.equal(creds[0].appId, 'cli_new')
    assert.equal(creds[0].appSecret, 'secret-new')
    assert.equal(creds[0].brand, 'lark')
    assert.equal(creds[1].appId, 'cli_old')
    assert.equal(creds[1].appSecret, 'secret-old')
    assert.equal(creds[1].openId, 'ou_owner')
    ok('decrypts all accounts, savedAt desc')

    await assert.rejects(
      () => loadAllCredentials({ FEISHU_ACCOUNTS_FILE: file }),
      /FEISHU_CREDENTIAL_SECRET/,
    )
    ok('missing secret throws')

    await assert.rejects(
      () => loadAllCredentials({ FEISHU_CREDENTIAL_SECRET: TEST_SECRET }),
      /FEISHU_ACCOUNTS_FILE/,
    )
    ok('missing file path throws')

    const empty = path.join(dir, 'empty.json')
    await fs.writeFile(empty, JSON.stringify({ accounts: {} }), 'utf8')
    await assert.rejects(
      () =>
        loadAllCredentials({
          FEISHU_CREDENTIAL_SECRET: TEST_SECRET,
          FEISHU_ACCOUNTS_FILE: empty,
        }),
      /no accounts/,
    )
    ok('empty store throws')
  })
}

async function testLoadUserRegistry() {
  console.log('loadUserRegistry')
  await withTemp(async (dir) => {
    // absent → null（legacy 纯 owner 模式）
    const missing = await loadUserRegistry(path.join(dir, 'nope.json'))
    assert.equal(missing, null)
    ok('absent file → null')

    // valid
    const file = path.join(dir, 'users.json')
    await fs.writeFile(
      file,
      JSON.stringify({
        ownerAppId: 'cli_owner',
        users: [
          {
            uid: 'u-ryan',
            name: 'Ryan',
            feishuOpenId: 'ou_ryan',
            appId: 'cli_ryan',
            engine: 'kimi',
            org: 'product',
            orgLabel: '产品',
            botName: 'Ryan 的智能助手',
            role: 'leader',
            subscription: { provider: 'kimi', status: 'byos_active' },
            createdAt: '2026-07-24T00:00:00Z',
          },
          { uid: 'u-test', appId: '', feishuOpenId: '' },
          { name: 'no-uid-entry', appId: 'cli_x' },
          'garbage',
        ],
      }),
      'utf8',
    )
    const reg = await loadUserRegistry(file)
    assert.equal(reg.ownerAppId, 'cli_owner')
    assert.equal(reg.users.length, 2)
    assert.equal(reg.users[0].uid, 'u-ryan')
    assert.equal(reg.users[0].engine, 'kimi')
    assert.equal(reg.users[0].orgLabel, '产品')
    assert.equal(reg.users[0].botName, 'Ryan 的智能助手')
    assert.equal(reg.users[0].role, 'leader')
    assert.equal(reg.users[0].subscription.status, 'byos_active')
    assert.equal(reg.users[1].uid, 'u-test')
    assert.equal(reg.users[1].appId, '')
    assert.equal(reg.users[1].engine, 'grok')
    ok('valid registry parsed; no-uid / garbage entries dropped; engine 默认 grok')

    // malformed JSON → null + warn（owner 必须能继续跑，不 crash-loop）
    const bad = path.join(dir, 'bad.json')
    await fs.writeFile(bad, '{ not json', 'utf8')
    const warns = []
    const r2 = await loadUserRegistry(bad, { log: (...a) => warns.push(a.join(' ')) })
    assert.equal(r2, null)
    assert.ok(warns.some((w) => /INVALID JSON/.test(w)))
    ok('malformed JSON → null + warn')

    // missing ownerAppId → null + warn
    const noOwner = path.join(dir, 'no-owner.json')
    await fs.writeFile(noOwner, JSON.stringify({ users: [] }), 'utf8')
    const warns2 = []
    const r3 = await loadUserRegistry(noOwner, {
      log: (...a) => warns2.push(a.join(' ')),
    })
    assert.equal(r3, null)
    assert.ok(warns2.some((w) => /ownerAppId/.test(w)))
    ok('missing ownerAppId → null + warn')

    // array shape → null
    const arr = path.join(dir, 'arr.json')
    await fs.writeFile(arr, '[]', 'utf8')
    assert.equal(await loadUserRegistry(arr, { log: () => {} }), null)
    ok('non-object shape → null')
  })
}

function testResolveUserCtx() {
  console.log('resolveUserCtx（owner 锚定三态）')
  const registry = {
    ownerAppId: 'cli_owner',
    users: [
      {
        uid: 'u-ryan',
        name: 'Ryan',
        feishuOpenId: 'ou_ryan',
        appId: 'cli_ryan',
        engine: 'grok',
      },
      { uid: 'u-test', name: 'Test', feishuOpenId: '', appId: '', engine: 'grok' },
    ],
  }
  const opts = { ownerDefaults: OWNER_DEFAULTS, usersRoot: '/srv/h-platform/users' }

  // 态 1：appId === ownerAppId → owner ctx（现有行为）
  const o = resolveUserCtx('cli_owner', registry, opts)
  assert.equal(o.kind, 'owner')
  assert.equal(o.uid, null)
  assert.equal(o.cwd, OWNER_DEFAULTS.cwd)
  assert.deepEqual(o.allowExtra, ['ou_extra1'])
  assert.equal(o.roleEnabled, true)
  assert.equal(o.sessionMapPath, OWNER_DEFAULTS.sessionMapPath)
  assert.equal(o.allowedRoots, null)
  assert.equal(o.engine, 'grok')
  ok('ownerAppId → owner ctx（cwd/map/allow/roots 全保持现值）')

  // 态 2：appId 在 users[] → user ctx
  const u = resolveUserCtx('cli_ryan', registry, opts)
  assert.equal(u.kind, 'user')
  assert.equal(u.uid, 'u-ryan')
  assert.equal(u.cwd, '/srv/h-platform/users/u-ryan/workspace')
  assert.deepEqual(u.allowExtra, ['ou_ryan'])
  assert.equal(u.roleEnabled, false)
  assert.equal(u.sessionMapPath, '/srv/h-platform/users/u-ryan/.session-map.json')
  assert.deepEqual(u.allowedRoots, ['/srv/h-platform/users/u-ryan'])
  assert.equal(u.engine, 'grok')
  assert.equal(u.orgLabel, '')
  assert.equal(u.botName, '')
  assert.equal(u.role, 'member')
  ok('users[] 命中 → user ctx（session/cwd/roots 圈进用户根）')

  // 态 3：两者都不是 → null（跳过不启动，防新扫码账号意外上线）
  assert.equal(resolveUserCtx('cli_stranger', registry, opts), null)
  ok('未登记 appId → null（跳过）')

  // appId 为空的占位条目（未激活）不可被匹配
  assert.equal(resolveUserCtx('', registry, opts), null)
  ok('空 appId 查询 → null（未激活占位条目不匹配）')

  // registry 缺失 → owner ctx（legacy 兼容）
  const legacy = resolveUserCtx('cli_whatever', null, opts)
  assert.equal(legacy.kind, 'owner')
  assert.equal(legacy.cwd, OWNER_DEFAULTS.cwd)
  ok('无 registry → owner ctx（legacy 单账号模式）')
}

function testSelectApps() {
  console.log('selectApps')
  const opts = {
    ownerDefaults: OWNER_DEFAULTS,
    usersRoot: '/srv/h-platform/users',
    log: () => {},
  }
  const credOwner = { appId: 'cli_owner', openId: 'ou_owner', savedAt: '2026-07-17' }
  const credUser = { appId: 'cli_ryan', openId: 'ou_ryan', savedAt: '2026-07-24' }
  const credStray = { appId: 'cli_stray', openId: 'ou_x', savedAt: '2026-07-23' }
  const registry = {
    ownerAppId: 'cli_owner',
    users: [
      {
        uid: 'u-ryan',
        name: 'Ryan',
        feishuOpenId: 'ou_ryan',
        appId: 'cli_ryan',
        engine: 'grok',
        executionSite: 'mini',
      },
    ],
  }

  // 无 registry：savedAt 最新单账号 = owner（= 旧行为），其余跳过
  const legacy = selectApps([credUser, credOwner], null, opts)
  assert.equal(legacy.apps.length, 1)
  assert.equal(legacy.apps[0].cred.appId, 'cli_ryan')
  assert.equal(legacy.apps[0].ctx.kind, 'owner')
  assert.equal(legacy.skipped.length, 1)
  assert.equal(legacy.skipped[0].appId, 'cli_owner')
  ok('无 registry → 取最新单账号当 owner（legacy）')

  // 有 registry：owner + user 启动，未登记跳过；owner 排最前
  const sel = selectApps([credUser, credStray, credOwner], registry, opts)
  assert.equal(sel.apps.length, 2)
  assert.equal(sel.apps[0].ctx.kind, 'owner')
  assert.equal(sel.apps[0].cred.appId, 'cli_owner')
  assert.equal(sel.apps[1].ctx.kind, 'user')
  assert.equal(sel.apps[1].ctx.uid, 'u-ryan')
  assert.equal(sel.skipped.length, 1)
  assert.equal(sel.skipped[0].appId, 'cli_stray')
  ok('registry 模式 → owner 优先 + user 启动 + 未登记跳过')

  const mini = selectApps([credUser, credOwner], registry, {
    ...opts,
    executionSite: 'mini',
  })
  assert.equal(mini.apps.length, 1)
  assert.equal(mini.apps[0].ctx.uid, 'u-ryan')
  assert.equal(mini.skipped[0].appId, 'cli_owner')
  ok('executionSite=mini → 只启动分配给 Mini 的 App')

  const dev198 = selectApps([credUser, credOwner], registry, {
    ...opts,
    executionSite: 'dev198',
  })
  assert.equal(dev198.apps.length, 1)
  assert.equal(dev198.apps[0].ctx.kind, 'owner')
  assert.equal(dev198.skipped[0].appId, 'cli_ryan')
  ok('executionSite=dev198 → owner 保留，Mini App 被跳过')

  // 全部未登记 → throw
  assert.throws(
    () => selectApps([credStray], registry, opts),
    /no runnable app/,
  )
  ok('无可启动 app → throw')

  const empty = selectApps([credOwner], registry, { ...opts, executionSite: 'mini', allowEmpty: true })
  assert.deepEqual(empty.apps, [])
  ok('热加载 allowEmpty → 最后一个 Mini App 可安全迁回 dev198')
}

function testBuildAllowSetAndPaths() {
  console.log('buildAllowSet / 路径 env 覆盖')
  const allow = buildAllowSet(['ou_a', ' ', 'ou_b'], 'ou_cred')
  assert.deepEqual([...allow].sort(), ['ou_a', 'ou_b', 'ou_cred'])
  ok('extra + credentialOpenId 去空合并')

  const none = buildAllowSet([], '')
  assert.equal(none.size, 0)
  ok('全空 → 空集合（allow.size=0 = 不启用白名单，与旧语义一致）')

  assert.equal(usersFilePath({}), '/srv/h-platform/users.json')
  assert.equal(usersFilePath({ H_USERS_FILE: '/tmp/u.json' }), '/tmp/u.json')
  assert.equal(usersRootPath({}), '/srv/h-platform/users')
  assert.equal(usersRootPath({ H_USERS_ROOT: '/tmp/users' }), '/tmp/users')
  ok('users.json / users 根路径默认值 + env 覆盖')
}

function testExecutionSiteRegistryScope() {
  console.log('execution site registry scope')
  const users = [
    { uid: 'u-dev', executionSite: 'dev198' },
    { uid: 'u-mini', executionSite: 'mini' },
    { uid: 'u-legacy' },
  ]
  assert.deepEqual(filterUsersForExecutionSite(users, 'mini').map((user) => user.uid), ['u-mini'])
  assert.deepEqual(filterUsersForExecutionSite(users, 'dev198').map((user) => user.uid), ['u-dev', 'u-legacy'])
  assert.equal(filterUsersForExecutionSite(users).length, 3)
  ok('本地 registry 只保留当前执行站点用户，legacy 默认归 dev198')
}

function testCwdDirectiveRoots() {
  console.log('parseCwdDirective ctx allowedRoots 注入')
  const userRoot = '/srv/h-platform/users/u-ryan'
  // 允许：用户根内
  const inRoot = parseCwdDirective('/cwd /srv/h-platform/users/u-ryan/workspace\n列一下文件', '/tmp', {
    allowedRoots: [userRoot],
  })
  assert.equal(inRoot.cwd, '/srv/h-platform/users/u-ryan/workspace')
  assert.equal(inRoot.body, '列一下文件')
  ok('用户根内 /cwd 放行')

  // 拒绝：越出用户根（即使在 env GROK_ALLOWED_ROOTS 范围内）
  const prevRoots = process.env.GROK_ALLOWED_ROOTS
  process.env.GROK_ALLOWED_ROOTS = '/home'
  try {
    assert.throws(
      () =>
        parseCwdDirective('/cwd /home/chuan\nx', '/tmp', {
          allowedRoots: [userRoot],
        }),
      /工作区不在允许范围/,
    )
    ok('ctx roots 优先于 env：越出用户根被拒')

    // owner：不传 opts → env 驱动（现有行为）
    const byEnv = parseCwdDirective('/cwd /home/chuan\nx', '/tmp')
    assert.equal(byEnv.cwd, '/home/chuan')
    ok('无 ctx roots → env GROK_ALLOWED_ROOTS 驱动（owner 零变化）')
  } finally {
    if (prevRoots === undefined) delete process.env.GROK_ALLOWED_ROOTS
    else process.env.GROK_ALLOWED_ROOTS = prevRoots
  }
}

function testCtxShapes() {
  console.log('ctx 形状')
  const o = ownerCtx(OWNER_DEFAULTS)
  assert.deepEqual(Object.keys(o).sort(), [
    'allowExtra',
    'allowedRoots',
    'cwd',
    'engine',
    'executionSite',
    'kind',
    'name',
    'roleEnabled',
    'sessionMapPath',
    'uid',
  ])
  ok('ownerCtx 字段齐全')

  const u = userCtx(
    { uid: 'u-k', name: 'K', feishuOpenId: 'ou_k', appId: 'cli_k', engine: 'kimi' },
    { usersRoot: '/srv/h-platform/users' },
  )
  assert.equal(u.engine, 'kimi')
  assert.equal(u.roleEnabled, false)
  assert.equal(u.executionSite, 'dev198')
  assert.equal(u.cwd, '/srv/h-platform/users/u-k/workspace')
  ok('userCtx kimi engine 透传 + roleEnabled=false')
}

async function main() {
  await testLoadAllCredentials()
  await testLoadUserRegistry()
  testResolveUserCtx()
  testSelectApps()
  testBuildAllowSetAndPaths()
  testExecutionSiteRegistryScope()
  testMergeControlUsers()
  testCwdDirectiveRoots()
  testCtxShapes()
  console.log(`\napp-registry: ${passed} passed`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

// P0b（2026-08-03）：grokModel 在控制面↔执行面同步链里的透传（三态）
{
  const a = mergeControlUsers(
    [{ uid: 'u1', name: 'A', grokModel: 'grok-4.3' }],
    [{ uid: 'u1', name: 'A', engine: 'xai', active: true, appId: 'cli_x' }],
  )
  if (a[0].grokModel !== 'grok-4.3') throw new Error('remote 未带 grokModel 时必须保留 local 选择')
  const b = mergeControlUsers(
    [{ uid: 'u1', grokModel: 'grok-4.3' }],
    [{ uid: 'u1', engine: 'xai', active: true, appId: 'cli_x', grokModel: 'grok-4.5' }],
  )
  if (b[0].grokModel !== 'grok-4.5') throw new Error('remote 的 grokModel 必须覆盖 local')
  const c = mergeControlUsers(
    [],
    [{ uid: 'u2', engine: 'xai', active: true, appId: 'cli_y', grokModel: 'grok-4.20-0309-reasoning' }],
  )
  if (c[0].grokModel !== 'grok-4.20-0309-reasoning') throw new Error('新用户必须带入 grokModel')
  console.log('  ✓ grokModel merge 三态（P0b）')
}
