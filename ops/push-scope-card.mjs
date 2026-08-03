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
 * 发消息同款）。这里直接以租户 app 凭据换 tenant_access_token 裸发 —— 与
 * bridge 的 sendRawCard 同一 API、同一身份，只是不经 bridge 进程。
 *
 * 卡片回调（lark_reauth）由该租户 App 的 bridge 长连接接住 → 走
 * startLarkReauthChain，与用户自己发「权限」得到的卡完全同链路。
 *
 * 用法（dev198 仓根）：
 *   node ops/push-scope-card.mjs <uid> [<uid>…]
 *   node ops/push-scope-card.mjs --dry-run <uid>   # 只探测和构卡，不发送
 *
 * 隐私：appSecret / tenant token 只在内存，绝不打印；日志只含 uid、计数、message_id。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { buildScopeTableCard } from '../lib/lark-scope-card.mjs'
import { probeTenant } from './verify-lark-scopes.mjs'
import { resolveProfile } from './lark-scope-profiles.mjs'

const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const API_BASE = { feishu: 'https://open.feishu.cn', lark: 'https://open.larksuite.com' }

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const uids = args.filter((a) => !a.startsWith('--'))
if (!uids.length) {
  console.error('用法：node ops/push-scope-card.mjs [--dry-run] <uid> [<uid>…]')
  process.exit(2)
}

async function readAppBinding(uid) {
  const cfgPath = path.join(USERS_ROOT, uid, '.lark-cli', 'config.json')
  const cfg = JSON.parse(await fs.readFile(cfgPath, 'utf8'))
  const app = (cfg.apps || [])[0]
  if (!app?.appId || !app?.appSecret) throw new Error('config 缺 appId/appSecret')
  const bound = (app.users || [])[0]
  if (!bound?.userOpenId) throw new Error('config 缺绑定用户 userOpenId')
  return {
    appId: app.appId,
    appSecret: app.appSecret,
    openId: bound.userOpenId,
    userName: bound.userName || '',
    base: API_BASE[app.brand] || API_BASE.feishu,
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
  const userRoot = path.join(USERS_ROOT, uid)
  try {
    const binding = await readAppBinding(uid)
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
