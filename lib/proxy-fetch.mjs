/**
 * 经 HTTP 代理（CONNECT 隧道）发请求的最小实现——只给控制面调用当**兜底**用。
 *
 * 为什么要有它（2026-09-22 事故）：公司出口到控制面 8.218.26.17 的 443 被挡了 9 分钟
 * （22/80 端口、ping 都通，只封 443），dev198 走本机 xray 代理却能通（curl 尊重
 * HTTPS_PROXY 环境变量，200）。可 Node 的全局 fetch（undici）**不读代理环境变量**，
 * 桥接/worker 对控制面的所有调用都是直连，于是凭据同步、续租、上报全部 fetch failed，
 * 最后按 TTL 拆掉 17 个 Bot 的长连接。
 *
 * 不引第三方包：仓里 https-proxy-agent 只是 lark-sdk→axios 的间接依赖，dev198 上没提升到
 * node_modules 根目录，import 会炸；用 node:http 发 CONNECT、node:tls 在隧道上握手、
 * node:https 正常发请求，三十行搞定，还省掉一次 npm install。
 *
 * 错误文案统一带 `fetch failed` / `aborted due to timeout` 前缀——下游
 * isControlTransportError() 靠这些词把它归到「传输层失败」而不是业务 4xx。
 */
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'

/** 与 curl 同口径：HTTPS_PROXY > https_proxy > HTTP_PROXY > http_proxy。 */
export function pickProxyUrl(env = process.env) {
  const raw = String(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || '').trim()
  if (!raw) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'http:') return null // 只做 HTTP CONNECT；socks 不接
    return raw
  } catch {
    return null
  }
}

/** curl 语义的 NO_PROXY：`*`；`.example.com` 匹配子域；`example.com` 匹配本身与子域。 */
export function hostInNoProxy(hostname, env = process.env) {
  const host = String(hostname || '').toLowerCase()
  if (!host) return false
  for (const tokenRaw of String(env.NO_PROXY || env.no_proxy || '').split(',')) {
    const t = tokenRaw.trim().toLowerCase()
    if (!t) continue
    if (t === '*') return true
    const bare = t.startsWith('.') ? t.slice(1) : t
    if (host === bare || host.endsWith(`.${bare}`)) return true
  }
  return false
}

/** 向代理发 CONNECT，成功后返回裸 TCP socket（隧道）。 */
export function connectViaHttpProxy({ proxyUrl, host, port, timeoutMs = 10_000 }) {
  const p = new URL(proxyUrl)
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: p.hostname,
      port: Number(p.port) || 80,
      method: 'CONNECT',
      path: `${host}:${port}`,
      headers: { Host: `${host}:${port}` },
      timeout: timeoutMs,
    })
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        reject(new Error(`fetch failed (proxy CONNECT ${res.statusCode})`))
        return
      }
      resolve(socket)
    })
    req.once('timeout', () => req.destroy(new Error('aborted due to timeout (proxy CONNECT)')))
    req.once('error', (err) => reject(err?.message?.includes('fetch failed') ? err : new Error(`fetch failed (proxy): ${err?.message || err}`)))
    req.end()
  })
}

/**
 * fetch 的极简替身：只支持 JSON/文本请求体，返回 {ok,status,headers,text(),json()}。
 * 目标 https → 在隧道上做 TLS（servername 用目标主机名，证书照常校验）；http → 直接走隧道。
 */
export async function fetchViaProxy(url, { method = 'GET', headers = {}, body, timeoutMs = 15_000, proxyUrl } = {}) {
  if (!proxyUrl) throw new Error('fetch failed (proxy): no proxy url')
  const u = new URL(url)
  const secure = u.protocol === 'https:'
  const port = Number(u.port) || (secure ? 443 : 80)
  const tunnel = await connectViaHttpProxy({ proxyUrl, host: u.hostname, port, timeoutMs })
  const payload = body === undefined || body === null ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request({
      host: u.hostname,
      port,
      path: `${u.pathname}${u.search}`,
      method,
      headers: {
        ...headers,
        Host: u.host,
        ...(payload !== undefined ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        Connection: 'close',
      },
      // ⚠️ 不能写 agent:false——那会让 Node 新建一个默认 Agent 并**无视 createConnection**，
      // 请求就直连目标、绕过隧道（测试里目标本机可达所以照样 200，只是隧道被晾着）。
      // 只有 agent 缺省时 createConnection 才生效（_http_client.js：无 agent 分支）。
      createConnection: () => (secure ? tls.connect({ socket: tunnel, servername: u.hostname }) : tunnel),
      timeout: timeoutMs,
    })
    const done = () => {
      try {
        tunnel.destroy()
      } catch {
        /* ignore */
      }
    }
    req.once('timeout', () => req.destroy(new Error('aborted due to timeout (proxy)')))
    req.once('error', (err) => {
      done()
      reject(new Error(`fetch failed (proxy): ${err?.message || err}`))
    })
    req.once('response', (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.once('error', (err) => {
        done()
        reject(new Error(`fetch failed (proxy): ${err?.message || err}`))
      })
      res.once('end', () => {
        done()
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          headers: res.headers,
          text: async () => text,
          json: async () => JSON.parse(text),
        })
      })
    })
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}
