#!/usr/bin/env node
/**
 * P2b 批量推送权限对账卡（2026-08-03，契约 2026-08-03.5）。
 *
 * 给指定租户的**自己的 Bot** 主动推一张权限对账卡（带「重新授权」按钮）——
 * 用户随时点按钮即可走分批授权链把 token 补齐。设备流 600s 短效的坑在这里
 * 不存在：卡片本身不过期，**授权流是点按钮那一刻才创建的**（铁律 19 的
 * 「用户活跃时现开」由按钮天然满足）。
 *
 * 为什么不用 lark-cli 发：租户已被钉 strict-mode=user（P2a），host 侧 CLI 在
 * 该 HOME 下同样拒绝 bot 身份；而平台通知本来就该走 Bot 身份（bridge 日常
 * 发消息同款）。凭据取自 bridge 自己的 AES 存储（FEISHU_ACCOUNTS_FILE +
 * FEISHU_CREDENTIAL_SECRET，跑前 source .env）——⚠️ 别打 .lark-cli/config.json
 * 的主意：那里的 appSecret 是 lark-cli 自己的加密结构（dict 非明文），直接
 * 拿去换 token 必得 10003（2026-08-03 踩过）。
 *
 * 卡片回调（lark_reauth）由该租户 App 的 bridge 长连接接住 → 走
 * startLarkReauthChain，与用户自己发「权限」得到的卡完全同链路。
 *
 * 用法（dev198 仓根）：
 *   set -a; . ./.env; set +a
 *   node ops/push-scope-card.mjs <uid> [<uid>…]
 *   node ops/push-scope-card.mjs --dry-run <uid>   # 只探测和构卡，不发送
 *
 * 隐私：appSecret / tenant token 只在内存，绝不打印；日志只含 uid、计数、message_id。
 */
import path from 'node:path'
import { buildScopeTableCard } from '../lib/lark-scope-card.mjs'
import { loadAllCredentials, loadUserRegistry, usersFilePath, usersRootPath } from '../lib/app-registry.mjs'
import { probeTenant } from './verify-lark-scopes.mjs'
import { resolveProfile } from './lark-scope-profiles.mjs'

const API_BASE = { feishu: 'https://open.feishu.cn', lark: 'https://open.larksuite.com' }

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const uids = args.filter((a) => !a.startsWith('--'))
if (!uids.length) {
  console.error('用法：node ops/push-scope-card.mjs [--dry-run] <uid> [<uid>…]')
  process.exit(2)
}

const registry = await loadUserRegistry(usersFilePath())
if (!registry) {
  console.error('users.json 不可用——没有 uid→appId 映射，无法定位目标 Bot')
  process.exit(2)
}
// dry-run 只探测不发送，不需要解密凭据（也就不需要 .env）
const creds = dryRun ? [] : await loadAllCredentials(process.env)

function readAppBinding(uid) {
  const user = (registry.users || []).find((u) => String(u.uid) === uid)
  if (!user?.appId) throw new Error('users.json 里没有该 uid 或缺 appId')
  if (dryRun) return { appId: user.appId, userName: user.name || '' }
  const cred = creds.find((c) => c.appId === user.appId)
  if (!cred) throw new Error(`凭据库里没有 appId=${user.appId.slice(0, 12)}…`)
  if (!cred.openId) throw new Error('凭据缺绑定用户 openId（注册回调没存到）')
  return {
    appId: cred.appId,
    appSecret: cred.appSecret,
    openId: cred.openId,
    userName: user.name || '',
    base: API_BASE[cred.brand] || API_BASE.feishu,
  }
}

async function tenantToken(base, appId, appSecret) {
  const r = await fetch(`${base}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  })
  const d = await r.json()
  if (d.code !== 0 || !d.tenant_access_token) throw new Error(`tenant token 获取失败 code=${d.code}`)
  return d.tenant_access_token
}

async function sendCard(base, token, openId, card) {
  const r = await fetch(`${base}/open-apis/im/v1/messages?receive_id_type=open_id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      receive_id: openId,
      msg_type: 'interactive',
      content: JSON.stringify(card),
    }),
  })
  const d = await r.json()
  if (d.code !== 0) throw new Error(`发送失败 code=${d.code} msg=${String(d.msg || '').slice(0, 120)}`)
  return d.data?.message_id || '?'
}

const profile = resolveProfile('tenant-standard')
const requiredCount = profile.length
let failed = 0

for (const uid of uids) {
  const userRoot = path.join(usersRootPath(), uid)
  try {
    const binding = readAppBinding(uid)
    const probe = await probeTenant(uid, userRoot, profile)
    if (!probe?.reachable) {
      console.log(`❌ ${uid} 探测不可达（未授权过/token 失效）——这张卡发了也没有重新授权按钮，跳过。先走首次授权。`)
      failed++
      continue
    }
    const card = buildScopeTableCard({
      requiredCount,
      appScopeCount: probe.appScopeCount,
      tokenScopeCount: probe.tokenScopeCount,
      missingInApp: probe.missingInApp || [],
      grantableByReauth: probe.grantableByReauth || [],
      forbidden: probe.forbidden || [],
      consoleUrl: probe.consoleUrl || null,
    })
    const reauthN = (probe.grantableByReauth || []).length
    if (dryRun) {
      console.log(`🔎 ${uid} dry-run：app=${probe.appScopeCount} token=${probe.tokenScopeCount} 待重新授权=${reauthN}（不发送）`)
      continue
    }
    const token = await tenantToken(binding.base, binding.appId, binding.appSecret)
    const messageId = await sendCard(binding.base, token, binding.openId, card)
    console.log(
      `✅ ${uid}（${binding.userName || '?'}）已推送：app=${probe.appScopeCount} token=${probe.tokenScopeCount} 待重新授权=${reauthN} message_id=${messageId.slice(0, 28)}`,
    )
  } catch (err) {
    failed++
    console.log(`❌ ${uid} 失败：${String(err?.message || err).slice(0, 160)}`)
  }
}
process.exit(failed ? 1 : 0)
