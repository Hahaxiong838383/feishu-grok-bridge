#!/usr/bin/env node
/**
 * H 平台内测用户管理：激活 / 停用 / 列表。
 * 改 /srv/h-platform/users.json（+ 预建用户沙箱目录）。改后 **需重启 bridge** 生效
 * （app-registry 只在启动时读 users.json）。
 *
 * 用法：
 *   node scripts/h-user.mjs list
 *   node scripts/h-user.mjs activate <uid> <appId> <feishuOpenId> [grok|kimi]
 *   node scripts/h-user.mjs deactivate <uid>
 *   node scripts/h-user.mjs engine <uid> <grok|kimi>
 *
 * 校验：appId 必须已在 accounts 库（Ryan 先扫码建 Bot，凭据才会入库），且不得
 * 等于 ownerAppId（owner 锚定，防止误把 owner 当普通用户）。
 */
import fs from 'node:fs'
import path from 'node:path'

const USERS = process.env.H_USERS_FILE || '/srv/h-platform/users.json'
const ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const ACCOUNTS =
  process.env.FEISHU_ACCOUNTS_FILE ||
  '/home/chuan/feishu-qr-login-module/.data/feishu-accounts.json'

function die(msg) {
  console.error(`✗ ${msg}`)
  process.exit(1)
}
function load(file, dflt) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT' && dflt !== undefined) return dflt
    die(`读取 ${file} 失败: ${e.message}`)
  }
}
function saveUsers(d) {
  const tmp = `${USERS}.tmp.${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify(d, null, 2)}\n`)
  fs.renameSync(tmp, USERS)
}
function accountIds() {
  const a = load(ACCOUNTS, { accounts: {} })
  return new Set(Object.keys(a.accounts || {}))
}
function findUser(d, uid) {
  return d.users.find((u) => u.uid === uid)
}

const [cmd, ...rest] = process.argv.slice(2)
const d = load(USERS, { ownerAppId: '', users: [] })

if (cmd === 'list' || !cmd) {
  console.log(`ownerAppId: ${d.ownerAppId}`)
  console.log(`users (${d.users.length}):`)
  for (const u of d.users) {
    const state = u.appId ? '✅ active' : '⏸  parked'
    console.log(
      `  ${state}  ${u.uid.padEnd(12)} engine=${u.engine || 'grok'}  appId=${u.appId || '(none)'}  openId=${u.feishuOpenId || '(none)'}`,
    )
  }
  process.exit(0)
}

if (cmd === 'activate') {
  // 用法: activate <uid> <appId> [feishuOpenId] [grok|kimi]
  // feishuOpenId 可省略 → 自动从 accounts 库该 appId 的 openId 取（扫码人的 openId）。
  const [uid, appId, a3, a4] = rest
  if (!uid || !appId) die('用法: activate <uid> <appId> [feishuOpenId] [grok|kimi]')
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(uid)) die(`uid 非法: ${uid}`)
  if (appId === d.ownerAppId) die(`appId=${appId} 是 ownerAppId，禁止当普通用户激活`)
  const acc = load(ACCOUNTS, { accounts: {} }).accounts || {}
  if (!acc[appId]) {
    die(`appId=${appId} 不在 accounts 库 — 该用户还没扫码建 Bot（先扫码，凭据入库后再激活）`)
  }
  // 第 3 参若是 grok/kimi，说明省略了 openId
  let feishuOpenId = a3
  let engine = a4 || 'grok'
  if (a3 === 'grok' || a3 === 'kimi') {
    engine = a3
    feishuOpenId = ''
  }
  if (!feishuOpenId) feishuOpenId = acc[appId].openId || ''
  if (!feishuOpenId) die(`accounts 里 ${appId} 无 openId，请显式传 feishuOpenId`)
  if (!['grok', 'kimi'].includes(engine)) die(`engine 必须 grok/kimi，收到 ${engine}`)
  let u = findUser(d, uid)
  if (!u) {
    u = { uid, name: uid, createdAt: new Date().toISOString() }
    d.users.push(u)
  }
  u.appId = appId
  u.feishuOpenId = feishuOpenId
  u.engine = engine
  saveUsers(d)
  // 预建沙箱工作区（bridge 启动时也会建，这里提前避免首条消息等待）
  fs.mkdirSync(path.join(ROOT, uid, 'workspace'), { recursive: true })
  console.log(`✅ 已激活 ${uid} (engine=${engine}, appId=${appId})`)
  console.log(`⚠️  需重启 bridge 生效: systemctl --user restart feishu-grok-bridge`)
  process.exit(0)
}

if (cmd === 'deactivate') {
  const [uid] = rest
  if (!uid) die('用法: deactivate <uid>')
  const u = findUser(d, uid)
  if (!u) die(`未找到 uid=${uid}`)
  u.appId = ''
  saveUsers(d)
  console.log(`⏸  已停用 ${uid}（appId 清空，park）`)
  console.log(`⚠️  需重启 bridge 生效: systemctl --user restart feishu-grok-bridge`)
  process.exit(0)
}

if (cmd === 'engine') {
  const [uid, engine] = rest
  if (!uid || !['grok', 'kimi'].includes(engine)) die('用法: engine <uid> <grok|kimi>')
  const u = findUser(d, uid)
  if (!u) die(`未找到 uid=${uid}`)
  u.engine = engine
  saveUsers(d)
  console.log(`✅ ${uid} engine → ${engine}（重启 bridge 生效）`)
  process.exit(0)
}

die(`未知命令: ${cmd}（list|activate|deactivate|engine）`)
