import { spawn } from 'node:child_process'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const COMPANY_H_ENGINE_WORKER_VERSION = '2026-08-12.1'

function required(value, name, minLength = 1) {
  const text = String(value || '').trim()
  if (text.length < minLength) throw new Error(`${name} is required`)
  return text
}

async function exists(file, mode = fsConstants.F_OK) {
  try {
    await fs.access(file, mode)
    return true
  } catch {
    return false
  }
}

export function loadWorkerConfig(env = process.env) {
  const home = String(env.H_ENGINE_WORKER_HOME || env.HOME || '/home/chuan')
  const credentialMode = String(env.H_ENGINE_WORKER_CREDENTIAL_MODE || 'existing-h-platform-oauth').trim()
  if (!['existing-h-platform-oauth', 'company-dedicated-oauth', 'cpa-api-key'].includes(credentialMode)) {
    throw new Error('H_ENGINE_WORKER_CREDENTIAL_MODE is invalid')
  }
  const provider = String(env.H_ENGINE_WORKER_PROVIDER || (credentialMode === 'cpa-api-key' ? 'cpa-openai-compatible' : 'xai-oauth')).trim()
  const model = String(env.H_ENGINE_WORKER_MODEL || '').trim()
  return {
    host: String(env.H_ENGINE_WORKER_HOST || '127.0.0.1'),
    port: Math.max(1, Number(env.H_ENGINE_WORKER_PORT || 19090)),
    secret: required(env.H_ENGINE_WORKER_SECRET, 'H_ENGINE_WORKER_SECRET', 32),
    grokBin: String(env.GROK_BIN || `${env.HOME}/.grok/bin/grok`),
    grokHome: String(env.GROK_HOME || `${home}/.grok`),
    home,
    credentialMode,
    provider,
    model,
    grokModel: String(env.H_ENGINE_WORKER_GROK_MODEL || model).trim(),
    apiKey: String(env.CPA_API_KEY || '').trim(),
    workspace: String(env.H_ENGINE_WORKER_WORKSPACE || '/srv/h-platform/company-agent-worker'),
    proxyUrl: String(env.H_ENGINE_WORKER_PROXY_URL || '').trim(),
    maxClockSkewMs: Math.max(10_000, Number(env.H_ENGINE_WORKER_MAX_CLOCK_SKEW_MS || 300_000)),
    maxBodyBytes: Math.max(4096, Number(env.H_ENGINE_WORKER_MAX_BODY_BYTES || 262_144)),
    maxOutputBytes: Math.max(4096, Number(env.H_ENGINE_WORKER_MAX_OUTPUT_BYTES || 2_097_152)),
    timeoutMs: Math.max(10_000, Number(env.H_ENGINE_WORKER_TIMEOUT_MS || 120_000)),
    maxConcurrency: Math.max(1, Number(env.H_ENGINE_WORKER_MAX_CONCURRENCY || 2)),
  }
}

async function readBody(request, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('payload too large'), { statusCode: 413, code: 'payload_too_large' })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function json(response, statusCode, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(body)
}

function authenticate({ headers, body, config, now }) {
  const timestamp = String(headers['x-h-engine-timestamp'] || '')
  const signature = String(headers['x-h-engine-signature'] || '')
  const timestampNumber = Number(timestamp)
  if (!Number.isFinite(timestampNumber) || Math.abs(now() - timestampNumber) > config.maxClockSkewMs) return false
  const expected = createHmac('sha256', config.secret).update(`${timestamp}.${body}`).digest('hex')
  if (signature.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
}

function nonNegativeInteger(value) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null
}

function firstInteger(...values) {
  for (const value of values) {
    const parsed = nonNegativeInteger(value)
    if (parsed !== null) return parsed
  }
  return null
}

