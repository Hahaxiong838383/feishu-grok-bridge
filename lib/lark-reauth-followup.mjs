/**
 * 窄流授权完成后的「一次补齐」跟发（P2b 事件驱动化，2026-08-03）。
 *
 * 背景：撞墙路径（授权墙信号 / 权限报错分类 / agent 复述）发的都是**窄卡**——
 * 只申请本次撞到的那几个 scope。存量租户 token 148~241 项 vs 标准包 ~500 项，
 * 窄卡点完任务能续跑，但缺口仍在，下次换个域再撞、再发卡——滴灌式打扰。
 *
 * 这里补的是唯一的好时机：**窄流刚完成那一刻**，用户刚点过授权、注意力还在
 * 会话里，跟发一张完整对账卡（带「重新授权」按钮，点击走 200/批链式补齐），
 * 一次动作把整类问题清零。用户不点也不影响任何在跑或已续跑的任务。
 *
 * 设计边界：
 * - 观测性通道：任何失败只记日志，绝不影响任务链（调用点一律 void 不 await）。
 * - 复扫前必须 bust 探测缓存——token 刚变过，15 分钟缓存必然是旧读数。
 * - 剩余 < minRemaining（默认 20）不发：实测分布是双峰（缺 260~350 项或 0），
 *   就差几个零头时弹卡是打扰不是帮助。
 * - per-uid 去重（默认 24h）：**入口即预占**——同一 flow 的多个 listener 并发
 *   完成时只放行第一个；非 sent 结局回滚预占，瞬时探测失败不烧掉整个窗口。
 */
export function createReauthFollowUp({
  minRemaining = Number(process.env.H_REAUTH_FOLLOWUP_MIN || 20),
  dedupeMs = Number(process.env.H_REAUTH_FOLLOWUP_DEDUPE_MS || 24 * 3600 * 1000),
  enabled = process.env.H_REAUTH_FOLLOWUP !== '0',
  now = () => Date.now(),
  log = () => {},
} = {}) {
  const lastSentAt = new Map()

  /**
   * @param {object} p
   * @param {string} p.uid
   * @param {() => void} [p.bust] 复扫前清探测缓存（不清会读到授权前的旧读数）
   * @param {() => Promise<object|null>} p.probe
   * @param {(probe: object) => object} p.buildCard
   * @param {(card: object, probe: object) => Promise<any>} p.send
   * @returns {Promise<{sent: boolean, reason?: string, remaining?: number}>}
   */
  async function maybeFollowUp({ uid, bust, probe, buildCard, send }) {
    if (!enabled) return { sent: false, reason: 'disabled' }
    if (!uid || typeof probe !== 'function') return { sent: false, reason: 'no-target' }
    const last = lastSentAt.get(uid) || 0
    if (now() - last < dedupeMs) return { sent: false, reason: 'dedupe' }
    lastSentAt.set(uid, now())
    try {
      try {
        bust?.()
      } catch {
        /* 缓存清不掉就读旧值——最坏是少发一张，不能因此炸通道 */
      }
      const p = await probe()
      if (!p?.reachable) {
        lastSentAt.delete(uid)
        return { sent: false, reason: 'unreachable' }
      }
      const remaining = (p.grantableByReauth || []).length
      if (remaining < minRemaining) {
        lastSentAt.delete(uid)
        return { sent: false, reason: 'below-threshold', remaining }
      }
      await send(buildCard(p), p)
      log('reauth follow-up sent', `uid=${uid}`, `remaining=${remaining}`)
      return { sent: true, remaining }
    } catch (err) {
      lastSentAt.delete(uid)
      log('reauth follow-up fail', `uid=${uid}`, String(err?.message || err).slice(0, 120))
      return { sent: false, reason: 'error' }
    }
  }

  return { maybeFollowUp }
}
