/**
 * h-control · users store (non-secret metadata only; tokens live in the vault).
 * File: <dataDir>/users.json  { "v":1, "users": { [uid]: {...} } }
 */
import fs from 'node:fs/promises'
import path from 'node:path'

export function createStore(file, { log = () => {} } = {}) {
  let state = { v: 1, users: {} }
  let loaded = false
  let saving = Promise.resolve()

  async function load() {
    try {
      state = JSON.parse(await fs.readFile(file, 'utf8'))
      if (!state.users) state.users = {}
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
    loaded = true
    return state
  }

  function save() {
    // serialize writes; atomic tmp+rename
    saving = saving.then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true })
      const tmp = `${file}.tmp.${process.pid}`
      await fs.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, {
        mode: 0o600,
      })
      await fs.rename(tmp, file)
    })
    saving.catch((err) => log('store save error', String(err.message || err)))
    return saving
  }

  function assertLoaded() {
    if (!loaded) throw new Error('store used before load()')
  }

  function get(uid) {
    assertLoaded()
    return state.users[uid] || null
  }

  function list() {
    assertLoaded()
    return Object.values(state.users)
  }

  /** Create-or-update. Non-destructive: only provided fields overwrite. */
  async function upsert(uid, fields = {}) {
    assertLoaded()
    const now = new Date().toISOString()
    const cur = state.users[uid] || {
      uid,
      name: uid,
      openId: '',
      appId: '',
      engine: 'grok',
      xai: { bound: false },
      kimi: { bound: false },
      createdAt: now,
    }
    const next = { ...cur }
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) continue
      if ((k === 'xai' || k === 'kimi') && typeof v === 'object' && v) {
        next[k] = { ...cur[k], ...v }
      } else {
        next[k] = v
      }
    }
    next.updatedAt = now
    state.users[uid] = next
    await save()
    return next
  }

  // A2：记一次使用（bridge 每次任务完成上报）。usageCount + 最后活跃时间。
  async function recordUsage(uid, { ok = true } = {}) {
    assertLoaded()
    const u = state.users[uid]
    if (!u) return
    u.usageCount = (u.usageCount || 0) + 1
    u.lastActiveAt = new Date().toISOString()
    if (!ok) u.lastErrorAt = u.lastActiveAt
    await save()
  }

  return { load, get, list, upsert, save, recordUsage }
}
