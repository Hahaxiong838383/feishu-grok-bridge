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
//   node ops/verify-lark-scopes.mjs --profile tenant-standard   # 按标准包对标（见 lark-scope-profiles.mjs）
//   node ops/verify-lark-scopes.mjs --require "calendar:calendar.event:create,..."
//                                                     # 自定义必备权限清单
//   退出码：0=全部满足；1=有租户缺必备权限或持有禁止域；2=执行错误
//
// 隐私：只输出 uid / appId / scope 名与计数。绝不输出 token、openId、userName
//   ——它们会出现在 lark-cli 的原始返回里，这里逐字段白名单提取。

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { detectForbidden, summarizeByDomain, resolveProfile, listProfiles } from './lark-scope-profiles.mjs'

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
  const out = { json: false, uid: '', required: DEFAULT_REQUIRED, profile: '' }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--json') out.json = true
    else if (a === '--uid') out.uid = String(argv[++i] || '').trim()
    else if (a === '--profile') {
      // resolveProfile 对未知名字直接抛错，不静默退默认——否则打错字会得到一份
      // 「全绿」报告，而那正是最危险的假阴性。
      out.profile = String(argv[++i] || '').trim()
      out.required = resolveProfile(out.profile)
    } else if (a === '--require') {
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

  // 飞书在权限不足的错误报文里会给出**带预填 scope 的申请页链接**，比我们自己
  // 按 appId 拼的 /app/<id>/auth 更准（它直接指向要申请的那几项）。
  // 2026-08-01 实测：撤掉 admin:app.info:readonly + application:application:self_manage
  // 后连查询自身 scope 都会 99991672，而报文里就带着 console_url。
  // 同一条教训 skill 里早有：「授权链接从飞书错误报文里提，不自拼」。
  // ⚠️ 只取这一个字段——报文里还有 log_id 等，不该外泄到用户可见处。
  const errDoc = scopesDoc?.error || statusDoc?.error || null
  const consoleUrl = typeof errDoc?.console_url === 'string' && errDoc.console_url.startsWith('https://open.feishu.cn/')
    ? errDoc.console_url
    : null
  // 报文点名缺的元权限：查询失败时它是唯一能说清「为什么连查都查不了」的依据
  const blockedByScopes = Array.isArray(errDoc?.missing_scopes)
    ? errDoc.missing_scopes.map(String).filter(Boolean)
    : []

  const reachable = appScopes.size > 0 || tokenScopes.size > 0
  const missingInApp = required.filter((s) => !appScopes.has(s))
  const missingInToken = required.filter((s) => !tokenScopes.has(s))

  // 禁止域检测独立于 required：租户可能「必备权限齐备」同时「持有不该有的人事/薪酬
  // 权限」，两者是不同问题，不能因为前者通过就不报后者。
  const forbidden = detectForbidden([...appScopes])

  return {
    uid,
    appId,
    reachable,
    tokenStatus: String(userIdentity.tokenStatus || ''),
    appScopeCount: appScopes.size,
    tokenScopeCount: tokenScopes.size,
    missingInApp,
    missingInToken,
    // 缺口按域汇总——「缺 calendar 域 14 个」比平铺 14 行 scope 名可读得多
    missingByDomain: summarizeByDomain(missingInApp),
    forbidden,
    // 飞书报文给的申请页链接（带预填 scope），比自拼的准；拿不到就是 null
    consoleUrl,
    // 连查询都被挡住时，报文点名缺的元权限——不记下来就只剩「查不到」三个字
    blockedByScopes,
    // 应用侧有、token 没有 → 用户重新授权即可解决；应用侧就没有 → 只能去后台开通
    grantableByReauth: required.filter((s) => appScopes.has(s) && !tokenScopes.has(s)),
    ok:
      reachable &&
      missingInApp.length === 0 &&
      missingInToken.length === 0 &&
      forbidden.length === 0,
  }
}

/**
 * 探一个租户的实际 scope。导出供 context-report 复用——权限是「这个租户有什么
 * 能力」的一部分，和 skills / memory 同属一份报告，不该另开一条上报通道。
 * ⚠️ 每次调用会起两个 lark-cli 子进程，调用方必须自己做缓存。
 */
export async function probeTenant(uid, userRoot, required) {
  const [scopesRaw, statusRaw] = await Promise.all([
    runCli(userRoot, ['auth', 'scopes', '--json']),
    runCli(userRoot, ['auth', 'status', '--json']),
  ])
  return evaluateScopes({ uid, scopesText: scopesRaw.stdout, statusText: statusRaw.stdout, required })
}

