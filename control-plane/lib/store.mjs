/**
 * h-control · users store (non-secret metadata only; tokens live in the vault).
 * File: <dataDir>/users.json
 *   { "v":1, "users": { [uid]: {...} }, "persons": { [personId]: {...} } }
 *
 * Phase A（v1.16.0）三实体模型的第一层：users 是「Bot 账号（agent）」，
 * persons 是「人」。personId 由 (tenantKey, unionId) **确定性派生**——
 * 不需要迁移表，load() 一遍存量数据即归并；同一个人重扫 / 新开 Bot
 * 永远落回同一个 person。
 *
 * 铁律（2026-07-26 拍板）：
 *   - 空值永不合并：tenantKey / unionId 缺任一 → 不建 person。union_id 只在
 *     同一开发者下跨 App 通用，不同租户的值不可比，只按它归并会把两个租户里
 *     恰好同值的人并成一个。
 *   - uid 不换主键：它是沙箱目录 / vault / skills 等一整串命名空间的键，
 *     personId 只是新增的外键层。
 *   - owner Bot 不进本 store（凭据体系整个独立），天然不进 Person 层。
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { PROVIDER_KEYS } from './providers.mjs'

/** 订阅状态键按对象浅合并（Phase B 起由 provider 注册表驱动，四家）。 */
const MERGE_KEYS = new Set(PROVIDER_KEYS)

/** (tenantKey, unionId) → personId；缺任一返回 null（空值永不合并）。 */
export function personKeyOf(tenantKey, unionId) {
  const t = String(tenantKey || '').trim()
  const u = String(unionId || '').trim()
  if (!t || !u) return null
  return `p-${crypto.createHash('sha256').update(`${t}|${u}`).digest('hex').slice(0, 12)}`
}

