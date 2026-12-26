/**
 * 出口健康探针 —— 复刻生产路径判断「模型调用这条路通不通」。
 *
 * 为什么存在（2026-09-11 事故）：xray 的 balancer 候选没有探活数据 → 全部回落到
 * fallbackTag，而回落目标指向 Mini 的一个已失效 WiFi 地址。结果是所有模型调用挂死，
 * 而 `/healthz` 一直显示 18/18 connected、ok:true —— 飞书流量在 NO_PROXY 白名单里
 * 根本不走代理。**「Bot 在线」与「模型调用通」是两条独立通路，前者证明不了后者。**
 * 事故持续约 3 小时，代价是单次模型等待 p90 从 12–18 s 涨到 475 s、任务中位时长
 * 从 2–4 min 涨到 20.8 min（每轮空等 8 min × 重试 4 轮才失败）。
 *
 * 探测方式：对本机代理发 HTTP CONNECT，看隧道能不能建起来。
 * 为什么不用 node fetch：它**不读 proxy 环境变量**（见 ops/egress-probe.mjs 的实测记录），
 * 用它探到的是另一条路——又一次「测的路径不是生产路径」。
 *
 * 安全边界（这东西会拦任务，必须处处 fail-open）：
 *   - 没配代理 → 不探、不判死
 *   - 单次失败不判死，要连续 failThreshold 次
 *   - 探针自身抛错只记账，不向调用方传播
 *   - `H_EGRESS_GATE=0` → 只观测不拦截
 */

import net from 'node:net'
import tls from 'node:tls'

const DEFAULT_TARGET = 'cli-chat-proxy.grok.com:443'

function parseProxy(raw) {
  const s = String(raw || '').trim()
  if (!s) return null
  const m = s.match(/^(?:[a-z0-9+.-]+:\/\/)?(?:[^@/]*@)?([^:/?#]+)(?::(\d+))?/i)
  if (!m) return null
  const host = m[1]
  const port = Number(m[2] || 80)
  if (!host || !Number.isFinite(port) || port <= 0) return null
  return { host, port }
}

async function realConnect(host, port, timeoutMs) {
  return await new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(error)
    }
    socket.setTimeout(timeoutMs, () => fail(new Error(`connect timeout after ${timeoutMs}ms`)))
    socket.once('error', fail)
    socket.once('connect', () => {
      if (settled) return
      settled = true
      socket.setTimeout(0)
      resolve({
        write: (data) => socket.write(data),
        readLine: () =>
          new Promise((res, rej) => {
            let buf = ''
            const timer = setTimeout(() => rej(new Error(`read timeout after ${timeoutMs}ms`)), timeoutMs)
            const onData = (chunk) => {
              buf += String(chunk)
              const idx = buf.indexOf('\n')
              if (idx >= 0) {
                clearTimeout(timer)
                socket.off('data', onData)
                res(buf.slice(0, idx).trim())
              }
            }
            socket.on('data', onData)
            socket.once('error', (e) => {
              clearTimeout(timer)
              rej(e)
            })
          }),
        // ⚠️ 必须做这一步：HTTP 代理对 CONNECT 往往**先回 200 再去建上游**，
        // 隧道后来建不起来它不会改口。2026-09-11 那次事故就是这个形态——
        // CONNECT 拿到 200，TLS 握手才失败（curl 报 exit 35）。
        // 只验 CONNECT 的探针在真故障下恒绿，等于没有区分力。
        startTls: (servername) =>
          new Promise((res, rej) => {
            const timer = setTimeout(() => {
              secure.destroy()
              rej(new Error(`tls timeout after ${timeoutMs}ms`))
            }, timeoutMs)
            const secure = tls.connect({ socket, servername, ALPNProtocols: ['http/1.1'] })
            secure.once('secureConnect', () => {
              clearTimeout(timer)
              secure.destroy()
              res(true)
            })
            secure.once('error', (e) => {
              clearTimeout(timer)
              rej(e)
            })
          }),
        destroy: () => socket.destroy(),
      })
    })
  })
}

