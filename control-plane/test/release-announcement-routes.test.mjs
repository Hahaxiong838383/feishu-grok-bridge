import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

async function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

test('更新公告内部路由真跑：鉴权、发布、按站点取件和 ACK 闭环', async () => {
  const repoRoot = new URL('../..', import.meta.url).pathname
  const dir = await mkdtemp(path.join(os.tmpdir(), 'h-release-routes-'))
  const dataDir = path.join(dir, 'data')
  await mkdir(dataDir, { recursive: true })
  await writeFile(path.join(dataDir, 'users.json'), JSON.stringify({
    users: {
      first: {
        uid: 'first', tenantKey: 'tenant-one', unionId: 'union-one', appId: 'app-old', openId: 'open-old', active: true,
        engine: 'grok', executionSite: 'dev198', lastActiveAt: '2026-08-05T00:00:00Z',
      },
      second: {
        uid: 'second', tenantKey: 'tenant-one', unionId: 'union-one', appId: 'app-new', openId: 'open-new', active: true,
        engine: 'kimi', executionSite: 'dev198', lastActiveAt: '2026-08-06T00:00:00Z',
      },
      mini: {
        uid: 'mini', tenantKey: 'tenant-two', unionId: 'union-two', appId: 'app-mini', openId: 'open-mini', active: true,
        engine: 'grok', executionSite: 'mini', lastActiveAt: '2026-08-06T00:00:00Z',
      },
    },
    persons: {},
  }))

  const stub = path.join(dir, 'stub-qrcode.mjs')
  await writeFile(stub, "export default { toDataURL: async () => 'data:,' }\n")
  const hook = path.join(dir, 'loader.mjs')
  await writeFile(hook, `
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
register(pathToFileURL(${JSON.stringify(path.join(dir, 'resolve-hook.mjs'))}))
`)
  await writeFile(path.join(dir, 'resolve-hook.mjs'), `
export async function resolve(specifier, context, next) {
  if (specifier === 'qrcode') return { url: ${JSON.stringify(new URL(`file://${dir}/stub-qrcode.mjs`).href)}, shortCircuit: true }
  return next(specifier, context)
}
`)

  const port = await freePort()
  const token = 'test-service-token-0123456789abcdefgh'
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['--import', hook, path.join(repoRoot, 'control-plane/server.mjs')], {
    env: {
      ...process.env,
      PORT: String(port), HOST: '127.0.0.1', BASE_URL: base, DATA_DIR: dataDir,
      SERVICE_TOKEN: token,
      SESSION_SECRET: 'test-session-secret-0123456789abcdefgh',
      VAULT_KEY_FILE: path.join(dataDir, '.vault-key'),
      ADMIN_PASSWORD: 'test-admin',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stdout.on('data', (chunk) => { stderr += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })

  try {
    let ready = false
    for (let index = 0; index < 120 && !ready; index += 1) {
      if (child.exitCode !== null) break
      try { await fetch(base, { signal: AbortSignal.timeout(500) }); ready = true } catch { await new Promise((resolve) => setTimeout(resolve, 100)) }
    }
    assert.ok(ready, `控制面没起来：${stderr.slice(-800)}`)
    const request = async (pathname, { method = 'GET', body, auth = true } = {}) => {
      const response = await fetch(`${base}${pathname}`, {
        method,
        headers: {
          ...(auth ? { Authorization: `Bearer ${token}` } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      })
      return { status: response.status, body: await response.json() }
    }

    assert.equal((await request('/internal/release-announcements/pending?site=dev198', { auth: false })).status, 401)
    const publish = await request('/internal/release-announcements/publish', {
      method: 'POST',
      body: {
        announcementId: 'release-route-test',
        title: '我要吐槽',
        purpose: '完成卡增加反馈入口',
        expectedEffect: '点击后直接进入问题表单',
        actionText: '去反馈',
        actionUrl: 'https://futurus.feishu.cn/share/base/form/form-token',
      },
    })
    assert.equal(publish.status, 201, JSON.stringify(publish.body))
    const pending = await request('/internal/release-announcements/pending?site=dev198')
    assert.equal(pending.status, 200)
    assert.equal(pending.body.pending.length, 1)
    assert.equal(pending.body.pending[0].uid, 'second')
    const ack = await request('/internal/release-announcements/ack', {
      method: 'POST',
      body: { ...pending.body.pending[0], messageId: 'message-route-1' },
    })
    assert.equal(ack.status, 200, JSON.stringify(ack.body))
    const after = await request('/internal/release-announcements/pending?site=dev198')
    assert.deepEqual(after.body.pending, [])
    const mini = await request('/internal/release-announcements/pending?site=mini')
    assert.equal(mini.body.pending.length, 1)
    assert.equal(mini.body.pending[0].uid, 'mini')
    assert.doesNotMatch(stderr, /is not defined/, stderr.slice(-500))
  } finally {
    child.kill('SIGKILL')
  }
})
