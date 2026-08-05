import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'

const MAX_BODY_BYTES = 64 * 1024

export async function ensureScheduleCliInstalled({ sourceFile, sharedRoot, log = () => {} } = {}) {
  if (!sourceFile || !sharedRoot) throw new Error('schedule cli install requires sourceFile/sharedRoot')
  const targetDir = path.join(sharedRoot, 'bin')
  const targetFile = path.join(targetDir, 'h-schedule')
  const source = await fs.readFile(sourceFile)
  let current = null
  try {
    current = await fs.readFile(targetFile)
  } catch {
    /* 首次安装 */
  }
  if (!current || !current.equals(source)) {
    await fs.mkdir(targetDir, { recursive: true, mode: 0o755 })
    const tmp = `${targetFile}.tmp.${process.pid}`
    await fs.writeFile(tmp, source, { mode: 0o755 })
    await fs.rename(tmp, targetFile)
    log('schedule cli installed', targetFile)
  }
  await fs.chmod(targetFile, 0o755)
  return targetFile
}

async function readJson(request) {
  let raw = ''
  for await (const chunk of request) {
    raw += chunk
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) throw new Error('request too large')
  }
  return raw ? JSON.parse(raw) : {}
}

function reply(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(`${JSON.stringify(body)}\n`)
}

export async function startScheduleActionGateway({
  uid,
  userRoot,
  controlClient,
  log = () => {},
} = {}) {
  if (!uid || !userRoot || !controlClient?.enabled || typeof controlClient.scheduleAction !== 'function') {
    return null
  }
  // Unix socket 的 sun_path 在 macOS/Linux 都很短；放用户根下的短文件名，
  // 既保持租户目录隔离，也避免 Mini native 的长部署路径把 socket 截断。
  const socketPath = path.join(userRoot, '.h-s')
  await fs.mkdir(userRoot, { recursive: true })
  await fs.rm(socketPath, { force: true }).catch(() => {})

  const server = http.createServer(async (request, response) => {
    const pathname = new URL(request.url || '/', 'http://schedule.local').pathname
    const action = pathname === '/v1/schedules/create'
      ? 'create'
      : pathname === '/v1/schedules/list'
        ? 'list'
        : pathname === '/v1/schedules/cancel'
          ? 'cancel'
          : ''
    if (request.method !== 'POST' || !action) {
      reply(response, 404, { ok: false, error: 'not found' })
      return
    }
    try {
      const body = await readJson(request)
      const result = await controlClient.scheduleAction(uid, action, body)
      reply(response, 200, result)
    } catch (error) {
      const status = Number(error?.status) >= 400 && Number(error?.status) < 500 ? Number(error.status) : 400
      reply(response, status, { ok: false, error: String(error?.message || error).slice(0, 240) })
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, resolve)
  })
  try {
    await fs.chmod(socketPath, 0o600)
  } catch (error) {
    await new Promise((resolve) => server.close(resolve))
    throw error
  }
  log('schedule action gateway ready', `uid=${uid}`)

  return {
    socketPath,
    async close() {
      await new Promise((resolve) => server.close(resolve))
      await fs.rm(socketPath, { force: true }).catch(() => {})
    },
  }
}
