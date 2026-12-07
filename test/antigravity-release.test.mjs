import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { workerDependencyTree } from '../scripts/worker-deps.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const runtime = 'ops/antigravity/seat-runtime'
const helpers = ['personal_documents.py', 'read_xlsx.py'].map(name => runtime + '/' + name)

test('席位发布包逐个校验两个实际执行的 Python 文件', async t => {
  const staged = await mkdtemp(path.join(os.tmpdir(), 'h-seat-release-'))
  t.after(() => rm(staged, { recursive: true, force: true }))
  const files = new Set(['bridge.mjs', 'runner-worker.mjs'].flatMap(entry => workerDependencyTree(root, entry)))
  const expectedFiles = [...new Set([...files, ...helpers])].sort()
  const digest = createHash('sha256')
  for (const file of expectedFiles) {
    const destination = path.join(staged, file)
    await mkdir(path.dirname(destination), { recursive: true })
    await copyFile(path.join(root, file), destination)
    digest.update(file).update('\0').update(createHash('sha256').update(await readFile(destination)).digest())
  }
  const verify = () => spawnSync(process.execPath, [path.join(root, runtime, 'verify-release.mjs'), root, staged], { encoding: 'utf8' })
  const complete = verify()
  assert.equal(complete.status, 0, complete.stderr)
  const receipt = JSON.parse(complete.stdout)
  assert.equal(receipt.files, expectedFiles.length)
  assert.equal(receipt.sha256, digest.digest('hex'))
  for (const helper of helpers) {
    const file = path.join(staged, helper)
    await unlink(file)
    const missing = verify()
    assert.notEqual(missing.status, 0, '缺件仍通过 ' + helper)
    assert.ok(missing.stderr.includes(helper))
    await writeFile(file, '# different release\n')
    const modified = verify()
    assert.notEqual(modified.status, 0, '内容不符仍通过 ' + helper)
    assert.ok(modified.stderr.includes(helper))
    await copyFile(path.join(root, helper), file)
    assert.ok(files.has(helper), '执行器依赖清单遗漏 ' + helper)
  }
  assert.equal(verify().stdout, complete.stdout)
})
