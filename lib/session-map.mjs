/**
 * Sticky session map with in-process mutex + atomic write.
 * Migrates legacy keys `${chatId}:${cwd}` → sessionKey on read.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { legacyMapKey } from './session-key.mjs'
import { isQuoteSession } from './dm-quote-task.mjs'

export class SessionMapStore {
  /**
   * @param {string} filePath
   * @param {{ log?: (...a:any[])=>void }} [opts]
   */
  constructor(filePath, opts = {}) {
    this.filePath = filePath
    this.log = opts.log || (() => {})
    this._chain = Promise.resolve()
  }

  async _read() {
    try {
      return JSON.parse(await fs.readFile(this.filePath, 'utf8'))
    } catch {
      return {}
    }
  }

  async _write(map) {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.${process.pid}.tmp`
    await fs.writeFile(tmp, `${JSON.stringify(map, null, 2)}\n`, 'utf8')
    await fs.rename(tmp, this.filePath)
  }

  /**
   * Serialize mutations.
   * @template T
   * @param {(map: Record<string, any>) => Promise<T>|T} fn
   * @returns {Promise<T>}
   */
  update(fn) {
    const run = this._chain.then(async () => {
      const map = await this._read()
      const result = await fn(map)
      await this._write(map)
      return result
    })
    this._chain = run.then(
      () => {},
      () => {},
    )
    return run
  }

  async get(key) {
    const map = await this._read()
    return map[key] || null
  }

  /**
   * Resolve entry for new key, falling back to legacy chatId:cwd.
   * If legacy hit, migrate entry to new key.
   */
  async resolveEntry({ sessionKey, chatId, cwd }) {
    return this.update((map) => {
      if (map[sessionKey]?.sessionId) {
        return { entry: map[sessionKey], migrated: false, map }
      }
      if (isQuoteSession(sessionKey)) return { entry: null, migrated: false, map }
      const leg = legacyMapKey(chatId, cwd)
      if (map[leg]?.sessionId) {
        map[sessionKey] = {
          ...map[leg],
          migratedFrom: leg,
          migratedAt: new Date().toISOString(),
        }
        // keep legacy for one release (read-only friendliness)
        this.log('session-map migrate', leg.slice(0, 40), '->', sessionKey.slice(0, 48))
        return { entry: map[sessionKey], migrated: true, map }
      }
      return { entry: null, migrated: false, map }
    })
  }

  async setEntry(sessionKey, entry) {
    return this.update((map) => {
      map[sessionKey] = { ...entry, updatedAt: new Date().toISOString() }
      return map[sessionKey]
    })
  }
}
