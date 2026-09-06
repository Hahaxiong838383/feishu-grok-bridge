/**
 * 落盘的 Map（2026-09-06 重启机制 Phase 0 第 2 项）。
 * 首个用途：pushMirror 的「已推哈希」——此前是进程内 Map，每次重启 17 个镜像不论有无变化全部重推，
 * 和 digest / context report 挤在同一秒，就是开机风暴的主料。写入原子（tmp + rename），写失败只记日志，
 * 读失败当空 Map（宁可多推一次也不能因为一份缓存文件坏了起不来）。
 */
import fs from 'node:fs'
import path from 'node:path'

export function createPersistedMap(file, { log = () => {}, fsImpl = fs } = {}) {
  const map = new Map()
  let chain = Promise.resolve()
  const persist = () => {
    const data = Object.fromEntries(map)
    chain = chain
      .then(async () => {
        await fsImpl.promises.mkdir(path.dirname(file), { recursive: true })
        const tmp = `${file}.tmp`
        await fsImpl.promises.writeFile(tmp, JSON.stringify(data))
        await fsImpl.promises.rename(tmp, file)
      })
      .catch((e) => log('persisted map write fail', file, String(e?.message || e).slice(0, 100)))
    return chain
  }
  const api = {
    async load() {
      try {
        const obj = JSON.parse(await fsImpl.promises.readFile(file, 'utf8'))
        for (const [k, v] of Object.entries(obj || {})) map.set(k, v)
      } catch (e) {
        if (e?.code !== 'ENOENT') log('persisted map load fail', file, String(e?.message || e).slice(0, 100))
      }
      return map.size
    },
    get: (k) => map.get(k),
    has: (k) => map.has(k),
    keys: () => map.keys(),
    get size() {
      return map.size
    },
    set(k, v) {
      map.set(k, v)
      void persist()
      return api
    },
    delete(k) {
      const r = map.delete(k)
      if (r) void persist()
      return r
    },
    clear() {
      map.clear()
      void persist()
    },
    flush: () => chain,
  }
  return api
}
