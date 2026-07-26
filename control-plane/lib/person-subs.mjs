/**
 * h-control · Phase C1 —— 订阅升 Person 级。
 *
 * 目标：**订阅绑一次，同一个人的所有助手（Bot）共用**；引擎仍按助手各选。
 *
 * 三条规则：
 *  1. **vault 落点** = `user.personId || uid`。有 Person 的用户，凭据只存
 *     person 条目（文件名就是 personId，与 uid 同一个 vault 目录/加密格式，
 *     token-manager 的 vault.list() 扫描天然覆盖，keep-warm 零改动）。
 *  2. **绑定状态真源**：有 personId → `persons[pid].subs[provider]`；
 *     无 personId（身份未齐的孤账号）→ 沿用 `user[provider]`（原样兼容）。
 *  3. **同一 provider 物理只存一份**（拍板红线）：迁移时同 person 多个 uid
 *     各有一份同 provider 凭据 → 只保留 boundAt 最新的那份，其余删除——
 *     两份同订阅 refresh_token 各自刷新就是 xAI rotation war 的复刻。
 *
 * 迁移是幂等的：uid 条目搬空后再跑没有候选，什么都不动。
 */

/** 订阅凭据的落点（vault 文件键）。 */
export function vaultKeyFor(user) {
  return user?.personId || user?.uid
}

/**
 * 绑定/解绑后的状态落账（分派：person.subs 或 user 记录）。
 * @param {object} deps {store}
 */
export async function landSubState(deps, uid, provider, fields) {
  const { store } = deps
  const user = store.get(uid)
  if (user?.personId && store.getPerson(user.personId)) {
    await store.updatePersonSub(user.personId, provider, fields)
  } else {
    await store.upsert(uid, { [provider]: fields })
  }
}

/** 渲染/判定用：某用户某订阅的当前状态（person 真源，孤账号回退 user）。 */
export function subStateFor(store, user, provider) {
  const p = user?.personId ? store.getPerson(user.personId) : null
  if (p?.subs && provider in p.subs) return p.subs[provider] || null
  return user?.[provider] || null
}

/**
 * /internal/creds 的凭据合并读：person 条目优先，provider 缺位时回退 uid 条目
 * （迁移后 uid 条目通常已空；孤账号只有 uid 条目）。
 */
export async function readMergedCreds(vault, user) {
  const ucred = (await vault.read(user.uid).catch(() => null)) || {}
  if (!user.personId) return ucred
  const pcred = (await vault.read(user.personId).catch(() => null)) || {}
  const merged = { ...ucred }
  for (const [k, v] of Object.entries(pcred)) {
    if (v != null) merged[k] = v
  }
  return merged
}

/**
 * token-manager 的 needRebind 回写分派：vault.list() 返回的键可能是 uid 也
 * 可能是 personId。写错落点会 upsert 出一个 uid=personId 的幽灵用户。
 */
export async function markNeedRebind(deps, vaultKey, provider) {
  const { store, log = () => {} } = deps
  if (store.getPerson(vaultKey)) {
    await store.updatePersonSub(vaultKey, provider, { needRebind: true })
    return
  }
  if (store.get(vaultKey)) {
    await store.upsert(vaultKey, { [provider]: { needRebind: true } })
    return
  }
  log('needRebind orphan vault entry', vaultKey, provider)
}

/**
 * 存量迁移：把有 personId 用户的 uid 级凭据搬到 person 条目。
 *
 * 冲突（同 person 多个 uid 都有同 provider）：取 store 里 boundAt 最新的那份，
 * 其余**删除**（红线：同 provider 物理一份）。person 条目已有该 provider 时
 * uid 侧直接清（person 为准——它是已经在被 keep-warm 的那份）。
 *
 * @param {object} deps {vault, store, providers: string[], log}
 * @returns {{moved:number, dropped:number}}
 */
export async function migrateVaultToPersons(deps) {
  const { vault, store, providers, log = () => {} } = deps
  const out = { moved: 0, dropped: 0 }
  const byPerson = new Map()
  for (const u of store.list()) {
    if (!u.personId) continue
    if (!byPerson.has(u.personId)) byPerson.set(u.personId, [])
    byPerson.get(u.personId).push(u)
  }
  for (const [pid, members] of byPerson) {
    const pcred = (await vault.read(pid).catch(() => null)) || {}
    for (const provider of providers) {
      // 候选：各成员 uid 条目里该 provider 的凭据
      const candidates = []
      for (const u of members) {
        const c = await vault.read(u.uid).catch(() => null)
        if (c?.[provider]) {
          candidates.push({
            uid: u.uid,
            cred: c[provider],
            boundAt: Date.parse(u[provider]?.boundAt || '') || 0,
          })
        }
      }
      if (!candidates.length) continue
      if (pcred[provider] == null) {
        // person 还没有 → 搬 boundAt 最新的那份
        candidates.sort((a, b) => b.boundAt - a.boundAt)
        const win = candidates[0]
        await vault.merge(pid, { [provider]: win.cred })
        const state = store.get(win.uid)?.[provider] || {}
        await store.updatePersonSub(pid, provider, {
          bound: true,
          boundAt: state.boundAt || new Date().toISOString(),
          needRebind: Boolean(state.needRebind),
          ...(state.email ? { email: state.email } : {}),
        })
        out.moved += 1
        log('person-subs migrated', pid, provider, `from=${win.uid}`)
      }
      // uid 侧全部清掉（含落选者）——同 provider 只留 person 那一份
      for (const c of candidates) {
        await vault.merge(c.uid, { [provider]: null })
        // user 级状态清为未绑定：真源已是 person.subs，留着旧 bound=true 会
        // 在任何仍读 user 级的旧路径里冒充有效绑定（占位数据的教训）。
        await store.upsert(c.uid, { [provider]: { bound: false, needRebind: false } })
        out.dropped += 1
      }
    }
  }
  return out
}
