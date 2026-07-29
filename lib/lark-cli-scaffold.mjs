import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

function collectAppIds(value, appIds = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectAppIds(item, appIds)
    return appIds
  }
  if (!value || typeof value !== 'object') return appIds
  for (const [key, item] of Object.entries(value)) {
    const normalized = key.toLowerCase().replaceAll('_', '')
    if ((normalized === 'appid' || normalized === 'appkey') && typeof item === 'string' && item.trim()) {
      appIds.add(item.trim())
    }
    collectAppIds(item, appIds)
  }
  return appIds
}

async function inspectConfig(configFile, appId) {
  try {
    const parsed = JSON.parse(await fs.readFile(configFile, 'utf8'))
    const appIds = collectAppIds(parsed)
    return {
      exists: true,
      matches: appIds.size === 1 && appIds.has(appId),
      appCount: appIds.size,
    }
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, matches: false, appCount: 0 }
    return { exists: true, matches: false, appCount: 0 }
  }
}

function cliEnv(userRoot) {
  const nodeBin = path.join(process.env.HOME || '/home/chuan', '.local', 'node', 'bin')
  return {
    HOME: userRoot,
    PATH: `${nodeBin}:/usr/bin:/bin`,
    LANG: 'C.UTF-8',
    LARK_CLI_NO_PROXY: '1',
  }
}

function runInit({ cliBin, userRoot, appId, appSecret, brand, spawnFn }) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(
      cliBin,
      [
        'config',
        'init',
        '--app-id',
        appId,
        '--app-secret-stdin',
        '--brand',
        brand === 'lark' ? 'lark' : 'feishu',
        '--lang',
        'zh_cn',
      ],
      {
        env: cliEnv(userRoot),
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    )
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > 8_000) stderr = stderr.slice(-8_000)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`lark-cli config init exit ${code}: ${stderr.slice(-240)}`))
    })
    child.stdin.end(appSecret)
  })
}

export async function ensureLarkCliConfig({
  userRoot,
  appId,
  appSecret,
  brand = 'feishu',
  cliBin = process.env.LARK_CLI_BIN || path.join(process.env.HOME || '/home/chuan', '.local', 'node', 'bin', 'lark-cli'),
  spawnFn = spawn,
  log = () => {},
} = {}) {
  if (!userRoot || !appId || !appSecret) throw new Error('lark-cli scaffold requires userRoot/app credentials')
  const configFile = path.join(userRoot, '.lark-cli', 'config.json')
  const before = await inspectConfig(configFile, appId)
  if (before.matches) {
    return { ready: true, created: false, configFile }
  }
  await fs.mkdir(userRoot, { recursive: true })
  await fs.mkdir(path.dirname(configFile), { recursive: true })
  const backupFile = before.exists
    ? `${configFile}.backup-${Date.now()}-${process.pid}`
    : ''
  if (backupFile) await fs.copyFile(configFile, backupFile)
  try {
    await runInit({ cliBin, userRoot, appId, appSecret, brand, spawnFn })
    const after = await inspectConfig(configFile, appId)
    if (!after.matches) {
      throw new Error(`lark-cli config init did not select current app (appCount=${after.appCount})`)
    }
  } catch (err) {
    if (backupFile) await fs.copyFile(backupFile, configFile)
    else await fs.rm(configFile, { force: true })
    const safe = String(err?.message || err).split(appSecret).join('[REDACTED]')
    throw new Error(safe)
  }
  const migrated = before.exists
  log('lark-cli config ready', `uidRoot=${path.basename(userRoot)}`, migrated ? 'migrated' : 'created')
  return {
    ready: true,
    created: !migrated,
    migrated,
    configFile,
    backupFile: backupFile || null,
  }
}
