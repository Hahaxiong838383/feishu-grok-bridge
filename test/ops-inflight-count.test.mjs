/**
 * ops/inflight-count.py —— 重启闸门与 ExecStop drain 共用的在途探针。
 *
 * 2026-09-05 真机：healthz `runnerRpc.running=1`（杨平晨报正在 worker 里跑），
 * 探针却报 0（它只数 inflight/requested，任务真跑起来后那两个归零）→ 重启放行
 * → worker 8s 内被 SIGKILL → 用户晨报石沉大海。这里用**当天真实 healthz 形状**钉住。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const PROBE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ops', 'inflight-count.py')
const probe = (obj) => spawnSync('python3', [PROBE], { input: JSON.stringify(obj), encoding: 'utf8' }).stdout.trim()

/** 09:12 杨平真在跑时的形状：running=1 且不是孤儿（活子进程还在）。 */
const REAL = {
  runnerRpc: { apps: 18, requested: 0, running: 1, orphaned: 0, inflight: 0 },
  runnerWorker: { connected: true, workerPid: 400221 },
  workConcurrency: { active: 0, waiting: 0 },
  deliveryOutbox: { pending: 0 },
  liveGrokSessions: 0, activeSessions: 0, queueDepthTotal: 0,
}

test('worker 里正在跑的任务（runnerRpc.running）必须被计入在途', () => {
  assert.equal(probe(REAL), '1', '2026-09-05 09:12 就是这个形状被报成 0 后放行重启的')
})

test('孤儿不算在途：running=1 但 orphaned=1（11:3x 真实形状，被杀任务的残留记录）→ 0', () => {
  // orphaned ⊂ running；计入会让闸门永远拒绝重启，而重启恰好是清掉孤儿的办法。
  assert.equal(probe({ ...REAL, runnerRpc: { ...REAL.runnerRpc, running: 1, orphaned: 1 } }), '0')
  // 负锚：两个真在途 + 一个孤儿 → 2
  assert.equal(probe({ ...REAL, runnerRpc: { ...REAL.runnerRpc, running: 3, orphaned: 1 } }), '2')
})

test('liveGrokSessions 也计入', () => {
  assert.equal(probe({ ...REAL, runnerRpc: { ...REAL.runnerRpc, running: 0 }, liveGrokSessions: 2 }), '2')
})

test('负锚：全零真的报 0；非法输入报 unreachable 而不是 0', () => {
  assert.equal(probe({ ...REAL, runnerRpc: { ...REAL.runnerRpc, running: 0, orphaned: 0 } }), '0')
  const bad = spawnSync('python3', [PROBE], { input: 'not json', encoding: 'utf8' }).stdout.trim()
  assert.equal(bad, 'unreachable', '「探测失败」与「确实为 0」必须可区分')
})
