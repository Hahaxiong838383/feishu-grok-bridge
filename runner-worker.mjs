#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createControlClient, makeCredentialSync } from './lib/control-client.mjs'
import { createGrokRunner } from './lib/grok-runner.mjs'
import { createLiveSessionTracker, createArchiveHelpers } from './lib/grok-session.mjs'
import { createKimiRunner } from './lib/kimi-runner.mjs'
import { createOmpRunner } from './lib/omp-runner.mjs'
import { createRunnerAdapter } from './lib/runner-adapter.mjs'
import { createSegmentedDocumentRoute } from './lib/segmented-document-route.mjs'
import { createRunnerRpcWorker } from './lib/runner-rpc.mjs'
import { createRunnerWorkerServer } from './lib/runner-worker-ipc.mjs'
import { isOmpEngine } from './lib/sandbox.mjs'
import { SessionMapStore } from './lib/session-map.mjs'
import { createSessionRuntime } from './lib/session-runtime.mjs'
import { installSafeProcessHandlers } from './lib/safe-logger.mjs'
import { startEnvHotReload } from './lib/env-hot-reload.mjs'

const SOURCE_ROOT = path.dirname(fileURLToPath(import.meta.url))
const ROOT = process.env.H_BRIDGE_STATE_ROOT || SOURCE_ROOT
const privateLabels = new Set()

async function loadEnvFile(filePath) {
  try {
    const text = await fs.readFile(filePath, 'utf8')
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const index = trimmed.indexOf('=')
      if (index <= 0) continue
      const key = trimmed.slice(0, index).trim()
      let value = trimmed.slice(index + 1).trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      if (process.env[key] === undefined) process.env[key] = value
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

function log(...args) {
  const line = args.map(String).join(' ')
  let safe = line
    .replace(/uid=[^\s]+/gi, 'uid=[redacted]')
    .replace(/(?:https?|file):\/\/\S+/gi, '[redacted-url]')
  for (const label of privateLabels) safe = safe.replaceAll(label, '[redacted-id]')
  console.log(`[${new Date().toISOString()}] runner-worker ${safe}`)
}

await loadEnvFile(path.join(ROOT, '.env'))
// 2026-09-06 Phase 0：.env 热加载（grok-runner 的 uid 门在本进程按调用时刻读 process.env）
if (process.env.H_ENV_HOT_RELOAD !== '0') {
  startEnvHotReload({ file: path.join(ROOT, '.env'), intervalMs: Number(process.env.H_ENV_HOT_RELOAD_MS || 15_000), log })
}

const controlClient = createControlClient({
  baseUrl: process.env.H_CONTROL_URL,
  token: process.env.H_CONTROL_TOKEN,
  log,
})

async function createAppExecutor(config = {}) {
  if (config.uid) privateLabels.add(String(config.uid))
  const engine = String(config.engine || 'grok')
  const sandbox = config.sandbox || null
  const sessionRuntime = createSessionRuntime()
  const mapStore = new SessionMapStore(String(config.sessionMapPath || path.join(ROOT, 'workspace', '.session-map.json')), { log })
  const liveTracker = createLiveSessionTracker()
  // v1.51.0 · owner（sandbox=null）的 grok 也接凭据通道：uid 固定 'owner'，
  // 控制面 /internal/creds/owner 返回管理台绑定的自定义端点（未绑定时
  // xai:null，grok-runner 的 owner 分支静默 fall through 走本机 auth.json）。
  // makeCredentialSync 的 grok 分支不读 spec，传 null 安全（kimi/omp 才用）。
  const isOwnerGrok = !sandbox && String(config.kind || '') === 'owner' && engine === 'grok'
  const syncCredentials = engine !== 'antigravity' && (sandbox || isOwnerGrok) && controlClient.enabled
    ? makeCredentialSync({
        client: controlClient,
        spec: sandbox,
        engine,
        uid: isOwnerGrok ? 'owner' : String(config.uid || sandbox.uid || ''),
        log,
      })
    : null
  const archiveSessionDir = createArchiveHelpers({
    root: ROOT,
    log,
    grokHomeDir: sandbox?.grokHomeHost,
    memorySink: !sandbox,
  }).archiveSessionDir
  const runner = engine === 'antigravity'
    ? await (await import('./lib/antigravity-runner.mjs')).qualifiedSeatRunner(
        {...config, antigravityEngine:controlClient.antigravityEngine}, SOURCE_ROOT, controlClient.fetchSchedules)
    : sandbox && engine === 'kimi'
    ? createKimiRunner({ log, liveTracker, sandbox, extraEnv: config.extraEnv || {}, syncCredentials })
    : sandbox && isOmpEngine(engine)
      ? createOmpRunner({ log, liveTracker, sandbox, extraEnv: config.extraEnv || {}, syncCredentials })
      : createGrokRunner({
          log,
          liveTracker,
          readGrokMode: config.kind === 'user' && engine === 'grok' && config.executionSite === 'dev198'
            ? async sender => {
                if (!sender || sender !== config.boundOpenId || !config.appId || config.uid !== sandbox?.uid)
                  throw Error('Grok 助手绑定已变化，请刷新')
                const state = await controlClient.grokMode({op:'get',uid:config.uid,appId:config.appId,actor:sender})
                if (!state?.ok) throw Error('无法核对 Grok 执行模式')
                return state.mode
              } : null,
          archiveSessionDir,
          extraEnv: config.extraEnv || {},
          engine,
          sandbox,
          syncCredentials,
        })
  const documentRoute = createSegmentedDocumentRoute({
    config, syncCredentials,
    file: process.env.H_SQLITE_STATE_FILE || path.join(ROOT, 'workspace', '.state', 'h-state.v1.sqlite'),
  })
  const adapter = createRunnerAdapter({ engine, runner: documentRoute.wrapRunner(runner), sandbox, sessionRuntime, log })
  const worker = createRunnerRpcWorker({ adapter, defaultOptions: { sessionRuntime, mapStore } })
  return {
    execute: (method, args) => documentRoute.execute(worker.execute, method, args),
    dispose: async () => {
      documentRoute.stop()
      for (const key of sessionRuntime.listKeys()) sessionRuntime.stop(key)
    },
  }
}

const socketPath = process.env.H_RUNNER_WORKER_SOCKET || path.join(ROOT, 'workspace', '.runner-worker', 'worker.sock')
const server = await createRunnerWorkerServer({
  socketPath,
  createAppExecutor,
  heartbeatMs: Number(process.env.H_RUNNER_WORKER_HEARTBEAT_MS || 1_000),
  callbackTimeoutMs: Number(process.env.H_RUNNER_WORKER_CALLBACK_TIMEOUT_MS || 30_000),
  log,
})

log('ready', `socket=${socketPath}`, `pid=${process.pid}`)

let shuttingDown = false
async function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  log('shutdown', signal)
  await server.close().catch((error) => log('close fail', String(error?.message || error).slice(0, 160)))
}

// 未捕获拒绝/异常也只打安全字段（默认处理器会 dump 整个第三方错误对象）。
// 保留原有崩溃语义：仍然 exit(1)，由 systemd 拉起。
installSafeProcessHandlers({ log })

process.on('SIGINT', () => shutdown('SIGINT').finally(() => process.exit(0)))
process.on('SIGTERM', () => shutdown('SIGTERM').finally(() => process.exit(0)))
