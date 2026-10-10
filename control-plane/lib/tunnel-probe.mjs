/**
 * H · 反向隧道探针：盯住「执行机的 SSH 还进不进得去」。
 *
 * ## 为什么要有
 *
 * 2026-07-26：dev198 的 frpc 静默失联了**两天**没人知道。表现极具迷惑性——
 * `systemctl is-active frpc` 是 `active`，进程从两天前一直跑着，**日志停在
 * 「start proxy success」之后一片空白**：没有断连记录、没有报错、没有重连尝试。
 * frps 侧照常 LISTEN，只是背后没有客户端了。
 * 是我要 ssh 进去时撞上才发现的。
 *
 * Bot 出站与 SSH 反向通道是不同链路；本探针不能据此保证所有业务不受影响。
 * 这正是最该上探针的那类故障。
 *
 * ## 判活方式：必须等到 SSH banner，不能只看 TCP 连得上
 *
 * frps 在没有客户端时**照样接受 TCP 连接**，然后立刻关掉。所以
 * 「connect 成功」不等于「隧道通」——只有真读到 `SSH-` 开头的 banner
 * 才算数。这是本模块唯一容易写错的地方。
 *
 * 探测目标写死 127.0.0.1：frps 与控制面同机，探本机 loopback 覆盖的正是
 * frps→frpc 这一段；后续 SSH banner 仍依赖公网反向连接，不覆盖管理员到云端入站或独立备用路径。
 */
import net from 'node:net'

export const DEFAULT_TUNNEL_INTERVAL_MS = 60_000

/**
 * 打一次探针。
 * @returns {Promise<{ok:boolean, banner?:string, error?:string, ms:number}>}
 */
export function probeOnce({
  host = process.env.H_TUNNEL_PROBE_HOST || '127.0.0.1',
  port = Number(process.env.H_TUNNEL_PROBE_PORT || 22198),
  timeoutMs = Number(process.env.H_TUNNEL_PROBE_TIMEOUT_MS || 8000),
} = {}) {
  const t0 = Date.now()
  return new Promise((resolve) => {
    let done = false
    const finish = (r) => {
      if (done) return
      done = true
      try {
        sock.destroy()
      } catch {
        /* 已关 */
      }
      resolve({ ...r, ms: Date.now() - t0 })
    }
    const sock = net.createConnection({ host, port })
    let received = ''
    sock.setTimeout(timeoutMs)
    sock.on('data', (buf) => {
      received = (received + buf.toString('utf8')).slice(0, 128)
      const banner = received.split('\n')[0].trim()
      if (banner && 'SSH-'.startsWith(banner)) return
      // 只有拿到 SSH banner 才算通：frps 无客户端时会「接受连接然后立刻关」
      if (banner.startsWith('SSH-')) finish({ ok: true, banner })
      else finish({ ok: false, error: `非 SSH 响应：${banner.slice(0, 40)}` })
    })
    sock.once('timeout', () => finish({ ok: false, error: '等 banner 超时' }))
    sock.once('error', (e) => finish({ ok: false, error: String(e.code || e.message).slice(0, 60) }))
    // 对端直接关掉且没发任何数据 = 典型的「frps 在听但后面没人」
    sock.once('close', () => finish({ ok: false, error: '连上后被立即关闭（隧道后端无客户端）' }))
  })
}

/**
 * 常驻探针。状态只在内存里——重启后从「未知」开始重新判定，
 * 刻意不持久化：这是实时健康态，落盘的旧状态反而会误导。
 */
