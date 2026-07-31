import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createAuthSignalWatcher, parseAuthSignal } from '../lib/auth-signal.mjs'
import { createRunnerAdapter } from '../lib/runner-adapter.mjs'

const AUDIT = (cmd, authreq) =>
  `2026-07-31T02:00:00Z\tuid=u-x\tpid=9\tcmd=${cmd}${authreq ? `\tauthreq=${authreq}` : ''}\n`

test('① 解析 domain / scope / recommend 三种信号', () => {
  assert.deepEqual(parseAuthSignal(AUDIT('auth login --domain', 'domain:calendar')), {
    domains: ['calendar'], scopes: [], recommend: false,
  })
  assert.deepEqual(parseAuthSignal(AUDIT('auth login --domain', 'domain:calendar,slides')), {
    domains: ['calendar', 'slides'], scopes: [], recommend: false,
  })
  assert.deepEqual(parseAuthSignal(AUDIT('auth login --scope', 'scope:slides:presentation:read')), {
    domains: [], scopes: ['slides:presentation:read'], recommend: false,
  })
  assert.deepEqual(parseAuthSignal(AUDIT('auth login', 'recommend')), {
    domains: [], scopes: [], recommend: true,
  })
})

test('② 没有 authreq 的普通调用不产生信号', () => {
  assert.equal(parseAuthSignal(AUDIT('calendar +get --event-id')), null)
  assert.equal(parseAuthSignal(AUDIT('auth login --device-code --json')), null)
  assert.equal(parseAuthSignal(''), null)
})

test('③ 脏值/胡编的域要被丢掉，退回 recommend——脏值绝不外传给 CLI', () => {
  assert.deepEqual(parseAuthSignal(AUDIT('auth login --domain', 'domain:notarealdomain')), {
    domains: [], scopes: [], recommend: true,
  })
  assert.deepEqual(parseAuthSignal(AUDIT('auth login --scope', 'scope:这不是scope）。')), {
    domains: [], scopes: [], recommend: true,
  })
})

test('④ watcher 只看 start() 之后新增的部分', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'as-'))
  const log = path.join(dir, 'u.log')
  // start 之前就存在的记录不该被当成本次任务的信号
  await fs.writeFile(log, AUDIT('auth login --domain', 'domain:mail'))
  const seen = []
  const w = createAuthSignalWatcher({ logPath: log, intervalMs: 500, onSignal: (p) => seen.push(p) })
  await w.start()
  await new Promise((r) => setTimeout(r, 900))
  assert.deepEqual(seen, [], '历史记录不该触发')

  await fs.appendFile(log, AUDIT('auth login --domain', 'domain:calendar'))
  await new Promise((r) => setTimeout(r, 900))
  w.stop()
  assert.equal(seen.length, 1, '新增记录应触发一次')
  assert.deepEqual(seen[0].domains, ['calendar'])
  await fs.rm(dir, { recursive: true, force: true })
})

test('⑤ 一次 run 只发一次；stop 之后不再发', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'as-'))
  const log = path.join(dir, 'u.log')
  await fs.writeFile(log, '')
  const seen = []
  const w = createAuthSignalWatcher({ logPath: log, intervalMs: 300, onSignal: (p) => seen.push(p) })
  await w.start()
  await fs.appendFile(log, AUDIT('auth login', 'recommend'))
  await new Promise((r) => setTimeout(r, 600))
  await fs.appendFile(log, AUDIT('auth login --domain', 'domain:calendar'))
  await new Promise((r) => setTimeout(r, 600))
  w.stop()
  await fs.appendFile(log, AUDIT('auth login --domain', 'domain:mail'))
  await new Promise((r) => setTimeout(r, 600))
  assert.equal(seen.length, 1, `一次 run 只该发一次，实际 ${seen.length}`)
  await fs.rm(dir, { recursive: true, force: true })
})

test('⑥ 日志不存在 / 被截断都不许抛', async () => {
  const w = createAuthSignalWatcher({ logPath: '/definitely/missing-root/u.log', onSignal: () => {} })
  await w.start()
  await new Promise((r) => setTimeout(r, 300))
  w.stop()

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'as-'))
  const log = path.join(dir, 'u.log')
  await fs.writeFile(log, AUDIT('calendar +get') + AUDIT('calendar +get'))
  const seen = []
  const w2 = createAuthSignalWatcher({ logPath: log, intervalMs: 300, onSignal: (p) => seen.push(p) })
  await w2.start()
  await fs.writeFile(log, AUDIT('auth login', 'recommend')) // 截断变短
  await new Promise((r) => setTimeout(r, 700))
  w2.stop()
  assert.equal(seen.length, 1, '截断后应重置偏移并仍能读到新记录')
  await fs.rm(dir, { recursive: true, force: true })
})

// ── 端到端：这才是「机制真的在守」的证据 ─────────────────────────
test('⑦ 端到端：run 期间写审计记录 → onUserActionRequired 真被调到', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'as-'))
  const log = path.join(dir, 'u.log')
  await fs.writeFile(log, '')
  const requests = []
  const adapter = createRunnerAdapter({
    engine: 'grok',
    sandbox: { larkAuditLogHost: log },
    runner: {
      run: async () => {
        // 模拟 Bot 在任务中途撞授权墙、wrapper 写下记录
        await fs.appendFile(log, AUDIT('auth login --domain (failfast:platform-takeover)', 'domain:slides'))
        await new Promise((r) => setTimeout(r, 2600))
        return { text: 'done' }
      },
    },
  })
  await adapter.run({
    prompt: 'x',
    options: { onUserActionRequired: (req) => { requests.push(req); return { ok: true } } },
  })
  assert.equal(requests.length, 1, `应恰好触发一次，实际 ${requests.length}`)
  assert.equal(requests[0].kind, 'feishu_cli_auth')
  assert.equal(requests[0].source, 'audit-log')
  assert.deepEqual(requests[0].authPlan.domains, ['slides'])
  assert.equal(requests[0].url, '', 'url 必须留空——bridge 对 feishu_cli_auth 显式忽略它，实际用 broker 的 flow.url')
  await fs.rm(dir, { recursive: true, force: true })
})

test('⑧ H_AUTH_SIGNAL=0 能整条关掉', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'as-'))
  const log = path.join(dir, 'u.log')
  await fs.writeFile(log, '')
  const requests = []
  const prev = process.env.H_AUTH_SIGNAL
  process.env.H_AUTH_SIGNAL = '0'
  try {
    const adapter = createRunnerAdapter({
      engine: 'grok',
      sandbox: { larkAuditLogHost: log },
      runner: {
        run: async () => {
          await fs.appendFile(log, AUDIT('auth login', 'recommend'))
          await new Promise((r) => setTimeout(r, 1200))
          return { text: 'done' }
        },
      },
    })
    await adapter.run({ prompt: 'x', options: { onUserActionRequired: (r) => requests.push(r) } })
  } finally {
    if (prev === undefined) delete process.env.H_AUTH_SIGNAL
    else process.env.H_AUTH_SIGNAL = prev
  }
  assert.equal(requests.length, 0, '关掉之后不该有任何信号')
  await fs.rm(dir, { recursive: true, force: true })
})

test('⑨ 没有 sandbox（owner 路径）时零行为', async () => {
  const requests = []
  const adapter = createRunnerAdapter({
    engine: 'grok',
    runner: { run: async () => ({ text: 'ok' }) },
  })
  const r = await adapter.run({ prompt: 'x', options: { onUserActionRequired: (q) => requests.push(q) } })
  assert.equal(r.text, 'ok')
  assert.equal(requests.length, 0)
})
