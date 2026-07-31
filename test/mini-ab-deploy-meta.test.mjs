import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  deployVersion,
  loadDeployMeta,
  normalizeDeployMeta,
  writeDeployMeta,
} from '../lib/deploy-meta.mjs'

test('部署元数据只暴露白名单字段并可生成代码清单', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-deploy-meta-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, 'lib'), { recursive: true })
  await fs.mkdir(path.join(root, 'workspace'), { recursive: true })
  await fs.mkdir(path.join(root, 'node_modules'), { recursive: true })
  await fs.writeFile(path.join(root, 'bridge.mjs'), 'export const ok = true\n')
  await fs.writeFile(path.join(root, 'lib', 'a.mjs'), 'export default 1\n')
  await fs.writeFile(path.join(root, '.env'), 'SECRET=never-count\n')
  await fs.writeFile(path.join(root, 'workspace', 'private.txt'), 'never-count\n')
  await fs.writeFile(path.join(root, 'node_modules', 'native.node'), 'never-count\n')

  const written = await writeDeployMeta(root, {
    commit: '08074df08dae3363877290ce194e82883166448e',
    branch: 'codex/h-mini-ab-poc',
    sourceHost: 'dev198',
    dirty: true,
    secret: 'must-not-leak',
  })
  assert.equal(written.fileCount, 2)
  assert.match(written.manifestSha256, /^[0-9a-f]{64}$/)
  assert.equal(deployVersion(written), '08074df08dae+dirty')

  const raw = JSON.parse(await fs.readFile(path.join(root, '.deploy-meta.json'), 'utf8'))
  assert.equal(raw.secret, undefined)
  assert.equal(raw.fileCount, 2)
  assert.equal((await loadDeployMeta(root)).available, true)
})

test('非法或缺失部署元数据不会泄露原始内容', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-deploy-meta-invalid-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  assert.deepEqual(await loadDeployMeta(root), { available: false, reason: 'missing' })
  await fs.writeFile(path.join(root, '.deploy-meta.json'), '{"commit":"bad","token":"secret"}\n')
  assert.deepEqual(await loadDeployMeta(root), { available: false, reason: 'invalid' })
  assert.equal(normalizeDeployMeta({ commit: '/Users/private' }), null)
})