export function createEgressHealth({
  proxy,
  target,
  intervalMs,
  timeoutMs,
  failThreshold,
  gate,
  connect = realConnect,
  now = Date.now,
  log = () => {},
} = {}) {
  // ⚠️ 这些默认值**必须延迟到用的时候再读 env**：bridge.mjs 在模块顶层就构造本对象，
  // 而 `.env` 要到 main() 里才 loadEnvFile —— 构造时读 = 永远拿默认值，且**表面完全正常**
  // （2026-09-11 首次上产就踩到：.env 里写的 target 根本没生效，healthz 显示的是默认值）。
  // 同一个坑 dispatchHold 用 `maxWaitMs: () => …` 躲过，这里统一走 cfg()。
  const cfg = () => {
    const rawProxy =
      proxy ?? (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || '')
    return {
      proxy: rawProxy,
      parsed: parseProxy(rawProxy),
      target: target ?? (process.env.H_EGRESS_TARGET_HOSTPORT || DEFAULT_TARGET),
      intervalMs: Math.max(10_000, intervalMs ?? (Number(process.env.H_EGRESS_PROBE_INTERVAL_MS) || 60_000)),
      timeoutMs: Math.max(1_000, timeoutMs ?? (Number(process.env.H_EGRESS_PROBE_TIMEOUT_MS) || 12_000)),
      failThreshold: Math.max(1, failThreshold ?? (Number(process.env.H_EGRESS_FAIL_THRESHOLD) || 2)),
      gate: gate ?? (process.env.H_EGRESS_GATE !== '0'),
    }
  }
  let ok = true
  let consecutiveFails = 0
  let checks = 0
  let lastOkAt = null
  let lastFailAt = null
  let lastError = null
  let downSince = null
  let timer = null
  let running = false

  async function probeOnce() {
    const c = cfg()
    if (!c.parsed) return { ok: true, skipped: 'no-proxy' }
    checks += 1
    let socket = null
    try {
      socket = await connect(c.parsed.host, c.parsed.port, c.timeoutMs)
      socket.write(`CONNECT ${c.target} HTTP/1.1\r\nHost: ${c.target}\r\n\r\n`)
      const line = await socket.readLine()
      if (!/^HTTP\/1\.[01] 200/.test(String(line || ''))) {
        throw new Error(`proxy refused CONNECT: ${String(line || '<empty>').slice(0, 80)}`)
      }
      // CONNECT 的 200 只说明代理接单了。真正要证明的是隧道能到上游——握一次 TLS。
      if (typeof socket.startTls === 'function') {
        await socket.startTls(String(c.target).split(':')[0])
      }
      consecutiveFails = 0
      lastOkAt = new Date(now()).toISOString()
      lastError = null
      if (!ok || downSince) {
        log('egress recovered', `target=${c.target}`, `downFor=${downSince || 'n/a'}`)
      }
      ok = true
      downSince = null
      return { ok: true }
    } catch (error) {
      consecutiveFails += 1
      lastFailAt = new Date(now()).toISOString()
      lastError = String(error?.message || error).slice(0, 160)
      if (consecutiveFails >= c.failThreshold && ok) {
        ok = false
        downSince = lastFailAt
        log('egress down', `target=${c.target}`, `fails=${consecutiveFails}`, `err=${lastError}`)
      }
      return { ok: false, error: lastError }
    } finally {
      try {
        socket?.destroy()
      } catch {}
    }
  }

  function isDown() {
    const c = cfg()
    return Boolean(c.gate && c.parsed && !ok)
  }

  function snapshot() {
    const c = cfg()
    return {
      enabled: Boolean(c.parsed),
      gate: c.gate,
      target: c.target,
      proxy: c.parsed ? `${c.parsed.host}:${c.parsed.port}` : null,
      ok,
      consecutiveFails,
      checks,
      lastOkAt,
      lastFailAt,
      lastError,
      downSince,
    }
  }

  function start() {
    const c = cfg()
    if (!c.parsed || timer) return false
    const tick = () => {
      if (running) return
      running = true
      probeOnce()
        .catch(() => {})
        .finally(() => {
          running = false
        })
    }
    timer = setInterval(tick, c.intervalMs)
    timer.unref?.()
    tick()
    return true
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  return { start, stop, probeOnce, isDown, snapshot }
}

// A shared proxy does not imply shared model availability. Keep the legacy
// target override scoped to Grok and never borrow its verdict for another engine.
export function createEngineEgress(options = {}) {
  const grok = createEgressHealth(options)
  const antigravity = createEgressHealth({ ...options, target: 'daily-cloudcode-pa.googleapis.com:443' })
  return {
    grok,
    antigravity,
    forEngine(engine) {
      if (!engine || engine === 'grok') return grok
      return engine === 'antigravity' ? antigravity : null
    },
  }
}
