#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'

async function loadEnvFile(file) {
  try {
    const text = await fs.readFile(file, 'utf8')
    for (const line of text.split('\n')) {
      const value = line.trim()
      if (!value || value.startsWith('#')) continue
      const index = value.indexOf('=')
      if (index < 1) continue
      const key = value.slice(0, index).trim()
      let entry = value.slice(index + 1).trim()
      if ((entry.startsWith('"') && entry.endsWith('"')) || (entry.startsWith("'") && entry.endsWith("'"))) {
        entry = entry.slice(1, -1)
      }
      if (process.env[key] === undefined) process.env[key] = entry
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

await loadEnvFile(path.resolve(process.env.H_ENV_FILE || '.env'))

const args = process.argv.slice(2)
const argValues = (flag) => args.flatMap((value, index) => (value === flag ? [String(args[index + 1] || '')] : []))
const requestedUids = new Set(
  [...argValues('--uid'), String(process.env.H_BOOTSTRAP_UIDS || '')]
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean),
)

const baseUrl = String(process.env.H_CONTROL_URL || '').replace(/\/$/, '')
const token = String(process.env.H_CONTROL_TOKEN || '')
const site = String(process.env.H_EXECUTION_SITE || '').trim()
const usersFile = path.resolve(process.env.H_USERS_FILE || 'data/users.json')
const usersRoot = path.resolve(process.env.H_USERS_ROOT || 'data/users')
const accountsFile = path.resolve(process.env.FEISHU_ACCOUNTS_FILE || 'data/accounts.json')

if (!baseUrl || !token || !site) throw new Error('H_CONTROL_URL, H_CONTROL_TOKEN and H_EXECUTION_SITE are required')

async function call(pathname) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.ok) throw new Error(data?.error || `HTTP ${response.status}`)
  return data
}

const payload = await call('/internal/users')
const users = (payload.users || []).filter((user) => {
  if (!user.active || !user.appId) return false
  const assigned = String(user.executionSite || 'dev198') === site
  return assigned || requestedUids.has(String(user.uid || ''))
})
const foundUids = new Set(users.map((user) => String(user.uid || '')))
const missing = [...requestedUids].filter((uid) => !foundUids.has(uid))
if (missing.length) throw new Error(`requested active uid not found: count=${missing.length}`)
if (!users.length) throw new Error(`no active apps assigned to execution site ${site}`)

const accounts = { accounts: {} }
for (const user of users) {
  const bot = await call(`/internal/bot-cred/${encodeURIComponent(user.appId)}`)
  if (!bot.account) throw new Error(`missing encrypted bot credential for uid=${user.uid}`)
  accounts.accounts[user.appId] = bot.account
  await fs.mkdir(path.join(usersRoot, user.uid, 'workspace'), { recursive: true, mode: 0o700 })
}

const registry = {
  ownerAppId: '__owner_not_on_this_site__',
  users: users.map((user) => ({
    uid: user.uid,
    name: user.name || user.uid,
    feishuOpenId: user.openId || '',
    appId: user.appId,
    engine: user.engine,
    org: user.org || null,
    orgLabel: user.orgLabel || '',
    botName: user.botName || '',
    role: user.role || 'member',
    executionSite: String(user.executionSite || 'dev198'),
  })),
}

for (const [file, content] of [
  [usersFile, registry],
  [accountsFile, accounts],
]) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp.${process.pid}`
  await fs.writeFile(tmp, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 })
  await fs.rename(tmp, file)
  await fs.chmod(file, 0o600)
}

console.log(JSON.stringify({
  ok: true,
  site,
  apps: users.length,
  prefetched: users.filter((user) => String(user.executionSite || 'dev198') !== site).length,
}))
