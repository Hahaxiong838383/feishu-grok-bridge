/**
 * worker 重启状态（2026-09-06 Phase 0 第 4 项）——healthz.workerRestart 的数据源。
 * 全部来自 workspace/.state 下的小文件（deploy / ops/worker-restart.sh / 夜间 timer 写），
 * bridge 只读；带 5 s 缓存，健康探针再频繁也不会打爆磁盘。
 */
import fs from 'node:fs'
import path from 'node:path'

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}
function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim() || null
  } catch {
    return null
  }
}

export function readWorkerRestartState(stateDir, { now = Date.now } = {}) {
  const hold = readJson(path.join(stateDir, 'runner-dispatch-hold.json'))
  const holdUntil = hold ? Date.parse(hold.until || '') : NaN
  return {
    deployedCommit: readText(path.join(stateDir, 'worker-deployed-commit')),
    pending: readJson(path.join(stateDir, 'worker-restart-pending.json')),
    nightlyLast: readJson(path.join(stateDir, 'worker-nightly-last.json')),
    dispatchHold: hold
      ? { reason: hold.reason || null, until: hold.until || null, active: Number.isFinite(holdUntil) && holdUntil > now() }
      : null,
  }
}

export function createWorkerRestartStateReader(stateDir, { ttlMs = 5_000, now = Date.now } = {}) {
  let cached = null
  let cachedAt = 0
  return () => {
    const t = now()
    if (!cached || t - cachedAt > ttlMs) {
      cached = readWorkerRestartState(stateDir, { now })
      cachedAt = t
    }
    return cached
  }
}
