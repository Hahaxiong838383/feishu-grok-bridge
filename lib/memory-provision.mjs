/**
 * H-P3.1 · 为每个用户拉起**专属的** ai-memory 实例，并交出 {port, token}。
 *
 * 架构缘由（2026-07-25 阶段 0 门控实测）：ai-memory 的多用户是**归属标注**不是
 * 隔离边界——新建用户 token 实测可读全库。故隔离下沉到进程 + data-dir：
 * 每人一端口、一份 SQLite、一个 token；实测跨实例双向 401。
 *
 * data-dir 在 /srv/h-platform/memory/<uid>（**沙箱挂载之外**，沙箱挂的是
 * users/<uid>），所以 agent 只能经 MCP 访问自己的记忆，碰不到 DB 与 token 文件。
 *
 * 供给逻辑全在 scripts/ai-memory-provision.sh 里（幂等、可单独手跑排障），
 * 本模块只负责调用它 + 读回结果 + 缓存。
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
const PROVISION_TIMEOUT_MS = 45_000

/** uid → {port, token}；进程内缓存，避免每次启动 App 都跑一遍脚本。 */
const cache = new Map()

export function memoryProvisionScript(root, platform = process.platform) {
  if (process.env.H_MEMORY_PROVISION_SCRIPT) return process.env.H_MEMORY_PROVISION_SCRIPT
  return path.join(
    root,
    'scripts',
    platform === 'darwin' ? 'ai-memory-provision-macos.sh' : 'ai-memory-provision.sh',
  )
}

export function memoryServiceLabel(uid) {
  return `com.hplatform.memory.${uid}`
}

/**
 * 确保该用户的记忆实例已就绪。
 * @returns {Promise<{port:number, token:string}|null>} 失败返回 null（不阻断 App 启动——
 *   没有记忆只是少一个能力，不该让用户连不上 Bot）
 */
export async function ensureUserMemory(uid, { root, log = () => {} } = {}) {
  if (!uid || !/^[A-Za-z0-9_.-]{1,64}$/.test(uid)) return null
  if (cache.has(uid)) return cache.get(uid)

  try {
    const { stdout } = await exec('bash', [memoryProvisionScript(root), uid], {
      timeout: PROVISION_TIMEOUT_MS,
      env: process.env,
    })
    const line = String(stdout).trim().split('\n').pop() || ''
    if (!line.startsWith('✓')) {
      log('memory provision not ready', uid, line.slice(0, 160))
      return null
    }
    const info = await readInfo(uid)
    if (info) {
      cache.set(uid, info)
      log('memory ready', uid, `port=${info.port}`)
    }
    return info
  } catch (err) {
    // 供给失败不阻断：记忆是增益能力，不是对话主链路的依赖
    log('memory provision fail', uid, String(err.message || err).slice(0, 160))
    return null
  }
}

async function readInfo(uid) {
  try {
    const ports = JSON.parse(await fs.readFile(path.join(MEMORY_ROOT, 'ports.json'), 'utf8'))
    const port = Number(ports[uid])
    if (!Number.isFinite(port)) return null
    const token = (await fs.readFile(path.join(MEMORY_ROOT, uid, 'auth.token'), 'utf8')).trim()
    if (!token) return null
    return { port, token }
  } catch {
    return null
  }
}

/** 用户停用/删除时收掉实例（释放端口留给注册表，不回收——uid 复用要拿回同一份库）。 */
export async function stopUserMemory(uid, { log = () => {} } = {}) {
  if (!uid || !/^[A-Za-z0-9_.-]{1,64}$/.test(uid)) return
  cache.delete(uid)
  try {
    if (process.platform === 'darwin') {
      await exec(
        'launchctl',
        ['bootout', `gui/${process.getuid()}/${memoryServiceLabel(uid)}`],
        { timeout: 15_000 },
      )
    } else {
      await exec('systemctl', ['--user', 'stop', `h-memory@${uid}`], { timeout: 15_000 })
    }
    log('memory stopped', uid)
  } catch (err) {
    log('memory stop fail', uid, String(err.message || err).slice(0, 120))
  }
}