/**
 * owner 的工作区**不在** USERS_ROOT 下（它是 H_OWNER_ROOT / HOME），
 * 所以以前 `--uid owner` 会拼出 users/owner 这个不存在的路径，全量扫描也
 * 完全跳过 owner——**平台管理员自己的 Bot 从来没被对账过**，而巡检报告
 * 看起来「全都查了」。2026-08-01 川哥问「owner 也能一样吗」才暴露。
 */
const OWNER_ROOT = process.env.H_OWNER_ROOT || process.env.HOME || ''

async function listTenants(uid) {
  if (uid === 'owner') return OWNER_ROOT ? [{ uid: 'owner', root: OWNER_ROOT }] : []
  if (uid) return [{ uid, root: path.join(USERS_ROOT, uid) }]
  const entries = await fs.readdir(USERS_ROOT, { withFileTypes: true })
  const tenants = entries
    .filter((e) => e.isDirectory())
    .map((e) => ({ uid: e.name, root: path.join(USERS_ROOT, e.name) }))
    .sort((a, b) => a.uid.localeCompare(b.uid))
  // owner 排最前：它权限最全，越权风险也最高，不该在报告里缺席
  if (OWNER_ROOT) tenants.unshift({ uid: 'owner', root: OWNER_ROOT })
  return tenants
}

// 缺口摘要：优先按域说话。scope 少于 4 个时才平铺具体名字（如 calendar-min 那种
// 精确清单），否则「calendar×14 contact×20」这种形式信息量更高。
//
// 必须对**每一列**都做聚合：按标准包对标时，「待重新授权」可以有 150+ 项，
// 平铺出来会把整屏刷满，且末段全是 readonly/read 之类无区分度的后缀。
export function describeScopes(scopes) {
  if (scopes.length <= 3) return scopes.map((s) => s.split(':').pop()).join(',')
  return summarizeByDomain(scopes)
    .map((d) => `${d.domain}×${d.count}`)
    .join(' ')
}

function render(results, required, profile) {
  const lines = []
  lines.push(profile ? `对标 profile：${profile}（${required.length} 个 scope）` : `必备权限：${required.join('  ')}`)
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
      verdict = `❌ 应用未配置: ${describeScopes(r.missingInApp)}`
    } else if (r.grantableByReauth.length) {
      // 应用侧有、token 没有 → 让用户重新授权即可
      verdict = `🔸 待重新授权: ${describeScopes(r.grantableByReauth)}`
    } else verdict = '✅ 齐备'
    if (r.forbidden.length) verdict += ` ‖ 🚨 越权域: ${r.forbidden.map((f) => `${f.domain}×${f.count}`).join(' ')}`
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

  const risky = results.filter((r) => r.forbidden.length)
  if (risky.length) {
    lines.push('')
    lines.push('🚨 越权域告警（这些 Bot 会把上下文送进外部引擎，人事/薪酬数据进去就收不回来）：')
    for (const r of risky) {
      lines.push(`   ${r.uid}：`)
      for (const f of r.forbidden) {
        lines.push(`     · ${f.domain}×${f.count} —— ${f.why}`)
        lines.push(`       例：${f.samples.join('  ')}`)
      }
    }
    lines.push('   处理：到开发者后台取消勾选，或确认该 App 确有此业务需要并单独记录例外。')
  }
  return lines.join('\n')
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv)
  if (args.help) {
    console.log('用法：node ops/verify-lark-scopes.mjs [--json] [--uid <uid>] [--profile <name>] [--require "a,b"]')
    console.log('可用 profile：')
    for (const p of listProfiles()) console.log(`  ${p.name.padEnd(18)} ${p.label}`)
    return 0
  }
  const tenants = await listTenants(args.uid)
  const results = []
  for (const t of tenants) {
    results.push(await probeTenant(t.uid, t.root, args.required))
  }
  if (args.json) {
    console.log(JSON.stringify({ ok: true, profile: args.profile || null, required: args.required, results }, null, 2))
  } else {
    console.log(render(results, args.required, args.profile))
  }
  return results.some((r) => !r.ok) ? 1 : 0
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)
if (invokedDirectly) {
  // ⚠️ 用 exitCode 而不是 process.exit()：stdout 是**管道**时写入是异步的，
  // process.exit() 会丢掉还没 flush 的部分。2026-08-01 实测：11 个租户的
  // --json 输出恰好在 65503 字节（64KB 缓冲）处被腰斩，而退出码仍是正常的
  // 1（「有租户不达标」），下游 JSON.parse 才报 Unterminated string。
  // **被截断的巡检结果看起来和正常结束一模一样**——这类静默截断最危险，
  // 因为它让「没发现问题」和「没读完数据」无法区分。
  // 重定向到文件时不会触发（文件写入是同步的），所以只在管道场景暴露。
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      console.error(`verify-lark-scopes failed: ${String(err?.message || err).slice(0, 200)}`)
      process.exitCode = 2
    })
}
