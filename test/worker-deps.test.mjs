/** scripts/worker-deps.mjs：依赖树含 worker 入口与 grok-runner、含 package.json，不含 bridge.mjs。 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { PROTOCOL_CRITICAL, workerDependencyTree } from '../scripts/worker-deps.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('依赖树：含 runner-worker.mjs / lib/grok-runner.mjs / 协议文件 / package.json；不含 bridge.mjs', () => {
  const tree = workerDependencyTree(ROOT)
  for (const must of ['runner-worker.mjs', 'lib/grok-runner.mjs', 'lib/runner-worker-ipc.mjs', 'lib/runner-rpc.mjs', 'package.json', 'package-lock.json']) {
    assert.ok(tree.includes(must), `缺 ${must}`)
  }
  assert.equal(tree.includes('bridge.mjs'), false)
  for (const p of PROTOCOL_CRITICAL) assert.ok(tree.includes(p), `协议文件 ${p} 必须在树里`)
  assert.deepEqual(tree, [...tree].sort(), '输出有序（deploy 用 comm 对撞）')
})

test('CLI：一行一个路径，与函数输出一致', () => {
  const out = spawnSync('node', [path.join(ROOT, 'scripts', 'worker-deps.mjs')], { encoding: 'utf8' })
  assert.equal(out.status, 0, out.stderr)
  assert.deepEqual(out.stdout.trim().split('\n'), workerDependencyTree(ROOT))
})
