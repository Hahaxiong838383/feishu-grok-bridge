/**
 * 重启伤害报告（2026-09-06 重启机制 Phase 0 第 7 项）。
 *
 * 把「一次重启对租户伤害有多大」从猜测变成一行数字：
 *   gapMs           上次停机时刻 → 本次全部 App 连上（无人接消息的窗口，含进程启动）
 *   connectWindowMs 本进程启动 → 全部连上
 *   inboundInFirst60s / redeliveredInFirst60s
 *                   连上后 60 s 内到达的消息数，其中 create_time 早于「全部连上」时刻的条数——
 *                   这些消息是断连期产生、事后才送到的，是判断飞书补推语义的直接证据
 *   maxInboundLagMs 收到时刻 − 飞书 create_time 的最大值
 * 停机时刻落盘（workspace/.state/last-shutdown.json），下次启动读回来算 gap。
 */
import fs from 'node:fs'
import path from 'node:path'

const iso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null)

export function createRestartReporter({ stateFile, now = Date.now, windowMs = 60_000, fsImpl = fs } = {}) {
  const bootAt = now()
  const s = {
    previous: null,
    allConnectedAt: null,
    appCount: 0,
    firstInboundAt: null,
    inboundInWindow: 0,
    redeliveredInWindow: 0,
    maxLagMs: 0,
    shutdownWriteError: null,
  }
  const api = {
    async loadPrevious() {
      try {
        s.previous = JSON.parse(await fsImpl.promises.readFile(stateFile, 'utf8'))
      } catch {
        s.previous = null
      }
      return s.previous
    },
    markAllConnected(appCount = 0) {
      if (!s.allConnectedAt) {
        s.allConnectedAt = now()
        s.appCount = Number(appCount) || 0
      }
      return api.snapshot()
    },
    /** 返回入站时延 ms（无 create_time 时 null）。 */
    noteInbound({ createTime } = {}) {
      const t = now()
      const ct = Number(createTime)
      const lagMs = Number.isFinite(ct) && ct > 0 ? Math.max(0, t - ct) : null
      if (!s.firstInboundAt) s.firstInboundAt = t
      if (s.allConnectedAt && t - s.allConnectedAt <= windowMs) {
        s.inboundInWindow += 1
        if (lagMs !== null && ct < s.allConnectedAt) s.redeliveredInWindow += 1
      }
      if (lagMs !== null && lagMs > s.maxLagMs) s.maxLagMs = lagMs
      return lagMs
    },
    /** 停机时同步落盘（进程马上退出，不能用异步）。 */
    markShutdown({ inflight = null } = {}) {
      const rec = { shutdownAt: now(), pid: process.pid, inflight }
      try {
        fsImpl.mkdirSync(path.dirname(stateFile), { recursive: true })
        fsImpl.writeFileSync(stateFile, JSON.stringify(rec))
      } catch (e) {
        s.shutdownWriteError = String(e?.message || e).slice(0, 120)
      }
      return rec
    },
    snapshot() {
      const prevAt = Number(s.previous?.shutdownAt) || null
      return {
        previousShutdownAt: iso(prevAt),
        previousInflight: s.previous?.inflight ?? null,
        bootAt: iso(bootAt),
        allConnectedAt: iso(s.allConnectedAt),
        appCount: s.appCount,
        gapMs: prevAt && s.allConnectedAt ? s.allConnectedAt - prevAt : null,
        connectWindowMs: s.allConnectedAt ? s.allConnectedAt - bootAt : null,
        firstInboundAt: iso(s.firstInboundAt),
        inboundInFirst60s: s.inboundInWindow,
        redeliveredInFirst60s: s.redeliveredInWindow,
        maxInboundLagMs: s.maxLagMs,
        shutdownWriteError: s.shutdownWriteError,
      }
    },
  }
  return api
}
