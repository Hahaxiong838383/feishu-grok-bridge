import path from 'node:path'
import { spawn } from 'node:child_process'

const TRUSTED_VERIFICATION_PATHS = new Map([
  ['accounts.feishu.cn', '/oauth/v1/device/verify'],
  ['accounts.larksuite.com', '/oauth/v1/device/verify'],
])

function isTrustedVerificationUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:'
      && !url.username
      && !url.password
      && !url.port
      && TRUSTED_VERIFICATION_PATHS.get(url.hostname) === url.pathname
      && url.searchParams.has('user_code')
      && url.searchParams.has('flow_id')
  } catch {
    return false
  }
}

export function parseLarkAuthStart(raw) {
  let data
  try {
    data = JSON.parse(String(raw || '').trim())
  } catch {
    throw new Error('lark auth start returned invalid JSON')
  }
  const deviceCode = String(data.device_code || '')
  const url = String(data.verification_url || data.verification_uri_complete || '')
  const expiresIn = Math.max(60, Number(data.expires_in || 600))
  if (!deviceCode || !isTrustedVerificationUrl(url)) {
    throw new Error('lark auth start missing device code or verification URL')
  }
  return { deviceCode, url, expiresIn }
}

function cliEnv(userRoot) {
  const nodeBin = path.join(process.env.HOME || '/home/chuan', '.local', 'node', 'bin')
  return {
    HOME: userRoot,
    PATH: `${nodeBin}:/usr/bin:/bin`,
    LANG: 'C.UTF-8',
    LARK_CLI_NO_PROXY: '1',
  }
}

function runCli({ cliBin, userRoot, args, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cliBin, args, {
      env: cliEnv(userRoot),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
      if (stdout.length > 64_000) stdout = stdout.slice(-64_000)
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > 16_000) stderr = stderr.slice(-16_000)
    })
    child.on('error', (err) => finish(reject, err))
    child.on('close', (code) => {
      if (code === 0) finish(resolve, stdout)
      else finish(reject, new Error(`lark auth CLI exit ${code}: ${stderr.slice(-240)}`))
    })
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 2000).unref?.()
      finish(reject, new Error('lark auth CLI timeout'))
    }, timeoutMs)
    timer.unref?.()
  })
}

export function createLarkAuthBroker({
  cliBin = process.env.LARK_CLI_BIN || path.join(process.env.HOME || '/home/chuan', '.local', 'node', 'bin', 'lark-cli'),
  run = runCli,
  now = () => Date.now(),
  log = () => {},
} = {}) {
  const active = new Map()

  async function notify(record, result) {
    await Promise.allSettled(
      [...record.listeners].map((listener) => Promise.resolve().then(() => listener(result))),
    )
  }

  async function start({
    uid,
    userRoot,
    domains = [],
    scopes = [],
    recommend = false,
    onComplete = () => {},
  }) {
    if (!uid || !userRoot) throw new Error('lark auth broker requires uid and userRoot')
    const normalizedDomains = [...new Set(domains.map(String).filter(Boolean))].sort()
    const normalizedScopes = [...new Set(scopes.map(String).filter(Boolean))].sort()
    const useRecommend = Boolean(recommend || (!normalizedDomains.length && !normalizedScopes.length))
    const flowKey = `${uid}:${normalizedDomains.join(',')}:${normalizedScopes.join(',')}:${useRecommend ? 'recommend' : 'exact'}`
    const existing = active.get(flowKey)
    if (existing && existing.expiresAt > now() + 30_000) {
      existing.listeners.add(onComplete)
      return { url: existing.url, expiresAt: existing.expiresAt, reused: true }
    }

    const output = await run({
      cliBin,
      userRoot,
      args: [
        'auth',
        'login',
        ...(normalizedDomains.length ? ['--domain', normalizedDomains.join(',')] : []),
        ...(normalizedScopes.length ? ['--scope', normalizedScopes.join(',')] : []),
        ...(useRecommend ? ['--recommend'] : []),
        '--no-wait',
        '--json',
      ],
      timeoutMs: 20_000,
    })
    const flow = parseLarkAuthStart(output)
    const record = {
      url: flow.url,
      expiresAt: now() + flow.expiresIn * 1000,
      listeners: new Set([onComplete]),
    }
    active.set(flowKey, record)
    log('lark auth flow started', `uid=${uid}`, `expires=${flow.expiresIn}s`)

    void run({
      cliBin,
      userRoot,
      args: ['auth', 'login', '--device-code', flow.deviceCode, '--json'],
      timeoutMs: (flow.expiresIn + 30) * 1000,
    })
      .then(async () => {
        if (active.get(flowKey) === record) active.delete(flowKey)
        log('lark auth flow completed', `uid=${uid}`)
        await notify(record, { ok: true })
      })
      .catch(async (err) => {
        if (active.get(flowKey) === record) active.delete(flowKey)
        log('lark auth flow failed', `uid=${uid}`, String(err.message || err).slice(0, 120))
        await notify(record, { ok: false })
      })
      .catch(() => {})

    return { url: flow.url, expiresAt: record.expiresAt, reused: false }
  }

  return { start }
}
