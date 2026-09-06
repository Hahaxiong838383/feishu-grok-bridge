/** ops/worker-busy.py：只数 worker 侧在途；派发保持里排队（requested/inflight）不算；孤儿不算。 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const PROBE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ops', 'worker-busy.py')
const probe = (obj) => spawnSync('python3', [PROBE], { input: JSON.stringify(obj), encoding: 'utf8' }).stdout.trim()

test('保持期间排队的请求（requested=2, inflight=2）不算 worker 在途 → 0', () => {
  assert.equal(probe({ runnerRpc: { requested: 2, running: 0, orphaned: 0, inflight: 2 }, runnerWorker: { active: 0, children: 0 }, workConcurrency: { active: 2 } }), '0')
})

test('worker 真在跑：active=1 或 running−orphaned>0 → 计入；孤儿不算', () => {
  assert.equal(probe({ runnerRpc: { requested: 0, running: 1, orphaned: 0 }, runnerWorker: { active: 1, children: 1 } }), '3')
  assert.equal(probe({ runnerRpc: { requested: 0, running: 1, orphaned: 1 }, runnerWorker: { active: 0, children: 0 } }), '0')
  assert.equal(probe('nope'), 'unreachable', 'JSON 字符串不是对象 → unreachable')
  assert.equal(spawnSync('python3', [PROBE], { input: '{bad', encoding: 'utf8' }).stdout.trim(), 'unreachable')
})
