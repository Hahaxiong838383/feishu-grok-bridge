/**
 * Single-instance lock for one Feishu appId.
 * Stale locks (dead pid) are reclaimed.
 */
import fs from 'node:fs'
import path from 'node:path'

function isPidAlive(pid) {
  if (!pid || !Number.isFinite(Number(pid))) return false
  try {
    process.kill(Number(pid), 0)
    return true
  } catch {
    return false
  }
}

/**
 * @param {string} lockPath
 * @param {{ appId: string, brand?: string }} meta
 * @returns {{ ok: true, release: () => void } | { ok: false, existing: object, message: string }}
 */
export function acquireAppLock(lockPath, meta) {
  const dir = path.dirname(lockPath)
  fs.mkdirSync(dir, { recursive: true })

  if (fs.existsSync(lockPath)) {
    let existing = {}
    try {
      existing = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
    } catch {
      existing = {}
    }
    if (existing.pid && isPidAlive(existing.pid)) {
      // Same process re-entry (tests) is ok
      if (Number(existing.pid) === process.pid) {
        return {
          ok: true,
          release: () => releaseAppLock(lockPath, process.pid),
        }
      }
      return {
        ok: false,
        existing,
        message: `Another feishu-grok-bridge holds app lock (pid=${existing.pid}, appId=${existing.appId || '?'}). Stop it first.`,
      }
    }
    // stale — remove
    try {
      fs.unlinkSync(lockPath)
    } catch {
      /* ignore */
    }
  }

  const payload = {
    pid: process.pid,
    appId: meta.appId || '',
    brand: meta.brand || 'feishu',
    at: new Date().toISOString(),
  }
  // write exclusive-ish via O_EXCL when possible
  try {
    const fd = fs.openSync(lockPath, 'wx')
    fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    fs.closeSync(fd)
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      let existing = {}
      try {
        existing = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
      } catch {
        /* ignore */
      }
      if (existing.pid && isPidAlive(existing.pid) && Number(existing.pid) !== process.pid) {
        return {
          ok: false,
          existing,
          message: `Another feishu-grok-bridge holds app lock (pid=${existing.pid}).`,
        }
      }
      fs.writeFileSync(lockPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    } else {
      throw err
    }
  }

  return {
    ok: true,
    release: () => releaseAppLock(lockPath, process.pid),
  }
}

export function releaseAppLock(lockPath, expectedPid = process.pid) {
  try {
    if (!fs.existsSync(lockPath)) return
    const raw = fs.readFileSync(lockPath, 'utf8')
    const data = JSON.parse(raw)
    if (data.pid && Number(data.pid) !== Number(expectedPid)) return
    fs.unlinkSync(lockPath)
  } catch {
    /* ignore */
  }
}

export function defaultLockPath(root, appId) {
  const safe = String(appId || 'unknown').replace(/[^\w.-]+/g, '_')
  return path.join(root, 'logs', `bridge-${safe}.lock`)
}
