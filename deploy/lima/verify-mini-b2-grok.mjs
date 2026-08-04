#!/usr/bin/env node
import crypto from 'node:crypto'

import { loadUserRegistry, userCtx, usersFilePath, usersRootPath } from '../../lib/app-registry.mjs'
import { createControlClient, makeCredentialSync } from '../../lib/control-client.mjs'
import { createGrokRunner } from '../../lib/grok-runner.mjs'
import { ensureGrokModelPin, resolveSandboxSpec } from '../../lib/sandbox.mjs'

const uidIndex = process.argv.indexOf('--uid')
const uid = uidIndex >= 0 ? String(process.argv[uidIndex + 1] || '') : ''
if (!/^[A-Za-z0-9_.-]{1,64}$/.test(uid)) throw new Error('usage: --uid <uid>')

process.env.GROK_TIMEOUT_MS = process.env.H_B2_GROK_TIMEOUT_MS || '90000'
process.env.GROK_SHORT_MAX_TURNS = '4'
process.env.GROK_USER_MEMORY_FLAG = '0'
process.env.GROK_FORCE_MEMORY_ON_FULL = '0'
process.env.GROK_CONTINUE_ON_MAX_TURNS = '0'

const registry = await loadUserRegistry(usersFilePath(), { log: () => {} })
const user = registry?.users?.find((entry) => entry.uid === uid)
if (!user) throw new Error('uid not found in registry')
const ctx = userCtx(user, { usersRoot: usersRootPath() })
const sandbox = await resolveSandboxSpec(ctx)
const pin = await ensureGrokModelPin(sandbox, { desired: ctx.grokModel || null, log: () => {} })
sandbox.grokModelPinned = pin.pinned

const control = createControlClient({
  baseUrl: process.env.H_CONTROL_URL,
  token: process.env.H_CONTROL_TOKEN,
  site: 'mini',
  log: () => {},
})
const syncCredentials = makeCredentialSync({
  client: control,
  spec: sandbox,
  engine: 'grok',
  uid,
  log: () => {},
})
const entries = new Map()
const mapStore = {
  async resolveEntry({ sessionKey }) { return { entry: entries.get(sessionKey) || null } },
  async getEntry(sessionKey) { return entries.get(sessionKey) || null },
  async setEntry(sessionKey, value) { entries.set(sessionKey, value) },
}
const live = new Set()
const runner = createGrokRunner({
  log: () => {},
  liveTracker: live,
  archiveSessionDir: async () => {},
  extraEnv: {},
  engine: 'grok',
  sandbox,
  syncCredentials,
})

const nonce = `H-MINI-B2-${crypto.randomBytes(4).toString('hex').toUpperCase()}`
try {
  const reply = await runner.runGrok(`只回复这一行，不要解释：${nonce}`, {
    sessionKey: `mini-b2-preflight:${nonce}`,
    chatId: 'mini-b2-preflight',
    cwd: sandbox.cwdHost,
    mapStore,
    historyText: '',
    sessionRuntime: { registerChild() {}, wasStopRequested: () => false },
    taskMode: 'short',
    model: pin.pinned || null,
  })
  if (!String(reply).includes(nonce)) throw new Error('reply did not include acceptance nonce')
  console.log(JSON.stringify({ ok: true, uid, model: pin.pinned || null, replyChars: String(reply).length }))
} catch (error) {
  const message = String(error?.message || error)
    .replace(/Bearer\s+\S+/gi, 'Bearer ***')
    .replace(/[A-Za-z0-9_-]{100,}/g, '***')
    .slice(0, 220)
  console.error(JSON.stringify({ ok: false, uid, error: message }))
  process.exitCode = 1
}
