import crypto from 'node:crypto'
import fs from 'node:fs/promises'

import { atomicWriteJson, withFileMutationQueue } from './file-mutation-queue.mjs'

const DEFAULT_TTL_MS = 60_000
const MIN_TTL_MS = 15_000
const MAX_TTL_MS = 5 * 60_000

// 主动释放的记忆窗口（2026-08-14 假事故卡驱动）。
//
// 站点优雅关闭时会 `release()` 掉租约（`lib/app-placement.mjs` 的 stop()），控制面这边
// 直接 `delete state.leases[appId]`——于是「进程自己说我要停了」和「进程死了/断网了」
// 在数据上长得一模一样，incident-watcher 只看得到「租约没了」。
//
// 它本来靠 instanceId 变化来区分重启，但那道判据在 dev198 上从来没生效过：
// `.env` 里写死了 `H_INSTANCE_ID=dev198-primary`，而 `bridge.mjs` 是
// `process.env.H_INSTANCE_ID || <含 pid 的表达式>`——env 优先，含 pid 那支永远不执行，
// 重启前后 instanceId 一模一样。于是每次部署都给用户推一张「服务已恢复」假卡。
// （2026-08-13 09:56 与 2026-08-14 14:04 两次实证，后者是修复过程中自己触发的。）
//
// 所以把「这是主动释放」这个**控制面本来就知道、只是没记下来**的事实落盘。
// 只留 10 分钟：它唯一的用途是回答「刚刚那次租约消失是不是计划内」，
// 超过这个尺度的重启无论如何都该通报——用户确实掉线那么久了。
const RELEASE_MEMORY_MS = 10 * 60_000

function clean(value) {
  return String(value || '').trim()
}

function validSite(site) {
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(site)
}

function boundedTtl(value) {
  const ttl = Number(value || DEFAULT_TTL_MS)
  return Math.max(MIN_TTL_MS, Math.min(MAX_TTL_MS, Number.isFinite(ttl) ? ttl : DEFAULT_TTL_MS))
}

