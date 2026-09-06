/** lib/worker-restart-state.mjs：读三份状态文件 + 派发保持是否有效 + 缓存。 */
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createWorkerRestartStateReader, readWorkerRestartState } from '../lib/worker-restart-state.mjs'

test('无文件 → 全 null；有文件 → 读出；保持过期 → active=false', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-wrs-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  assert.deepEqual(readWorkerRestartState(dir), { deployedCommit: null, pending: null, nightlyLast: null, dispatchHold: null })
  await fsp.writeFile(path.join(dir, 'worker-deployed-commit'), 'abc123\n')
  await fsp.writeFile(path.join(dir, 'worker-restart-pending.json'), JSON.stringify({ commit: 'def456', reason: 'deploy', files: ['lib/grok-runner.mjs'] }))
  const now = 1_757_000_000_000
  await fsp.writeFile(path.join(dir, 'runner-dispatch-hold.json'), JSON.stringify({ reason: 'worker restart', until: new Date(now + 60_000).toISOString() }))
  const s = readWorkerRestartState(dir, { now: () => now })
  assert.equal(s.deployedCommit, 'abc123')
  assert.equal(s.pending.commit, 'def456')
  assert.equal(s.dispatchHold.active, true)
  const later = readWorkerRestartState(dir, { now: () => now + 61_000 })
  assert.equal(later.dispatchHold.active, false, '过期的保持不算生效（脚本被杀也不会永久卡派发）')
})

test('reader 缓存 5 s：期间文件变化不反映，过期后刷新', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-wrs-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  let clock = 1_757_000_000_000
  const read = createWorkerRestartStateReader(dir, { now: () => clock })
  assert.equal(read().deployedCommit, null)
  await fsp.writeFile(path.join(dir, 'worker-deployed-commit'), 'zzz')
  assert.equal(read().deployedCommit, null, '缓存内不变')
  clock += 6_000
  assert.equal(read().deployedCommit, 'zzz')
})
