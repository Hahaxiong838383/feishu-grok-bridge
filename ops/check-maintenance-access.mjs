#!/usr/bin/env node
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROUTES = [
  { role: 'preferred', alias: 'dev198', required: true },
  { role: 'secondary', alias: 'dev198-jump', required: true },
]
const LEGACY_ROUTE = { role: 'legacy', alias: 'dev198-frp', required: false }

const REMOTE_PROBE = `import json,socket,urllib.request
result={'hostname':socket.gethostname(),'health':{'available':False,'reason':'HEALTH_SNAPSHOT_UNAVAILABLE'}}
try:
 payload=json.load(urllib.request.urlopen('http://127.0.0.1:18765/healthz',timeout=4))
 apps=payload.get('apps')
 if isinstance(apps,dict) and isinstance(payload.get('executionSite'),str):
  result['health']={'available':True,'executionSite':payload['executionSite'],'appCount':len(apps),'connectedApps':sum(app.get('connected') is True for app in apps.values())}
except Exception:
 pass
print(json.dumps(result))
`

function executeCommand(command, args, { input = '', timeoutMs = 15_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let finished = false
    const finish = (result) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolve({ ...result, stdout, stderr })
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ code: null, error: 'SSH_TIMEOUT' })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('error', () => finish({ code: null, error: 'SSH_EXECUTION_UNAVAILABLE' }))
    child.on('close', (code) => finish({ code }))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

function parseConfiguration(text) {
  return Object.fromEntries(String(text).split('\n').map((line) => {
    const separator = line.indexOf(' ')
    return separator > 0 ? [line.slice(0, separator), line.slice(separator + 1)] : []
  }).filter((item) => item.length === 2))
}

function classifySshFailure(result) {
  if (result.error) return result.error
  if (/host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(result.stderr || '')) return 'SSH_HOST_KEY_REJECTED'
  if (/permission denied/i.test(result.stderr || '')) return 'SSH_AUTHENTICATION_FAILED'
  return 'SSH_CONNECTION_UNAVAILABLE'
}