export function createAppPlacementStore(file, { now = () => Date.now(), log = () => {} } = {}) {
  let state = { v: 1, leases: {}, releases: {} }

  async function load() {
    return withFileMutationQueue(file, async () => {
      try {
        const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
        state = {
          v: 1,
          leases: parsed?.leases && typeof parsed.leases === 'object' ? parsed.leases : {},
          // 旧文件没有这个字段，缺省成空对象——升级时不需要迁移，也不会因为
          // 读到 undefined 让 release 留痕那段炸掉。
          releases: parsed?.releases && typeof parsed.releases === 'object' ? parsed.releases : {},
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      if (purgeExpiredUnlocked()) await saveUnlocked()
      return snapshot()
    })
  }

  async function saveUnlocked() {
    try {
      await atomicWriteJson(file, state, { mode: 0o600 })
      await fs.chmod(file, 0o600)
    } catch (error) {
      log('app placement save error', String(error?.message || error))
      throw error
    }
  }

  function normalize(input = {}) {
    const appId = clean(input.appId)
    const site = clean(input.site)
    const instanceId = clean(input.instanceId)
    if (!appId) throw new Error('appId required')
    if (!validSite(site)) throw new Error('invalid site')
    if (!instanceId || instanceId.length > 160) throw new Error('invalid instanceId')
    return { appId, site, instanceId }
  }

  function purgeExpiredUnlocked() {
    const t = now()
    let changed = false
    for (const [appId, lease] of Object.entries(state.leases)) {
      if (!lease?.expiresAt || Date.parse(lease.expiresAt) <= t) {
        delete state.leases[appId]
        changed = true
      }
    }
    return changed
  }

  // 和 purgeExpiredUnlocked 分开：租约过期是「时间到了，别人可以抢了」，
  // 这里是「那条主动释放的记忆过期了」。两者窗口不同、语义不同，合并会互相牵制。
  function purgeStaleReleasesUnlocked() {
    const t = now()
    let changed = false
    for (const [appId, at] of Object.entries(state.releases || {})) {
      const ts = Date.parse(at || '')
      if (!Number.isFinite(ts) || t - ts > RELEASE_MEMORY_MS) {
        delete state.releases[appId]
        changed = true
      }
    }
    return changed
  }

  async function purgeExpired() {
    return withFileMutationQueue(file, async () => {
      const changed = purgeExpiredUnlocked()
      if (changed) await saveUnlocked()
      return changed
    })
  }

  async function claim(input = {}) {
    const { appId, site, instanceId } = normalize(input)
    return withFileMutationQueue(file, async () => {
      purgeExpiredUnlocked()
      const current = state.leases[appId]
      if (current) {
        if (current.site !== site || current.instanceId !== instanceId) {
          return { ok: false, conflict: true, lease: { ...current } }
        }
        current.expiresAt = new Date(now() + boundedTtl(input.ttlMs)).toISOString()
        current.renewedAt = new Date(now()).toISOString()
        await saveUnlocked()
        return { ok: true, lease: { ...current }, reused: true }
      }
      const at = new Date(now()).toISOString()
      const lease = {
        leaseId: crypto.randomUUID(),
        appId,
        site,
        instanceId,
        acquiredAt: at,
        renewedAt: at,
        expiresAt: new Date(now() + boundedTtl(input.ttlMs)).toISOString(),
      }
      state.leases[appId] = lease
      await saveUnlocked()
      return { ok: true, lease: { ...lease }, reused: false }
    })
  }

  async function renew(input = {}) {
    const { appId, site, instanceId } = normalize(input)
    const leaseId = clean(input.leaseId)
    if (!leaseId) throw new Error('leaseId required')
    return withFileMutationQueue(file, async () => {
      purgeExpiredUnlocked()
      const current = state.leases[appId]
      if (
        !current ||
        current.leaseId !== leaseId ||
        current.site !== site ||
        current.instanceId !== instanceId
      ) {
        return { ok: false, lost: true }
      }
      current.renewedAt = new Date(now()).toISOString()
      current.expiresAt = new Date(now() + boundedTtl(input.ttlMs)).toISOString()
      await saveUnlocked()
      return { ok: true, lease: { ...current } }
    })
  }

  async function release({ appId, leaseId } = {}) {
    const id = clean(appId)
    const token = clean(leaseId)
    if (!id || !token) return { ok: false, released: false }
    return withFileMutationQueue(file, async () => {
      const current = state.leases[id]
      if (!current || current.leaseId !== token) return { ok: true, released: false }
      delete state.leases[id]
      // 只在**真的释放了**这条路径上留痕。上面那个 leaseId 不匹配的分支是
      // 「你要放的不是当前这把」——那不代表持有者要停机，记下去会把无关的
      // 陈旧请求也算成计划内停机。
      state.releases = state.releases || {}
      state.releases[id] = new Date(now()).toISOString()
      purgeStaleReleasesUnlocked()
      await saveUnlocked()
      return { ok: true, released: true }
    })
  }

  function get(appId) {
    const lease = state.leases[clean(appId)]
    if (!lease || Date.parse(lease.expiresAt) <= now()) return null
    return { ...lease }
  }

  function snapshot() {
    // releases 这里**不**做窗口过滤（不像 leases 那样滤掉过期的）：
    // 过滤在 purgeStaleReleasesUnlocked 里按写入时间做，消费方要拿到原始时间戳
    // 自己判断「离这次租约消失有多近」。在这儿先滤一道会让消费方看到的
    // 是「有/没有」而不是「多久之前」，那正是它需要的信息。
    return {
      v: 1,
      leases: Object.values(state.leases)
        .filter((lease) => Date.parse(lease.expiresAt) > now())
        .map((lease) => ({ ...lease })),
      releases: { ...(state.releases || {}) },
    }
  }

  return { load, claim, renew, release, get, snapshot, purgeExpired }
}
