#!/usr/bin/env node
// 全租户飞书权限巡检：应用侧已配置的 scope vs 用户 token 实际持有的 scope。
//
// 为什么要有这个工具（2026-07-31 真实教训）：
// 某租户约日程连续失败，连点三轮授权卡，每轮 `lark auth flow completed` 之后 10 秒
// 同一组 scope 依然缺失。排查绕了一大圈也定不了案，因为平台侧完全答不出「这个租户
// 现在到底有哪些权限」——控制面 auth-status 只有 provider 绑定状态，bridge 日志只有
// 调用计数。最后是靠 lark-cli 自带的两个只读命令一分钟定案的：
//
//   lark-cli auth scopes  → 应用侧配置的 scope（GET /open-apis/application/v6/applications/:app_id）
//   lark-cli auth status  → 当前 user token 实际持有的 scope
//
// 数据本来就在，只是没人知道这两个命令。所以固化成工具，别让下一个人再绕一遍。
//
// ⚠️ 权限只能在飞书开发者后台勾选 + 企业管理员审批，**没有任何 API 能申请权限**
//   （lark-cli 全命令树无 apply/grant/authorize；它调的 application v6 端点是 GET）。
//   因此本工具只能「发现」缺口，不能「修复」——修复必须人去后台。
//
// 用法：
//   node ops/verify-lark-scopes.mjs                    # 巡检全部租户，人读格式
//   node ops/verify-lark-scopes.mjs --json             # 结构化输出，供上报/看板消费
//   node ops/verify-lark-scopes.mjs --uid u-xxx        # 只看一个租户
//   node ops/verify-lark-scopes.mjs --require "calendar:calendar.event:create,..."
//                                                     # 自定义必备权限清单
//   退出码：0=全部满足；1=有租户缺必备权限；2=执行错误
//
// 隐私：只输出 uid / appId / scope 名与计数。绝不输出 token、openId、userName
//   ——它们会出现在 lark-cli 的原始返回里，这里逐字段白名单提取。

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

// 约日程这条链路的必备权限。缺任意一个，Bot 建日程必然失败且用户点多少次授权卡都没用。
const DEFAULT_REQUIRED = [
  'calendar:calendar.event:create',
  'calendar:calendar.event:update',
  'calendar:calendar.event:read',
]

const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const CLI_BIN =
  process.env.LARK_CLI_BIN || path.join(process.env.HOME || '/home/chuan', '.local', 'node', 'bin', 'lark-cli')
const NODE_BIN = path.dirname(CLI_BIN)
const TIMEOUT_MS = Number(process.env.H_SCOPE_PROBE_TIMEOUT_MS || 25_000)

function parseArgs(argv) {
  const out = { json: false, uid: '', required: DEFAULT_REQUIRED }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--json') out.json = true
    else if (a === '--uid') out.uid = String(argv[++i] || '').trim()
    else if (a === '--require') {
      out.required = String(argv[++i] || '')
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    } else if (a === '--help' || a === '-h') out.help = true
    else throw new Error(`未知参数：${a}`)
  }
  return out
}

// lark-cli 用 HOME 区分租户身份——每个租户的凭据在自己的 $HOME/.lark-cli 下。
function cliEnv(userRoot) {
  return {
    HOME: userRoot,
    PATH: `${NODE_BIN}:/usr/bin:/bin`,
    LANG: 'C.UTF-8',
    LARK_CLI_NO_PROXY: '1',
  }
}