export function createStore(file, { log = () => {} } = {}) {
  let state = { v: 1, users: {}, persons: {} }
  let loaded = false
  let saving = Promise.resolve()

  async function load() {
    try {
      state = JSON.parse(await fs.readFile(file, 'utf8'))
      if (!state.users) state.users = {}
      if (!state.persons) state.persons = {}
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
    loaded = true
    // 存量归并：v1.15 之前的数据没有 persons/personId，这里一遍补齐。
    // 派生是确定性的，所以这一步幂等——每次启动都跑，改了才写盘。
    if (syncPersons()) await save()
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

  /**
   * users → persons 全量对账（用户量级是几十上百，遍历成本可忽略）。
   * 规则：personId 严格等于派生值——身份字段变了就重归位；无成员的 person
   * 直接清掉（留着会变成永远不更新的僵尸行）。返回是否有改动。
   */
  function syncPersons() {
    let changed = false
    const now = new Date().toISOString()
    const live = new Set()
    for (const u of Object.values(state.users)) {
      const pid = personKeyOf(u.tenantKey, u.unionId)
      if ((u.personId || null) !== pid) {
        if (pid) u.personId = pid
        else delete u.personId
        changed = true
      }
      if (!pid) continue
      live.add(pid)
      if (!state.persons[pid]) {
        state.persons[pid] = {
          personId: pid,
          tenantKey: u.tenantKey,
          unionId: u.unionId,
          name: '',
          createdAt: now,
          updatedAt: now,
        }
        changed = true
      }
    }
    for (const pid of Object.keys(state.persons)) {
      if (!live.has(pid)) {
        delete state.persons[pid]
        changed = true
        continue
      }
      // person 显示名：成员里最可信的真名优先（目录来源 / realName），
      // Bot 名兜底的不配当人名——那正是 v1.13.2 修过的「Bot 名冒充人名」坑。
      const members = Object.values(state.users).filter((u) => u.personId === pid)
      const trusted = members.find((u) => u.nameSource === 'directory' || u.realName)
      const name = trusted ? trusted.realName || trusted.name || '' : ''
      if (state.persons[pid].name !== name) {
        state.persons[pid].name = name
        state.persons[pid].updatedAt = now
        changed = true
      }
    }
    return changed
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
      if (MERGE_KEYS.has(k) && typeof v === 'object' && v) {
        next[k] = { ...cur[k], ...v }
      } else {
        next[k] = v
      }
    }
    next.updatedAt = now
    state.users[uid] = next
    // 身份字段（unionId/tenantKey/name…）可能刚变，顺手对账 persons——
    // 幂等且遍历极廉，比挑字段判断「这次要不要对账」更不容易漏。
    syncPersons()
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

  // ── Person 层查询 ──────────────────────────────────────────
  function personOf(uid) {
    assertLoaded()
    const u = state.users[uid]
    if (!u?.personId) return null
    return state.persons[u.personId] || null
  }

  function agentsOfPerson(personId) {
    assertLoaded()
    if (!personId) return []
    return Object.values(state.users).filter((u) => u.personId === personId)
  }

  function listPersons() {
    assertLoaded()
    return Object.values(state.persons)
  }

  function getPerson(personId) {
    assertLoaded()
    return state.persons[personId] || null
  }

  /**
   * Phase C1：person 级订阅状态（真源）。`persons[pid].subs[provider]`
   * = { bound, boundAt, needRebind, email? }。凭据本体在 vault 的 person 条目，
   * 这里只是给 UI/creds 判定用的非密状态。
   */
  async function updatePersonSub(personId, provider, fields) {
    assertLoaded()
    const p = state.persons[personId]
    if (!p) return null
    if (!p.subs) p.subs = {}
    p.subs[provider] = { ...(p.subs[provider] || {}), ...fields }
    p.updatedAt = new Date().toISOString()
    await save()
    return p.subs[provider]
  }

  /**
   * 切换门：两个 uid 是否同一个人。**双方都必须有非空 personId** ——
   * 「都是 undefined 所以相等」绝不能放行，否则任何人都能切进任何账号。
   */
  function samePerson(uidA, uidB) {
    assertLoaded()
    const a = state.users[uidA]
    const b = state.users[uidB]
    return Boolean(a?.personId && b?.personId && a.personId === b.personId)
  }

  // ── F3 · 用户定时任务（每日任务 name 唯一；一次性任务 id 唯一）──

  function listSchedules(uid) {
    assertLoaded()
    return state.users[uid]?.schedules || []
  }

  /** upsert by name：只覆盖给到的字段（toggle 只传 enabled 也不丢 prompt）。 */
  async function saveSchedule(uid, def) {
    assertLoaded()
    const u = state.users[uid]
    if (!u) throw new Error(`unknown uid: ${uid}`)
    const list = u.schedules || []
    const cur = list.find((s) => s.kind !== 'once' && s.name === def.name)
    const now = new Date().toISOString()
    const merged = { kind: 'daily', createdAt: now, ...cur, ...def, updatedAt: now }
    u.schedules = [...list.filter((s) => s.kind === 'once' || s.name !== def.name), merged]
    await save()
    return merged
  }

  async function createOnceSchedule(uid, def) {
    assertLoaded()
    const u = state.users[uid]
    if (!u) throw new Error(`unknown uid: ${uid}`)
    if (!def?.id) throw new Error('once schedule requires id')
    const list = u.schedules || []
    if (list.some((schedule) => schedule.id === def.id)) throw new Error(`duplicate schedule id: ${def.id}`)
    u.schedules = [...list, def]
    await save()
    return def
  }

  async function updateScheduleById(uid, id, fields) {
    assertLoaded()
    const u = state.users[uid]
    if (!u) return null
    const list = u.schedules || []
    const index = list.findIndex((schedule) => schedule.id === id)
    if (index < 0) return null
    const updated = { ...list[index], ...fields, updatedAt: new Date().toISOString() }
    u.schedules = list.map((schedule, itemIndex) => itemIndex === index ? updated : schedule)
    await save()
    return updated
  }

  async function deleteSchedule(uid, name) {
    assertLoaded()
    const u = state.users[uid]
    if (!u) return false
    const before = (u.schedules || []).length
    u.schedules = (u.schedules || []).filter((s) => s.kind === 'once' || s.name !== name)
    if (u.schedules.length === before) return false
    await save()
    return true
  }

  return {
    load,
    get,
    list,
    upsert,
    save,
    recordUsage,
    personOf,
    agentsOfPerson,
    listPersons,
    getPerson,
    updatePersonSub,
    samePerson,
    listSchedules,
    saveSchedule,
    createOnceSchedule,
    updateScheduleById,
    deleteSchedule,
  }
}
