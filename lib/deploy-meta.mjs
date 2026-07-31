import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const COMMIT_RE = /^[0-9a-f]{40}$/i
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,160}$/
const HOST_RE = /^[A-Za-z0-9._-]{1,160}$/
const SHA256_RE = /^[0-9a-f]{64}$/i

function validIso(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

export function normalizeDeployMeta(raw) {
  if (!raw || typeof raw !== 'object') return null
  const commit = String(raw.commit || '').trim()
  const branch = String(raw.branch || '').trim()
  const deployedAt = String(raw.deployedAt || '').trim()
  const sourceHost = String(raw.sourceHost || '').trim()
  const fileCount = Number(raw.fileCount)
  const manifestSha256 = String(raw.manifestSha256 || '').trim()
  if (!COMMIT_RE.test(commit)) return null
  if (!BRANCH_RE.test(branch) || branch.includes('..')) return null
  if (!validIso(deployedAt)) return null
  if (!HOST_RE.test(sourceHost)) return null
  if (!Number.isSafeInteger(fileCount) || fileCount < 0) return null
  if (manifestSha256 && !SHA256_RE.test(manifestSha256)) return null
  return {
    available: true,
    schemaVersion: 1,
    commit: commit.toLowerCase(),
    branch,
    deployedAt: new Date(deployedAt).toISOString(),
    sourceHost,
    fileCount,
    dirty: raw.dirty === true,
    ...(manifestSha256 ? { manifestSha256: manifestSha256.toLowerCase() } : {}),
  }
}

export async function loadDeployMeta(root, { log = () => {} } = {}) {
  const file = path.join(path.resolve(root), '.deploy-meta.json')
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
    const normalized = normalizeDeployMeta(parsed)
    if (!normalized) {
      log('deploy meta invalid')
      return { available: false, reason: 'invalid' }
    }
    return normalized
  } catch (error) {
    if (error?.code !== 'ENOENT') log('deploy meta read fail', String(error?.message || error).slice(0, 120))
    return { available: false, reason: error?.code === 'ENOENT' ? 'missing' : 'unreadable' }
  }
}

export function deployVersion(meta) {
  if (!meta?.available || !COMMIT_RE.test(String(meta.commit || ''))) return null
  return `${meta.commit.slice(0, 12)}${meta.dirty ? '+dirty' : ''}`
}

const EXCLUDED_TOP_LEVEL = new Set([
  '.git',
  '.env',
  '.deploy-meta.json',
  'data',
  'node_modules',
  'workspace',
])

async function collectFiles(root) {
  const files = []
  async function walk(dir, relDir = '') {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.name === '.DS_Store' || entry.name.startsWith('._')) continue
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (!relDir && EXCLUDED_TOP_LEVEL.has(entry.name)) continue
      const absolute = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(absolute, rel)
      else if (entry.isFile() || entry.isSymbolicLink()) files.push({ absolute, rel, symlink: entry.isSymbolicLink() })
    }
  }
  await walk(root)
  return files
}

export async function buildDeployManifest(root) {
  const resolvedRoot = path.resolve(root)
  const files = await collectFiles(resolvedRoot)
  const aggregate = crypto.createHash('sha256')
  for (const file of files) {
    const body = file.symlink
      ? Buffer.from(`symlink:${await fs.readlink(file.absolute)}`, 'utf8')
      : await fs.readFile(file.absolute)
    const sha = crypto.createHash('sha256').update(body).digest('hex')
    aggregate.update(`${file.rel}\n${sha}\n`)
  }
  return { fileCount: files.length, manifestSha256: aggregate.digest('hex') }
}

export async function writeDeployMeta(root, input) {
  const resolvedRoot = path.resolve(root)
  const manifest = await buildDeployManifest(resolvedRoot)
  const normalized = normalizeDeployMeta({
    ...input,
    deployedAt: input?.deployedAt || new Date().toISOString(),
    ...manifest,
  })
  if (!normalized) throw new Error('部署元数据参数不合法')
  const file = path.join(resolvedRoot, '.deploy-meta.json')
  const temp = `${file}.tmp.${process.pid}`
  await fs.writeFile(temp, `${JSON.stringify(normalized, null, 2)}\n`, { mode: 0o644 })
  await fs.rename(temp, file)
  return normalized
}
