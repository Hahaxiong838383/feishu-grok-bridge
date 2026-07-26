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
 * 注意它的杀伤面**只是运维通道**：bridge 是出站连接，隧道断了 Bot 照常工作。
 * 所以它不会以「用户报障」的形式暴露 —— 只会在你急着进去排查时才发现进不去。
 * 这正是最该上探针的那类故障。
 *
 * ## 判活方式：必须等到 SSH banner，不能只看 TCP 连得上
 *
 * frps 在没有客户端时**照样接受 TCP 连接**，然后立刻关掉。所以
 * 「connect 成功」不等于「隧道通」——只有真读到 `SSH-` 开头的 banner
 * 才算数。这是本模块唯一容易写错的地方。
 *
 * 探测目标写死 127.0.0.1：frps 与控制面同机，探本机 loopback 覆盖的正是
 * frps→frpc 这一段，且不经过公网、不受外部网络抖动干扰。
 */
import net from 'node:net'

const HOST = process.env.H_TUNNEL_PROBE_HOST || '127.0.0.1'
const PORT = Number(process.env.H_TUNNEL_PROBE_PORT || 22198)
const TIMEOUT_MS = Number(process.env.H_TUNNEL_PROBE_TIMEOUT_MS || 8000)
const INTERVAL_MS = Number(process.env.H_TUNNEL_PROBE_INTERVAL_MS || 5 * 60 * 1000)
/** 连续失败几次才算「断了」——单次失败可能只是瞬时抖动，不值得告警。 */
const FAIL_THRESHOLD = Number(process.env.H_TUNNEL_PROBE_FAILS || 3)

/**
 * 打一次探针。
 * @returns {Promise<{ok:boolean, banner?:string, error?:string, ms:number}>}
 */
export function probeOnce({ host = HOST, port = PORT, timeoutMs = TIMEOUT_MS } = {}) {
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
    sock.setTimeout(timeoutMs)
    sock.once('data', (buf) => {
      const banner = buf.toString('utf8', 0, 64).split('\n')[0].trim()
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
export function createTunnelProbe({ log = () => {} } = {}) {
  const state = {
    ok: null, // null = 还没探过
    since: null, // 当前状态从什么时候开始
    lastOkAt: null,
    lastError: null,
    consecutiveFails: 0,
    lastProbeAt: null,
    /** 已就绪且判定为断——供 bridge 拉去发卡片 */
    down: false,
  }

  async function tick() {
    const r = await probeOnce()
    state.lastProbeAt = new Date().toISOString()
    if (r.ok) {
      state.consecutiveFails = 0
      state.lastOkAt = state.lastProbeAt
      state.lastError = null
      if (state.ok !== true) {
        state.ok = true
        state.since = state.lastProbeAt
        log('tunnel probe', '恢复', `${HOST}:${PORT}`, `${r.ms}ms`)
      }
      state.down = false
    } else {
      state.consecutiveFails += 1
      state.lastError = r.error || 'unknown'
      // 达到阈值才翻状态，避免一次抖动就告警
      if (state.consecutiveFails >= FAIL_THRESHOLD && state.ok !== false) {
        state.ok = false
        state.since = state.lastProbeAt
        log('tunnel probe', '判定断开', `${HOST}:${PORT}`, state.lastError, `连续 ${state.consecutiveFails} 次`)
      }
      state.down = state.ok === false
    }
  }

  let timer = null
  return {
    state,
    /** 给 healthz / internal 用的快照 */
    snapshot() {
      return {
        target: `${HOST}:${PORT}`,
        ok: state.ok,
        down: state.down,
        since: state.since,
        lastOkAt: state.lastOkAt,
        lastProbeAt: state.lastProbeAt,
        lastError: state.lastError,
        consecutiveFails: state.consecutiveFails,
      }
    },
    async start() {
      await tick() // 起服务就先探一次，别等一个周期
      timer = setInterval(() => void tick().catch(() => {}), INTERVAL_MS)
      timer.unref?.()
      log('tunnel probe', '已启动', `${HOST}:${PORT}`, `每 ${Math.round(INTERVAL_MS / 1000)}s`)
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
    },
    tick, // 测试用
  }
}
