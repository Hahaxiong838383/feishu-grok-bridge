import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

test('Mini Node 22 可按需启用 node:sqlite，子服务继承父进程 execArgv', async () => {
  const install = await fs.readFile(new URL('../poc/mini-ab/deploy/install-mini.sh', import.meta.url), 'utf8')
  const supervisor = await fs.readFile(new URL('../poc/mini-ab/supervisor.mjs', import.meta.url), 'utf8')
  assert.match(install, /--experimental-sqlite/)
  assert.match(install, /import\("node:sqlite"\)/)
  assert.match(supervisor, /\.\.\.process\.execArgv/)
})
