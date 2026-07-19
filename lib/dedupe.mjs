/**
 * Persistent message dedupe with claim / commit / forget.
 * Disk errors fail open to in-memory layer so inbound is never blocked.
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_MAX = 5000

export class MessageDedupe {
  /**
   * @param {string} filePath
   * @param {{ ttlMs?: number, maxEntries?: number, log?: (...a:any[])=>void }} [opts]
   */
  constructor(filePath, opts = {}) {
    this.filePath = filePath
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS
    this.maxEntries = opts.maxEntries ?? DEFAULT_MAX
    this.log = opts.log || (() => {})
    /** @type {Map<string, { status: 'inflight'|'done', at: number }>} */
    this.mem = new Map()
    this._loaded = false
    this._saveChain = Promise.resolve()
  }

  async _ensureLoaded() {
    if (this._loaded) return
    this._loaded = true
    try {
      const raw = await fs.readFile(this.filePath, 'utf8')
      const data = JSON.parse(raw)
      const entries = data?.entries || data || {}
      const now = Date.now()
      for (const [k, v] of Object.entries(entries)) {
        const at = Number(v?.at || 0)
        if (!k || !at) continue
        if (this.ttlMs > 0 && now - at > this.ttlMs) continue
        this.mem.set(k, {
          status: v.status === 'inflight' ? 'done' : v.status || 'done',
          // restart: inflight → done to avoid blocking forever; redelivery of
          // truly unfinished work is rarer than double-run on crash mid-task
          at,
        })
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        this.log('dedupe load fail', String(err.message || err).slice(0, 120))
      }
    }
  }

  _prune(now = Date.now()) {
    for (const [k, v] of this.mem) {
      if (this.ttlMs > 0 && now - v.at > this.ttlMs) this.mem.delete(k)
    }
    while (this.mem.size > this.maxEntries) {
      const first = this.mem.keys().next().value
      if (first === undefined) break
      this.mem.delete(first)
    }
  }

  _scheduleSave() {
    this._saveChain = this._saveChain
      .then(async () => {
        try {
          await fs.mkdir(path.dirname(this.filePath), { recursive: true })
          this._prune()
          const entries = {}
          for (const [k, v] of this.mem) {
            entries[k] = v
          }
          const tmp = `${this.filePath}.${process.pid}.tmp`
          await fs.writeFile(
            tmp,
            `${JSON.stringify({ version: 1, entries }, null, 0)}\n`,
            'utf8',
          )
          await fs.rename(tmp, this.filePath)
        } catch (err) {
          this.log('dedupe save fail', String(err.message || err).slice(0, 120))
        }
      })
      .catch(() => {})
    return this._saveChain
  }

  /**
   * @param {string|null|undefined} messageId
   * @returns {Promise<'invalid'|'duplicate'|'inflight'|'claimed'>}
   */
  async claim(messageId) {
    const key = String(messageId || '').trim()
    if (!key) return 'invalid'
    await this._ensureLoaded()
    const now = Date.now()
    this._prune(now)
    const cur = this.mem.get(key)
    if (cur) {
      if (cur.status === 'done') return 'duplicate'
      if (cur.status === 'inflight') return 'inflight'
    }
    this.mem.set(key, { status: 'inflight', at: now })
    void this._scheduleSave()
    return 'claimed'
  }

  async commit(messageId) {
    const key = String(messageId || '').trim()
    if (!key) return false
    await this._ensureLoaded()
    this.mem.set(key, { status: 'done', at: Date.now() })
    void this._scheduleSave()
    return true
  }

  async forget(messageId) {
    const key = String(messageId || '').trim()
    if (!key) return false
    await this._ensureLoaded()
    const had = this.mem.delete(key)
    if (had) void this._scheduleSave()
    return had
  }

  /** Sync-ish check after load (for tests). */
  async has(messageId) {
    const key = String(messageId || '').trim()
    if (!key) return false
    await this._ensureLoaded()
    const cur = this.mem.get(key)
    return Boolean(cur && cur.status === 'done')
  }

  async flush() {
    await this._saveChain
  }
}
