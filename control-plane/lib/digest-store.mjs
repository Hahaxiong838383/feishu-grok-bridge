/**
 * h-control · 记忆摘要存储（H-P3.2）。
 *
 * 执行面推来的**纯元数据**摘要，一个 uid 一个文件。为什么不塞进 users.json：
 * 摘要会长（几十 KB × N 用户），而 users.json 每次 upsert 都全量重写，
 * 混在一起会把用户表的写放大成几百 KB。
 *
 * 安全：文件 600；只服务给本人与管理员；正文从来不在这里（留在 dev198）。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000 // 30 天没更新的视为陈旧

export function createDigestStore(dir, { log = () => {} } = {}) {
  const cache = new Map()

  function fileFor(uid) {
    // uid 已由调用方用 store.get(uid) 校验存在，这里再挡一次路径穿越
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(uid)) throw new Error('bad uid')
    return path.join(dir, `${uid}.json`)
  }

  async function put(uid, digest) {
    const file = fileFor(uid)
    await fs.mkdir(dir, { recursive: true })
    const tmp = `${file}.tmp.${process.pid}`
    await fs.writeFile(tmp, `${JSON.stringify(digest)}\n`, { mode: 0o600 })
    await fs.rename(tmp, file)
    cache.set(uid, digest)
  }

  async function get(uid) {
    if (cache.has(uid)) return cache.get(uid)
    try {
      const d = JSON.parse(await fs.readFile(fileFor(uid), 'utf8'))
      cache.set(uid, d)
      return d
    } catch {
      return null
    }
  }

  /** 摘要是否陈旧（执行面停了 / 用户很久没用）。 */
  function isStale(d) {
    if (!d?.receivedAt) return true
    return Date.now() - d.receivedAt > MAX_AGE_MS
  }

  async function remove(uid) {
    cache.delete(uid)
    try {
      await fs.unlink(fileFor(uid))
    } catch {
      /* 本来就没有 */
    }
  }

  return { put, get, remove, isStale }
}