function parseUsage(payload) {
  const response = payload?.response && typeof payload.response === 'object' ? payload.response : null
  const usage = payload?.usage && typeof payload.usage === 'object'
    ? payload.usage
    : response?.usage && typeof response.usage === 'object' ? response.usage : null
  if (!usage || payload?.usage_is_incomplete === true || payload?.usageIsIncomplete === true
    || usage.usage_is_incomplete === true || usage.usageIsIncomplete === true) {
    throw Object.assign(new Error('Grok usage readback is missing or incomplete'), { code: 'runtime_usage_readback_missing' })
  }

  let promptTokens = firstInteger(usage.prompt_tokens, usage.promptTokens)
  if (promptTokens === null) {
    const inputTokens = firstInteger(usage.input_tokens, usage.inputTokens)
    const cacheReadTokens = firstInteger(usage.cache_read_input_tokens, usage.cacheReadInputTokens) ?? 0
    const cacheCreationTokens = firstInteger(usage.cache_creation_input_tokens, usage.cacheCreationInputTokens) ?? 0
    if (inputTokens !== null) promptTokens = inputTokens + cacheReadTokens + cacheCreationTokens
  }
  const completionTokens = firstInteger(
    usage.completion_tokens,
    usage.completionTokens,
    usage.output_tokens,
    usage.outputTokens,
  )
  const reportedTotal = firstInteger(usage.total_tokens, usage.totalTokens)
  if (promptTokens === null || completionTokens === null) {
    throw Object.assign(new Error('Grok usage token fields are missing'), { code: 'runtime_usage_readback_missing' })
  }
  const totalTokens = reportedTotal ?? promptTokens + completionTokens
  if (totalTokens !== promptTokens + completionTokens) {
    throw Object.assign(new Error('Grok usage token total is inconsistent'), { code: 'runtime_usage_readback_invalid' })
  }

  const explicitCostMicros = firstInteger(usage.estimated_cost_micros, usage.estimatedCostMicros)
  const costTicks = firstInteger(payload?.total_cost_usd_ticks, payload?.totalCostUsdTicks)
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    estimatedCostMicros: explicitCostMicros ?? (costTicks === null ? 0 : Math.ceil(costTicks / 10_000)),
  }
}

function parseGrokResult(stdout) {
  let payload
  try {
    payload = JSON.parse(String(stdout || '').trim())
  } catch {
    throw Object.assign(new Error('Grok returned invalid JSON'), { code: 'runtime_failed' })
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.type === 'error') {
    throw Object.assign(new Error('Grok returned an error result'), { code: 'runtime_failed' })
  }
  const reply = String(payload.text ?? payload.response?.text ?? payload.response?.output_text ?? '').trim()
  if (!reply) throw Object.assign(new Error('Grok returned an empty reply'), { code: 'runtime_failed' })
  return { reply, usage: parseUsage(payload) }
}

async function runtimeReady(config) {
  if (!(await exists(config.grokBin, fsConstants.X_OK))) return { ready: false, reason: 'grok_bin_missing' }
  const credentialMode = config.credentialMode || 'existing-h-platform-oauth'
  if (credentialMode === 'cpa-api-key') {
    if (String(config.apiKey || '').length < 16) return { ready: false, reason: 'cpa_api_key_missing' }
    if (!(await exists(path.join(config.grokHome, 'config.toml'), fsConstants.R_OK))) return { ready: false, reason: 'grok_config_missing' }
    if (!config.grokModel || !config.model) return { ready: false, reason: 'grok_model_missing' }
  } else if (!(await exists(path.join(config.grokHome, 'auth.json'), fsConstants.R_OK))) {
    return { ready: false, reason: 'grok_auth_missing' }
  }
  if (!(await exists(config.workspace, fsConstants.W_OK))) return { ready: false, reason: 'worker_workspace_missing' }
  return {
    ready: true,
    credentialMode,
    provider: config.provider || (credentialMode === 'cpa-api-key' ? 'cpa-openai-compatible' : 'xai-oauth'),
    model: config.model || null,
    workerVersion: COMPANY_H_ENGINE_WORKER_VERSION,
  }
}

