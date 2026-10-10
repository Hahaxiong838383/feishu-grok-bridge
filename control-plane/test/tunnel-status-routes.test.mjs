import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

async function availablePort() {
  const server = net.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

async function httpFixture(context, maintenanceTransport = 'frp') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'h-tunnel-status-routes-'))
  const dataDir = path.join(directory, 'data')
  await fs.mkdir(dataDir, { recursive: true })
  let mode = 'healthy'
  let connections = 0
  const sshServer = net.createServer((connection) => {
    connections += 1
    if (mode === 'healthy') connection.end('SSH-2.0-isolated-test\r\n')
    else connection.destroy()
  })
  await new Promise((resolve) => sshServer.listen(0, '127.0.0.1', resolve))
  const port = await availablePort()
  const stub = path.join(directory, 'stub-qrcode.mjs')
  const hook = path.join(directory, 'hook.mjs')
  const loader = path.join(directory, 'loader.mjs')
  await fs.writeFile(stub, "export default { toDataURL: async () => 'data:,' }\n")
  await fs.writeFile(loader, `export async function resolve(specifier, context, next) {\nif (specifier === 'qrcode') return { url: ${JSON.stringify(new URL(`file://${stub}`).href)}, shortCircuit: true };\nreturn next(specifier, context);\n}\n`)
  await fs.writeFile(hook, `import { register } from 'node:module'; import { pathToFileURL } from 'node:url'; register(pathToFileURL(${JSON.stringify(loader)}));\n`)
  const token = 'isolated-tunnel-test-service-token-0123456789'
  const child = spawn(process.execPath, ['--import', hook, new URL('../server.mjs', import.meta.url).pathname], {
    env: {
      ...process.env,
      PORT: String(port), HOST: '127.0.0.1', BASE_URL: `http://127.0.0.1:${port}`,
      DATA_DIR: dataDir, VAULT_KEY_FILE: path.join(dataDir, '.vault-key'),
      SERVICE_TOKEN: token, SESSION_SECRET: 'isolated-tunnel-test-session-secret-0123456789', ADMIN_PASSWORD: 'isolated-test',
      H_TUNNEL_PROBE_HOST: '127.0.0.1', H_TUNNEL_PROBE_PORT: String(sshServer.address().port),
      H_TUNNEL_PROBE_INTERVAL_MS: '1000', H_TUNNEL_PROBE_TIMEOUT_MS: '200',
      H_TUNNEL_PROBE_FAILS: '3', H_TUNNEL_PROBE_RECOVERIES: '2', H_TUNNEL_PROBE_STALE_MS: '5000',
      H_MAINTENANCE_TRANSPORT: maintenanceTransport,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk })
  child.stderr.on('data', (chunk) => { logs += chunk })
  context.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise((resolve) => child.once('close', resolve))
      child.kill('SIGTERM')
      await closed
    }
    await new Promise((resolve) => sshServer.close(resolve))
    await fs.rm(directory, { recursive: true, force: true })
  })
  const base = `http://127.0.0.1:${port}`
  async function request(pathname, authenticated = true) {
    const response = await fetch(base + pathname, {
      headers: authenticated ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(1_000),
    })
    return { status: response.status, body: await response.json() }
  }
  async function waitFor(predicate) {
    const deadline = Date.now() + 8_000
    while (Date.now() < deadline) {
      try {
        const snapshot = (await request('/internal/tunnel-status')).body.tunnel
        if (snapshot && predicate(snapshot)) return snapshot
      } catch {}
      if (child.exitCode !== null) break
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    assert.fail('expected tunnel observation not reached; ' + logs.slice(-600))
  }
  return { request, waitFor, setMode: value => { mode = value }, getConnections: () => connections, getLogs: () => logs }
}

test('隧道状态真 HTTP：鉴权、最新失败、防抖断开和两次成功恢复共同闭环', { timeout: 25_000 }, async (context) => {
  const { request, waitFor, setMode, getLogs } = await httpFixture(context)
  const healthy = await waitFor((snapshot) => snapshot.status === 'healthy')
  assert.equal(healthy.schemaVersion, 2)
  assert.equal(healthy.lastProbeOk, true)
  assert.ok(healthy.consecutiveSuccesses >= healthy.recoveryThreshold)
  assert.equal(healthy.backupVerification.observed, false)
  assert.equal(healthy.backupVerification.status, 'unknown')
  assert.equal((await request('/internal/tunnel-status', false)).status, 401)
  const publicHealth = await request('/healthz', false)
  assert.equal(publicHealth.status, 200)
  assert.equal(publicHealth.body.tunnel.schemaVersion, 2)
  setMode('down')
  const degraded = await waitFor((snapshot) => snapshot.status === 'degraded')
  assert.equal(degraded.ok, true)
  assert.equal(degraded.lastProbeOk, false)
  const down = await waitFor((snapshot) => snapshot.status === 'down')
  assert.equal(down.down, true)
  assert.ok(down.confirmedFailureCount >= down.failThreshold)
  assert.notEqual(down.firstFailureAt, down.since)
  setMode('healthy')
  const recovering = await waitFor((snapshot) => snapshot.status === 'recovering')
  assert.equal(recovering.down, true)
  assert.equal(recovering.ok, false)
  assert.equal(recovering.consecutiveSuccesses, 1)
  const recovered = await waitFor((snapshot) => snapshot.status === 'healthy')
  assert.equal(recovered.down, false)
  assert.ok(recovered.consecutiveSuccesses >= recovered.recoveryThreshold)
  assert.doesNotMatch(getLogs(), /is not defined|isolated-tunnel-test-service-token/)
})

test('Mesh 退役状态通过真实 HTTP 回读，旧 TCP 零调用，不能标成健康或故障', { timeout: 15_000 }, async (context) => {
  const { request, waitFor, getConnections } = await httpFixture(context, 'mesh')
  const snapshot = await waitFor(value => value.status === 'retired')
  assert.equal(snapshot.enabled, false)
  assert.equal(snapshot.maintenanceTransport, 'mesh')
  assert.equal(snapshot.ok, null)
  assert.equal(snapshot.down, false)
  assert.equal(snapshot.lastProbeAt, null)
  assert.equal(snapshot.backupVerification.observed, false)
  assert.equal((await request('/internal/tunnel-status', false)).status, 401)
  await new Promise(resolve => setTimeout(resolve, 1100))
  assert.equal(getConnections(), 0)
  const health = await request('/healthz', false)
  assert.equal(health.status, 200)
  assert.equal(health.body.tunnel.status, 'retired')
  assert.equal(health.body.ok, true)
})