export function createTunnelProbe({
  log = () => {},
  now = () => Date.now(),
  probe = probeOnce,
  host = process.env.H_TUNNEL_PROBE_HOST || '127.0.0.1',
  port = Number(process.env.H_TUNNEL_PROBE_PORT || 22198),
  timeoutMs = Number(process.env.H_TUNNEL_PROBE_TIMEOUT_MS || 8000),
  intervalMs = Number(process.env.H_TUNNEL_PROBE_INTERVAL_MS || DEFAULT_TUNNEL_INTERVAL_MS),
  failThreshold = Number(process.env.H_TUNNEL_PROBE_FAILS || 3),
  recoveryThreshold = Number(process.env.H_TUNNEL_PROBE_RECOVERIES || 2),
  staleAfterMs = Number(process.env.H_TUNNEL_PROBE_STALE_MS || 3 * intervalMs),
  maintenanceTransport = process.env.H_MAINTENANCE_TRANSPORT || 'frp',
} = {}) {
  const transport = String(maintenanceTransport).trim()
  const configuration = { port, timeoutMs, intervalMs, failThreshold, recoveryThreshold, staleAfterMs }
  const invalidConfiguration = Object.entries(configuration)
    .filter(([, value]) => !Number.isSafeInteger(value) || value <= 0)
    .map(([key]) => key)
  if (port > 65535) invalidConfiguration.push('port')
  if (recoveryThreshold < 2) invalidConfiguration.push('recoveryThreshold')
  if (!String(host).trim() || /[\s/\0]/.test(String(host))) invalidConfiguration.push('host')
  if (!['frp', 'mesh'].includes(transport)) invalidConfiguration.push('maintenanceTransport')
  const retired = transport === 'mesh' && invalidConfiguration.length === 0
  const state = {
    ok: null, // null = 还没探过
    since: null, // 当前状态从什么时候开始
    lastOkAt: null,
    lastError: null,
    consecutiveFails: 0,
    lastProbeAt: null,
    /** 已就绪且判定为断——供 bridge 拉去发卡片 */
    down: false,
    lastProbeOk: null,
    firstFailureAt: null,
    consecutiveSuccesses: 0,
    confirmedFailureCount: 0,
    probeError: null,
  }

  let running = null
  async function sample() {
    if (retired) return
    if (invalidConfiguration.length) {
      state.probeError = 'INVALID_PROBE_CONFIGURATION'
      state.lastProbeOk = null
      return
    }
    let r
    try {
      r = await probe({ host, port, timeoutMs })
      if (typeof r?.ok !== 'boolean') throw new Error('invalid probe result')
    } catch {
      state.lastProbeAt = new Date(now()).toISOString()
      state.lastProbeOk = null
      state.consecutiveFails = 0
      state.consecutiveSuccesses = 0
      state.probeError = 'PROBE_EXECUTION_FAILED'
      return
    }
    state.lastProbeAt = new Date(now()).toISOString()
    state.lastProbeOk = r.ok
    state.probeError = null
    if (r.ok) {
      state.consecutiveFails = 0
      state.consecutiveSuccesses += 1
      state.lastOkAt = state.lastProbeAt
      state.lastError = null
      if (state.consecutiveSuccesses >= recoveryThreshold && state.ok !== true) {
        state.ok = true
        state.since = state.lastProbeAt
        log('tunnel probe', '确认恢复', `${host}:${port}`, `连续 ${state.consecutiveSuccesses} 次`)
      }
      if (state.ok === true && state.consecutiveSuccesses >= recoveryThreshold) {
        state.down = false
        state.firstFailureAt = null
        state.confirmedFailureCount = 0
      }
    } else {
      state.consecutiveFails += 1
      state.consecutiveSuccesses = 0
      if (!state.firstFailureAt) state.firstFailureAt = state.lastProbeAt
      state.lastError = r.error || 'unknown'
      // 达到阈值才翻状态，避免一次抖动就告警
      if (state.consecutiveFails >= failThreshold && state.ok !== false) {
        state.ok = false
        state.since = state.lastProbeAt
        state.confirmedFailureCount = state.consecutiveFails
        log('tunnel probe', '判定断开', `${host}:${port}`, state.lastError, `连续 ${state.consecutiveFails} 次`)
      }
      state.down = state.ok === false
    }
  }

  async function tick() {
    if (running) return running
    running = sample()
    try { await running } finally { running = null }
  }

  let timer = null
  return {
    state,
    /** 给 healthz / internal 用的快照 */
    snapshot() {
      const ageMs = state.lastProbeAt ? Math.max(0, now() - Date.parse(state.lastProbeAt)) : null
      const fresh = ageMs !== null && ageMs <= staleAfterMs
      let status = retired ? 'retired' : 'unknown'
      if (!retired && fresh && !state.probeError && state.lastProbeOk !== null) {
        if (state.down) status = state.lastProbeOk ? 'recovering' : 'down'
        else if (state.ok === true) status = !state.lastProbeOk ? 'degraded' : state.consecutiveSuccesses >= recoveryThreshold ? 'healthy' : 'recovering'
        else status = 'checking'
      } else if (!fresh && state.lastProbeAt) status = 'stale'
      return {
        schemaVersion: 2,
        enabled: !retired && invalidConfiguration.length === 0,
        maintenanceTransport: transport,
        monitorPurpose: 'legacy-frp-ssh',
        retirementReason: retired ? 'maintenance_uses_independent_mesh' : null,
        target: `${host}:${port}`,
        ok: fresh && !state.probeError ? state.ok : null,
        confirmedOk: state.ok,
        down: state.down,
        status,
        fresh,
        observationAgeMs: ageMs,
        lastProbeOk: state.lastProbeOk,
        probeError: state.probeError,
        firstFailureAt: state.firstFailureAt,
        since: state.since,
        lastOkAt: state.lastOkAt,
        lastProbeAt: state.lastProbeAt,
        lastError: state.lastError,
        consecutiveFails: state.consecutiveFails,
        consecutiveSuccesses: state.consecutiveSuccesses,
        confirmedFailureCount: state.confirmedFailureCount,
        intervalMs,
        timeoutMs,
        failThreshold,
        recoveryThreshold,
        staleAfterMs,
        configurationErrors: [...new Set(invalidConfiguration)],
        backupVerification: {
          observed: false,
          status: 'unknown',
          reason: 'external_authenticated_ssh_check_required',
          preferredAlias: 'dev198-mesh',
          secondaryAlias: 'dev198-jump',
          legacyAlias: 'dev198-frp',
        },
      }
    },
    async start() {
      await tick() // 起服务就先探一次，别等一个周期
      if (!retired && !invalidConfiguration.length) timer = setInterval(() => void tick(), intervalMs)
      timer?.unref?.()
      log('tunnel probe', retired ? '旧 FRP 运维探针已退役，Mesh 健康仍需外部认证核验' : invalidConfiguration.length ? '配置无效，未启动定时探测' : '已启动', `${host}:${port}`, invalidConfiguration.length ? invalidConfiguration.join(',') : retired ? transport : `每 ${Math.round(intervalMs / 1000)}s`)
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
    },
    tick, // 测试用
  }
}
