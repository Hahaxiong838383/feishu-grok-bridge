import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

async function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

function cookieFrom(response) {
  return String(response.headers.get('set-cookie') || '').split(';')[0]
}

test('Ontology 独立密码只授权 Ontology 页面与专属 API', async (t) => {
  const serverPath = new URL('../server.mjs', import.meta.url).pathname
  const root = await mkdtemp(path.join(os.tmpdir(), 'h-ontology-auth-'))
  const dataDir = path.join(root, 'data')
  await mkdir(dataDir, { recursive: true })
  await writeFile(path.join(dataDir, 'users.json'), JSON.stringify({ users: {}, persons: {} }))
  t.after(() => rm(root, { recursive: true, force: true }))

  const stub = path.join(root, 'stub-qrcode.mjs')
  await writeFile(stub, "export default { toDataURL: async () => 'data:,' }\n")
  const resolveHook = path.join(root, 'resolve-hook.mjs')
  await writeFile(resolveHook, `
export async function resolve(specifier, context, next) {
  if (specifier === 'qrcode') return { url: ${JSON.stringify(new URL(`file://${stub}`).href)}, shortCircuit: true }
  return next(specifier, context)
}
`)
  const loader = path.join(root, 'loader.mjs')
  await writeFile(loader, `
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
register(pathToFileURL(${JSON.stringify(resolveHook)}))
`)

  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['--import', loader, serverPath], {
    env: {
      ...process.env,
      HOST: '127.0.0.1', PORT: String(port), BASE_URL: base, DATA_DIR: dataDir,
      SESSION_SECRET: 'test-session-secret-0123456789abcdefgh',
      SERVICE_TOKEN: 'test-service-token-0123456789abcdefgh',
      VAULT_KEY_FILE: path.join(dataDir, '.vault-key'),
      ADMIN_PASSWORD: 'h-admin-password',
      COMPANY_ONTOLOGY_PASSWORD: 'ontology-password',
      COMPANY_ONTOLOGY_STATUS_BASE_URL: 'http://127.0.0.1:9',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk })
  child.stderr.on('data', (chunk) => { logs += chunk })
  t.after(() => child.kill('SIGTERM'))

  const deadline = Date.now() + 10_000
  let ready = false
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/healthz`)
      if (response.ok) { ready = true; break }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(ready, true, logs.slice(-1000))

  const loginPage = await fetch(`${base}/admin/company-ontology`)
  assert.equal(loginPage.status, 200)
  assert.match(await loginPage.text(), /Ontology 独立访问密码/)

  const wrong = await fetch(`${base}/admin/company-ontology/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'wrong' }),
  })
  assert.equal(wrong.status, 401)

  const ontologyLogin = await fetch(`${base}/admin/company-ontology/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'ontology-password' }),
  })
  assert.equal(ontologyLogin.status, 200)
  const ontologyCookie = cookieFrom(ontologyLogin)
  assert.match(ontologyCookie, /^hont=/)

  const ontologyPage = await fetch(`${base}/admin/company-ontology`, { headers: { Cookie: ontologyCookie } })
  assert.equal(ontologyPage.status, 200)
  const ontologyHtml = await ontologyPage.text()
  assert.match(ontologyHtml, /退出 Ontology/)
  assert.doesNotMatch(ontologyHtml, /返回 H 控制台/)

  const ontologyApi = await fetch(`${base}/admin/api/company-ontology/approvals`, { headers: { Cookie: ontologyCookie } })
  assert.equal(ontologyApi.status, 200)
  assert.equal((await ontologyApi.json()).ok, true)

  const hAdminPage = await fetch(`${base}/admin`, { headers: { Cookie: ontologyCookie } })
  assert.equal(hAdminPage.status, 200)
  assert.match(await hAdminPage.text(), /管理员登录/)

  const hRuntimeApi = await fetch(`${base}/admin/api/runtime`, { headers: { Cookie: ontologyCookie } })
  assert.equal(hRuntimeApi.status, 401)

  const adminLogin = await fetch(`${base}/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'h-admin-password' }),
  })
  assert.equal(adminLogin.status, 200)
  const adminCookie = cookieFrom(adminLogin)
  assert.match(adminCookie, /^hadm=/)
  const adminOntology = await fetch(`${base}/admin/company-ontology`, { headers: { Cookie: adminCookie } })
  assert.equal(adminOntology.status, 200)
  assert.match(await adminOntology.text(), /返回 H 控制台/)
})