function runGrok({ prompt, config, spawnFn = spawn }) {
  return new Promise(async (resolve, reject) => {
    const requestDir = path.join(config.workspace, '.requests')
    await fs.mkdir(requestDir, { recursive: true, mode: 0o700 })
    const promptFile = path.join(requestDir, `${randomUUID()}.txt`)
    await fs.writeFile(promptFile, prompt, { mode: 0o600 })
    const args = [
      '--disable-web-search',
      '--no-memory',
      '--no-subagents',
      '--permission-mode', 'dontAsk',
      '--max-turns', '1',
      '--output-format', 'json',
      '--prompt-file', promptFile,
    ]
    if (config.grokModel) args.unshift('--model', config.grokModel)
    const child = spawnFn(config.grokBin, args, {
      cwd: config.workspace,
      env: {
        PATH: '/home/chuan/.grok/bin:/home/chuan/.local/node/bin:/usr/local/bin:/usr/bin:/bin',
        HOME: config.home,
        GROK_HOME: config.grokHome,
        ALL_PROXY: config.proxyUrl,
        HTTPS_PROXY: config.proxyUrl,
        HTTP_PROXY: config.proxyUrl,
        NO_PROXY: '127.0.0.1,localhost,192.168.61.0/24,10.9.1.0/24,.feishu.cn',
        LANG: 'C.UTF-8',
        LC_ALL: 'C.UTF-8',
        ...(config.apiKey ? { CPA_API_KEY: config.apiKey } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = Buffer.alloc(0)
    let stderr = Buffer.alloc(0)
    let settled = false
    const cleanup = () => fs.rm(promptFile, { force: true }).catch(() => {})
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      settle(Object.assign(new Error('H Engine worker timed out'), { code: 'runtime_timeout' }))
    }, config.timeoutMs)
    timer.unref?.()

    function collect(current, chunk) {
      const next = Buffer.concat([current, chunk])
      if (next.length > config.maxOutputBytes) {
        child.kill('SIGTERM')
        settle(Object.assign(new Error('H Engine output exceeded limit'), { code: 'runtime_output_limit' }))
        return current
      }
      return next
    }

    function settle(error, value) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      if (error) reject(error)
      else resolve(value)
    }

    child.stdout.on('data', (chunk) => { stdout = collect(stdout, chunk) })
    child.stderr.on('data', (chunk) => { stderr = collect(stderr, chunk) })
    child.on('error', (error) => settle(error))
    child.on('close', (code) => {
      if (settled) return
      if (code !== 0) {
        settle(Object.assign(new Error(`Grok exited with code ${code}: ${stderr.toString('utf8').slice(-300)}`), { code: 'runtime_failed' }))
        return
      }
      try {
        settle(null, parseGrokResult(stdout.toString('utf8')))
      } catch (error) {
        settle(error)
      }
    })
  })
}

export function createCompanyHEngineWorker({ config, spawnFn = spawn, now = () => Date.now(), logger = () => {} } = {}) {
  let active = 0
  return http.createServer(async (request, response) => {
    try {
      if (request.method === 'GET' && request.url === '/healthz') {
        json(response, 200, { ok: true, status: 'live', active, workerVersion: COMPANY_H_ENGINE_WORKER_VERSION })
        return
      }
      if (request.method === 'GET' && request.url === '/readyz') {
        const readiness = await runtimeReady(config)
        json(response, readiness.ready ? 200 : 503, readiness)
        return
      }
      if (request.method !== 'POST' || request.url !== '/v1/infer') {
        json(response, 404, { ok: false, status: 'not_found' })
        return
      }
      const body = await readBody(request, config.maxBodyBytes)
      if (!authenticate({ headers: request.headers, body, config, now })) {
        json(response, 403, { ok: false, status: 'forbidden' })
        return
      }
      if (active >= config.maxConcurrency) {
        json(response, 429, { ok: false, status: 'worker_busy' })
        return
      }
      const input = JSON.parse(body)
      const prompt = String(input?.prompt || '').trim()
      if (!prompt || prompt.length > config.maxBodyBytes) {
        json(response, 400, { ok: false, status: 'invalid_request' })
        return
      }
      active += 1
      try {
        const result = await runGrok({ prompt, config, spawnFn })
        json(response, 200, {
          ok: true,
          status: 'completed',
          reply: result.reply,
          runtime: {
            credentialMode: config.credentialMode || 'existing-h-platform-oauth',
            provider: config.provider || 'xai-oauth',
            model: config.model || null,
            workerVersion: COMPANY_H_ENGINE_WORKER_VERSION,
            usage: result.usage,
          },
        })
      } finally {
        active -= 1
      }
    } catch (error) {
      logger('company H Engine worker failed', String(error?.code || error?.message || error).slice(0, 160))
      json(response, error?.statusCode || 500, { ok: false, status: String(error?.code || 'runtime_failed') })
    }
  })
}

export async function main() {
  const config = loadWorkerConfig()
  const logger = (...args) => console.error(new Date().toISOString(), ...args)
  await fs.mkdir(config.workspace, { recursive: true, mode: 0o700 })
  const server = createCompanyHEngineWorker({ config, logger })
  server.listen(config.port, config.host, () => logger(`company H Engine worker listening on ${config.host}:${config.port}`))
  const shutdown = () => server.close(() => process.exit(0))
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main()
