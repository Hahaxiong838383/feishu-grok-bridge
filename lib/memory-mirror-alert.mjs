/**
 * 记忆镜像上行的连续失败追踪 + owner 告警门（2026-09-06）。
 *
 * ## 为什么要有
 *
 * 2026-09-03 起一个租户的镜像推送连续 413（nginx `location /` 256k 与应用侧 8 MiB 的
 * 限额缝），154 次失败只写进 bridge.log，三天没人知道——他在后台看到的记忆全文一直停在
 * 旧快照。镜像只是后台展示的上行通道，不参与召回，所以助手照常工作、用户也不会来报。
 * **静默失败比 413 本身更该修**：连续 ≥N 次失败要出声，恢复也要出声，`/health` 要能看到
 * 「有几个租户的镜像在失败、最久多久没成功」。
 *
 * ## 判据
 *
 * - 按 uid 计连续失败 streak；成功一次清零。
 * - streak 达到阈值（默认 3）→ alert=true；之后进入冷却（默认 24h），冷却期内继续失败不
 *   重复告警；冷却期过后若仍在失败再响一次。streak 不因告警清零（卡片上能看到「已连续 N 次」）。
 * - 曾告警过的租户恢复时 recovered=true（给恢复卡用）；没告警过的小抖动恢复不出声。
 * - summary() 是匿名面：只有计数与时长，绝不带 uid（health 会被控制面聚合展示）。
 *
 * 纯内存状态：bridge 重启即清零。这是刻意的——重启后第一次推送要么成功（恢复），要么
 * 重新累计 3 次再响；不需要跨重启持久化一个告警去重表。
 */

const REASON_MAX = 200

export function createMirrorFailureTracker({
  threshold = 3,
  cooldownMs = 24 * 3600_000,
  now = Date.now,
} = {}) {
  const th = Math.max(1, Number(threshold) || 3)
  const cd = Math.max(0, Number(cooldownMs) || 0)
  /** @type {Map<string, {streak:number, firstFailAt:number, lastFailAt:number, lastReason:string, lastAlertAt:number|null}>} */
  const byUid = new Map()

  function key(uid) {
    return String(uid || '').trim()
  }

  function recordFail(uid, reason) {
    const k = key(uid)
    const t = now()
    const cur = byUid.get(k) || { streak: 0, firstFailAt: t, lastFailAt: t, lastReason: '', lastAlertAt: null }
    if (cur.streak === 0) cur.firstFailAt = t
    cur.streak += 1
    cur.lastFailAt = t
    cur.lastReason = String(reason || '').replace(/\s+/g, ' ').slice(0, REASON_MAX)
    let alert = false
    if (cur.streak >= th) {
      if (cur.lastAlertAt === null || t - cur.lastAlertAt >= cd) {
        alert = true
        cur.lastAlertAt = t
      }
    }
    byUid.set(k, cur)
    return {
      alert,
      streak: cur.streak,
      firstFailAt: cur.firstFailAt,
      lastReason: cur.lastReason,
    }
  }

  function recordOk(uid) {
    const k = key(uid)
    const cur = byUid.get(k)
    if (!cur) return { recovered: false, streak: 0 }
    byUid.delete(k)
    return { recovered: cur.lastAlertAt !== null, streak: cur.streak }
  }

  function summary() {
    const t = now()
    let failing = 0
    let alerting = 0
    let maxStreak = 0
    let oldest = null
    for (const v of byUid.values()) {
      if (v.streak <= 0) continue
      failing += 1
      if (v.streak >= th) alerting += 1
      if (v.streak > maxStreak) maxStreak = v.streak
      if (oldest === null || v.firstFailAt < oldest) oldest = v.firstFailAt
    }
    return {
      failing,
      alerting,
      maxStreak,
      oldestFailAgeSec: oldest === null ? 0 : Math.max(0, Math.round((t - oldest) / 1000)),
    }
  }

  return { recordFail, recordOk, summary, threshold: th, cooldownMs: cd }
}
