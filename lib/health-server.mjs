/**
 * Local HTTP health probe for systemd / scripts.
 * GET /health  → JSON status (200 ok / 503 degraded)
 * GET /ready   → alias
 */
import http from 'node:http'

/**
 * Mutable health snapshot holder.
 */
export function createHealthState(seed = {}) {
  return {
    connected: false,
    startedAt: null,
    lastInboundAt: null,
    lastOutboundOkAt: null,
    lastError: null,
    botOpenId: '',
    appId: '',
    mode: 'ws',
    ...seed,
  }
}

/**
 * @param {object} opts
 * @param {() => object} opts.getSnapshot  pure status object
 * @param {number} [opts.port]
 * @param {string} [opts.host]
 * @param {Function} [opts.log]
 * @param {(snap: object) => boolean} [opts.isOk]
 * @returns {{ server: import('node:http').Server|null, port: number, close: () => Promise<void> }}
 */
export function startHealthServer(opts = {}) {
  const port = Number(opts.port ?? process.env.HEALTH_PORT ?? 18765)
  const host = String(opts.host || process.env.HEALTH_HOST || '127.0.0.1')
  const log = opts.log || (() => {})
  const getSnapshot = opts.getSnapshot || (() => ({}))
  const isOk =
    opts.isOk ||
    ((s) => {
      if (s.ok === false) return false
      if (s.connected === false) return false
      return true
    })

  if (!port || port <= 0) {
    log('health server disabled (HEALTH_PORT=0)')
    return {
      server: null,
      port: 0,
      close: async () => {},
    }
  }

  const server = http.createServer((req, res) => {
    const url = String(req.url || '/').split('?')[0]
    if (req.method === 'GET' && (url === '/health' || url === '/healthz' || url === '/ready')) {
      let snap
      try {
        snap = getSnapshot() || {}
      } catch (err) {
        snap = { ok: false, error: String(err?.message || err).slice(0, 200) }
      }
      const body = {
        ok: isOk(snap),
        ts: new Date().toISOString(),
        ...snap,
      }
      // force ok field after spread
      body.ok = isOk(snap)
      const code = body.ok ? 200 : 503
      const json = JSON.stringify(body)
      res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(json)
      return
    }
    if (req.method === 'GET' && url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('feishu-grok-bridge health — try GET /health\n')
      return
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' })
    res.end('not found\n')
  })

  server.on('error', (err) => {
    log('health server error', String(err.message || err).slice(0, 160))
  })

  return new Promise((resolve, reject) => {
    server.listen(port, host, () => {
      log('health server', `http://${host}:${port}/health`)
      resolve({
        server,
        port,
        host,
        close: () =>
          new Promise((resClose) => {
            server.close(() => resClose())
          }),
      })
    })
    server.once('error', reject)
  })
}

/**
 * Build a standard snapshot from runtime pieces.
 */
export function buildHealthSnapshot({
  health,
  sessionQueue,
  sessionRuntime,
  liveGrokSessions,
  maxParallel,
  extra = {},
} = {}) {
  const h = health || {}
  const queues = typeof sessionQueue?.snapshot === 'function'
    ? sessionQueue.snapshot()
    : typeof sessionQueue?.depth === 'function'
      ? { note: 'depth-per-key only' }
      : null

  let queueDepthTotal = 0
  let activeSessions = 0
  if (sessionRuntime && typeof sessionRuntime.listKeys === 'function') {
    const keys = sessionRuntime.listKeys()
    for (const k of keys) {
      const d = sessionRuntime.depth?.(k) || {}
      if (Number(d.queued || 0) > 0 || Number(d.running || 0) > 0 || Number(d.children || 0) > 0) {
        activeSessions += 1
      }
      queueDepthTotal += Number(d.queued || 0) + Number(d.running || 0)
    }
  } else if (typeof sessionQueue?.totalDepth === 'function') {
    queueDepthTotal = sessionQueue.totalDepth()
  }

  const live =
    liveGrokSessions instanceof Set
      ? liveGrokSessions.size
      : Number(liveGrokSessions || 0)

  return {
    service: 'feishu-grok-bridge',
    connected: Boolean(h.connected),
    mode: h.mode || 'ws',
    startedAt: h.startedAt,
    uptimeSec: h.startedAt
      ? Math.round((Date.now() - h.startedAt) / 1000)
      : null,
    lastInboundAt: h.lastInboundAt,
    lastOutboundOkAt: h.lastOutboundOkAt,
    lastError: h.lastError ? String(h.lastError).slice(0, 300) : null,
    botOpenId: h.botOpenId || '',
    appId: h.appId || '',
    maxParallel: maxParallel ?? null,
    liveGrokSessions: live,
    activeSessions,
    queueDepthTotal,
    queues,
    ...extra,
  }
}
