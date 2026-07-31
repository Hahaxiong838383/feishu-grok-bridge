import http from 'node:http'

export async function readJson(req, limit = 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('request body too large'), { statusCode: 413 })
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw Object.assign(new Error('invalid JSON'), { statusCode: 400 })
  }
}

export function sendJson(res, statusCode, body) {
  const data = Buffer.from(JSON.stringify(body))
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': data.length,
    'cache-control': 'no-store',
  })
  res.end(data)
}

export function createJsonServer({ name, routes, log = () => {} }) {
  return http.createServer(async (req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    const handler = routes[`${req.method || 'GET'} ${pathname}`]
    if (!handler) return sendJson(res, 404, { ok: false, service: name, error: 'not_found' })
    try {
      const body = req.method === 'GET' ? {} : await readJson(req)
      const output = await handler({ req, body, pathname })
      sendJson(res, output?.statusCode || 200, output?.body ?? output ?? { ok: true })
    } catch (error) {
      const statusCode = Number(error?.statusCode) || 500
      const safeError = String(error?.message || error || 'internal error').slice(0, 240)
      log(name, 'request failed', pathname, safeError)
      sendJson(res, statusCode, { ok: false, service: name, error: safeError, code: error?.code || null })
    }
  })
}

export async function listen(server, { host = '127.0.0.1', port = 0 } = {}) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  const address = server.address()
  return `http://${host}:${address.port}`
}

export async function closeServer(server) {
  if (!server?.listening) return
  await new Promise((resolve) => server.close(resolve))
}

export async function postJson(url, body, { timeoutMs = 5000 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const json = await response.json()
    if (!response.ok) {
      const error = new Error(json?.error || `HTTP ${response.status}`)
      error.statusCode = response.status
      error.response = json
      throw error
    }
    return json
  } finally {
    clearTimeout(timer)
  }
}

export async function getJson(url, { timeoutMs = 3000 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const response = await fetch(url, { signal: controller.signal })
    const json = await response.json()
    if (!response.ok) throw new Error(json?.error || `HTTP ${response.status}`)
    return json
  } finally {
    clearTimeout(timer)
  }
}