export async function checkMaintenanceAccess({
  expectedHostname,
  sshConfig = '',
  timeoutMs = 15_000,
  includeLegacyFrp = false,
  execute = executeCommand,
  now = () => Date.now(),
} = {}) {
  if (!expectedHostname || !/^[A-Za-z0-9._-]{1,120}$/.test(expectedHostname)) throw new Error('expected hostname is required')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 60_000) throw new Error('invalid SSH timeout')
  if (typeof includeLegacyFrp !== 'boolean') throw new Error('invalid legacy route option')
  const selectedRoutes = includeLegacyFrp ? [...ROUTES, LEGACY_ROUTE] : ROUTES
  const configArgs = sshConfig ? ['-F', sshConfig] : []
  const results = await Promise.all(selectedRoutes.map(async (route) => {
    const base = { ...route, configurationRead: false, loginAttempted: false, available: null }
    const configuration = await execute('ssh', ['-G', ...configArgs, route.alias], { timeoutMs })
    if (configuration.code !== 0) return { ...base, failureKind: 'snapshot_unavailable', reason: 'SSH_CONFIGURATION_UNAVAILABLE' }
    const values = parseConfiguration(configuration.stdout)
    const routing = { hostname: values.hostname, port: values.port, proxyjump: values.proxyjump || 'none' }
    const proxyCommandAbsent = !values.proxycommand || values.proxycommand === 'none'
    let correctRoute = false
    if (route.role === 'preferred') correctRoute = /^10\.10\.10\.\d+$/.test(values.hostname || '') && values.port === '22' && routing.proxyjump === 'none' && proxyCommandAbsent
    if (route.role === 'secondary') {
      const jumpConfig = await execute('ssh', ['-G', ...configArgs, 'mini-mesh'], { timeoutMs })
      if (jumpConfig.code !== 0) return { ...base, configurationRead: true, routing, failureKind: 'snapshot_unavailable', reason: 'JUMP_CONFIGURATION_UNAVAILABLE' }
      const jumpValues = parseConfiguration(jumpConfig.stdout)
      correctRoute = jumpConfig.code === 0 && /^192\.168\.61\.\d+$/.test(values.hostname || '') && values.port === '22' && routing.proxyjump === 'mini-mesh' && /^10\.10\.10\.\d+$/.test(jumpValues.hostname || '') && (!jumpValues.proxycommand || jumpValues.proxycommand === 'none') && (!jumpValues.proxyjump || jumpValues.proxyjump === 'none') && proxyCommandAbsent
    }
    if (route.role === 'legacy') correctRoute = Boolean(values.hostname && values.hostname !== route.alias && values.port === '22198')
    if (!correctRoute) return { ...base, configurationRead: true, routing, available: false, failureKind: 'criterion_mismatch', reason: 'UNEXPECTED_MAINTENANCE_ROUTE' }
    const startedAt = now()
    const probe = await execute('ssh', [...configArgs, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectionAttempts=1', '-o', `ConnectTimeout=${Math.max(1, Math.floor(timeoutMs / 1_000))}`, route.alias, 'python3 -'], { input: REMOTE_PROBE, timeoutMs })
    const observed = { ...base, configurationRead: true, loginAttempted: true, routing, elapsedMs: Math.max(0, now() - startedAt) }
    if (probe.code !== 0) return { ...observed, failureKind: 'snapshot_unavailable', reason: classifySshFailure(probe) }
    let payload
    try { payload = JSON.parse(probe.stdout) } catch { return { ...observed, failureKind: 'snapshot_unavailable', reason: 'SSH_RESULT_INVALID_JSON' } }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.hostname !== 'string') return { ...observed, failureKind: 'snapshot_unavailable', reason: 'SSH_RESULT_HOSTNAME_MISSING' }
    if (payload.hostname !== expectedHostname) return { ...observed, available: false, failureKind: 'criterion_mismatch', reason: 'SSH_TARGET_IDENTITY_MISMATCH' }
    if (payload.health?.available === true && payload.health.executionSite !== 'dev198') return { ...observed, available: false, failureKind: 'criterion_mismatch', reason: 'SSH_EXECUTION_SITE_MISMATCH' }
    const completeHealth = payload.health?.available === true && typeof payload.health.executionSite === 'string' && [payload.health.appCount, payload.health.connectedApps].every((value) => Number.isSafeInteger(value) && value >= 0) && payload.health.connectedApps <= payload.health.appCount
    const health = completeHealth
      ? { available: true, executionSite: payload.health.executionSite, appCount: payload.health.appCount, connectedApps: payload.health.connectedApps }
      : { available: false, reason: payload.health?.available === true ? 'HEALTH_SNAPSHOT_SCHEMA_INVALID' : 'HEALTH_SNAPSHOT_UNAVAILABLE' }
    return { ...observed, available: true, authenticated: true, identityMatched: true, health }
  }))
  const required = results.filter((route) => route.required)
  return {
    version: 2,
    maintenanceTransport: 'mesh',
    legacyFrpIncluded: includeLegacyFrp,
    checkedAt: new Date(now()).toISOString(),
    vantage: 'administrator_device',
    ready: required.every((route) => route.available === true),
    allRoutesAvailable: results.every((route) => route.available === true),
    summary: {
      routes: results.length,
      loginAttempts: results.filter((route) => route.loginAttempted).length,
      available: results.filter((route) => route.available === true).length,
      snapshotUnavailable: results.filter((route) => route.failureKind === 'snapshot_unavailable').length,
      criterionMismatch: results.filter((route) => route.failureKind === 'criterion_mismatch').length,
      required: required.length,
      requiredAvailable: required.filter((route) => route.available === true).length,
    },
    routes: results,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const option = (name) => {
    const position = args.indexOf(name)
    return position < 0 ? '' : args[position + 1] || ''
  }
  try {
    const result = await checkMaintenanceAccess({
      expectedHostname: option('--expected-host'),
      sshConfig: option('--ssh-config'),
      timeoutMs: Number(option('--timeout-ms') || 15_000),
      includeLegacyFrp: args.includes('--include-legacy-frp'),
    })
    console.log(JSON.stringify(result, null, 2))
    process.exitCode = result.ready ? 0 : 1
  } catch (error) {
    console.error(JSON.stringify({ ready: false, error: String(error.message).slice(0, 120) }))
    process.exitCode = 2
  }
}