function runCli(userRoot, args) {
  return new Promise((resolve) => {
    execFile(
      CLI_BIN,
      args,
      { env: cliEnv(userRoot), timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => resolve({ ok: !err, stdout: String(stdout || '') }),
    )
  })
}

// lark-cli 会在 JSON 前打进度行（"Querying app scopes..."），从第一个 { 起解析。
function looseJson(text) {
  const i = String(text).indexOf('{')
  if (i < 0) return null
  try {
    return JSON.parse(String(text).slice(i))
  } catch {
    return null
  }
}

// 纯判定逻辑，与进程调用解耦：测试直接喂原始文本，不必真调 lark-cli。
export function evaluateScopes({ uid = '', scopesText = '', statusText = '', required = DEFAULT_REQUIRED } = {}) {
  const scopesDoc = looseJson(scopesText)
  const statusDoc = looseJson(statusText)

  // 白名单提取：只碰这几个字段，原始返回里的 openId / userName / token 一概不取。
  const appScopes = new Set(Array.isArray(scopesDoc?.userScopes) ? scopesDoc.userScopes : [])
  const userIdentity = statusDoc?.identities?.user || {}
  const tokenScopes = new Set(String(userIdentity.scope || '').split(/\s+/).filter(Boolean))
  const appId = String(statusDoc?.appId || scopesDoc?.appId || '')

  const reachable = appScopes.size > 0 || tokenScopes.size > 0
  const missingInApp = required.filter((s) => !appScopes.has(s))
  const missingInToken = required.filter((s) => !tokenScopes.has(s))

  return {
    uid,
    appId,
    reachable,
    tokenStatus: String(userIdentity.tokenStatus || ''),
    appScopeCount: appScopes.size,
    tokenScopeCount: tokenScopes.size,
    missingInApp,
    missingInToken,
    // 应用侧有、token 没有 → 用户重新授权即可解决；应用侧就没有 → 只能去后台开通
    grantableByReauth: required.filter((s) => appScopes.has(s) && !tokenScopes.has(s)),
    ok: reachable && missingInApp.length === 0 && missingInToken.length === 0,
  }
}

async function probeTenant(uid, userRoot, required) {
  const [scopesRaw, statusRaw] = await Promise.all([
    runCli(userRoot, ['auth', 'scopes', '--json']),
    runCli(userRoot, ['auth', 'status', '--json']),
  ])
  return evaluateScopes({ uid, scopesText: scopesRaw.stdout, statusText: statusRaw.stdout, required })
}

async function listTenants(uid) {
  if (uid) return [{ uid, root: path.join(USERS_ROOT, uid) }]
  const entries = await fs.readdir(USERS_ROOT, { withFileTypes: true })
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => ({ uid: e.name, root: path.join(USERS_ROOT, e.name) }))
    .sort((a, b) => a.uid.localeCompare(b.uid))
}

function render(results, required) {
  const lines = []
  lines.push(`必备权限：${required.join('  ')}`)
  lines.push('')
  lines.push(
    ['uid'.padEnd(16), 'appId'.padEnd(24), '应用'.padStart(5), 'token'.padStart(6), '判定'].join(' '),
  )
  lines.push('-'.repeat(88))
  for (const r of results) {
    let verdict
    if (!r.reachable) verdict = '⚠️  查询失败/未登录'
    else if (r.missingInApp.length) {
      // 应用侧就没有 → 用户再怎么点授权卡都拿不到，只能去开发者后台开通
      verdict = `❌ 应用未配置: ${r.missingInApp.map((s) => s.split(':').pop()).join(',')}`
    } else if (r.grantableByReauth.length) {
      // 应用侧有、token 没有 → 让用户重新授权即可
      verdict = `🔸 待重新授权: ${r.grantableByReauth.map((s) => s.split(':').pop()).join(',')}`
    } else verdict = '✅ 齐备'
    lines.push(
      [
        r.uid.padEnd(16),
        (r.appId || '-').padEnd(24),
        String(r.appScopeCount).padStart(5),
        String(r.tokenScopeCount).padStart(6),
        verdict,
      ].join(' '),
    )
  }
  const bad = results.filter((r) => !r.ok)
  lines.push('')
  lines.push(`合计 ${results.length} 个租户，${results.length - bad.length} 个齐备，${bad.length} 个待处理。`)
  if (bad.some((r) => r.missingInApp.length)) {
    lines.push('')
    lines.push('⚠️ 「应用未配置」只能到飞书开发者后台勾选权限并由企业管理员审批，')
    lines.push('   没有任何 API 可以申请权限——让用户重复点授权卡是无效的。')
  }
  return lines.join('\n')
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv)
  if (args.help) {
    console.log('用法：node ops/verify-lark-scopes.mjs [--json] [--uid <uid>] [--require "a,b"]')
    return 0
  }
  const tenants = await listTenants(args.uid)
  const results = []
  for (const t of tenants) {
    results.push(await probeTenant(t.uid, t.root, args.required))
  }
  if (args.json) {
    console.log(JSON.stringify({ ok: true, required: args.required, results }, null, 2))
  } else {
    console.log(render(results, args.required))
  }
  return results.some((r) => !r.ok) ? 1 : 0
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)
if (invokedDirectly) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`verify-lark-scopes failed: ${String(err?.message || err).slice(0, 200)}`)
      process.exit(2)
    })
}
