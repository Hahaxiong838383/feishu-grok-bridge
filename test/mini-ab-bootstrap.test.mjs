import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'

const execFileAsync = promisify(execFile)

test('execution-site bootstrap can prefetch one dev198 user without activating it on Mini', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-mini-bootstrap-'))
  const usersFile = path.join(root, 'users.json')
  const accountsFile = path.join(root, 'accounts.json')
  const usersRoot = path.join(root, 'users')
  const server = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer control-test')
    res.setHeader('content-type', 'application/json')
    if (req.url === '/internal/users') {
      res.end(JSON.stringify({
        ok: true,
        users: [{
          uid: 'u-prefetch',
          name: 'Test User',
          appId: 'cli_prefetch',
          openId: 'ou_test',
          engine: 'grok',
          active: true,
          executionSite: 'dev198',
        }],
      }))
      return
    }
    if (req.url === '/internal/bot-cred/cli_prefetch') {
      res.end(JSON.stringify({
        ok: true,
        account: { appId: 'cli_prefetch', encrypted: 'fake-ciphertext' },
      }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ ok: false, error: 'not found' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await fs.rm(root, { recursive: true, force: true })
  })

  const address = server.address()
  const { stdout } = await execFileAsync(process.execPath, ['scripts/bootstrap-execution-site.mjs', '--uid', 'u-prefetch'], {
    cwd: path.resolve(new URL('..', import.meta.url).pathname),
    env: {
      ...process.env,
      H_ENV_FILE: path.join(root, 'missing.env'),
      H_CONTROL_URL: `http://127.0.0.1:${address.port}`,
      H_CONTROL_TOKEN: 'control-test',
      H_EXECUTION_SITE: 'mini',
      H_USERS_FILE: usersFile,
      H_USERS_ROOT: usersRoot,
      FEISHU_ACCOUNTS_FILE: accountsFile,
    },
  })

  const result = JSON.parse(stdout)
  assert.deepEqual(result, { ok: true, site: 'mini', apps: 1, prefetched: 1 })
  assert.ok(!stdout.includes('u-prefetch'))
  const registry = JSON.parse(await fs.readFile(usersFile, 'utf8'))
  assert.equal(registry.users[0].executionSite, 'dev198')
  assert.equal(registry.ownerAppId, '__owner_not_on_this_site__')
  const accounts = JSON.parse(await fs.readFile(accountsFile, 'utf8'))
  assert.equal(accounts.accounts.cli_prefetch.encrypted, 'fake-ciphertext')
  assert.equal((await fs.stat(accountsFile)).mode & 0o777, 0o600)
  assert.ok((await fs.stat(path.join(usersRoot, 'u-prefetch', 'workspace'))).isDirectory())
})
