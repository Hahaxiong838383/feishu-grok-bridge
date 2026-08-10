import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

export const RUNTIME_RELEASE_PROVENANCE_SCHEMA_VERSION = '1.0.0'
export const RUNTIME_RELEASE_PROVENANCE_FILE = 'runtime-release-provenance.json'

const SHA256_RE = /^[a-f0-9]{64}$/
const SOURCE_COMMIT_RE = /^[a-f0-9]{40}$/
const RELEASE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function checkedAt(now) {
  const value = now()
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString()
}

function relativeFilePath(value) {
  const file = String(value || '')
  if (!file || file.length > 240 || file.includes('\\') || file.includes('\0')) {
    throw new Error('release provenance file path is invalid')
  }
  if (path.posix.isAbsolute(file) || path.posix.normalize(file) !== file || file.startsWith('../')) {
    throw new Error('release provenance file path must remain inside app root')
  }
  return file
}

function canonicalFiles(files) {
  const seen = new Set()
  const normalized = files.map((entry) => {
    const file = relativeFilePath(entry?.path)
    const digest = String(entry?.sha256 || '').toLowerCase()
    if (!SHA256_RE.test(digest)) throw new Error(`invalid sha256 for ${file}`)
    if (seen.has(file)) throw new Error(`duplicate release provenance file: ${file}`)
    seen.add(file)
    return { path: file, sha256: digest }
  }).sort((left, right) => left.path.localeCompare(right.path))
  if (normalized.length === 0 || normalized.length > 256) {
    throw new Error('release provenance files must contain 1..256 entries')
  }
  return normalized
}

export function calculateRuntimeFileSetHash(files) {
  const canonical = canonicalFiles(files)
  return sha256(canonical.map((entry) => `${entry.path}\0${entry.sha256}\n`).join(''))
}

function validateManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('release provenance manifest must be an object')
  if (raw.schemaVersion !== RUNTIME_RELEASE_PROVENANCE_SCHEMA_VERSION) throw new Error('unsupported release provenance schema')

  const sourceCommit = String(raw.sourceCommit || '').toLowerCase()
  const releaseId = String(raw.releaseId || '')
  const version = String(raw.version || '')
  const generated = new Date(raw.generatedAt || '')
  const fileSetHash = String(raw.fileSetHash || '').toLowerCase()
  if (!SOURCE_COMMIT_RE.test(sourceCommit)) throw new Error('invalid release source commit')
  if (!RELEASE_ID_RE.test(releaseId)) throw new Error('invalid release id')
  if (!/^v\d+\.\d+\.\d+$/.test(version)) throw new Error('invalid release version')
  if (Number.isNaN(generated.getTime())) throw new Error('invalid release generated time')
  if (!SHA256_RE.test(fileSetHash)) throw new Error('invalid release file set hash')
  if (!Array.isArray(raw.files)) throw new Error('release provenance files are required')

  const files = canonicalFiles(raw.files)
  if (calculateRuntimeFileSetHash(files) !== fileSetHash) throw new Error('release provenance manifest hash mismatch')
  return {
    schemaVersion: RUNTIME_RELEASE_PROVENANCE_SCHEMA_VERSION,
    sourceCommit,
    releaseId,
    version,
    generatedAt: generated.toISOString(),
    fileSetHash,
    files,
  }
}

async function hashRuntimeFile(appRoot, relative) {
  const file = path.resolve(appRoot, relative)
  const rootPrefix = `${path.resolve(appRoot)}${path.sep}`
  if (!file.startsWith(rootPrefix)) throw new Error('runtime file escaped app root')
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('runtime file is not a regular file')
  return sha256(await fs.readFile(file))
}

export async function buildRuntimeReleaseProvenanceManifest({
  appRoot,
  files,
  sourceCommit,
  releaseId,
  version,
  generatedAt = new Date(),
} = {}) {
  if (!appRoot) throw new Error('app root is required')
  const root = path.resolve(String(appRoot))
  const commit = String(sourceCommit || '').toLowerCase()
  const release = String(releaseId || '')
  const releaseVersion = String(version || '')
  const generated = generatedAt instanceof Date ? generatedAt : new Date(generatedAt)
  if (!SOURCE_COMMIT_RE.test(commit)) throw new Error('invalid release source commit')
  if (!RELEASE_ID_RE.test(release)) throw new Error('invalid release id')
  if (!/^v\d+\.\d+\.\d+$/.test(releaseVersion)) throw new Error('invalid release version')
  if (Number.isNaN(generated.getTime())) throw new Error('invalid release generated time')
  if (!Array.isArray(files)) throw new Error('release provenance files are required')

  const entries = []
  for (const value of files) {
    const relative = relativeFilePath(value)
    entries.push({ path: relative, sha256: await hashRuntimeFile(root, relative) })
  }
  const canonical = canonicalFiles(entries)
  return {
    schemaVersion: RUNTIME_RELEASE_PROVENANCE_SCHEMA_VERSION,
    sourceCommit: commit,
    releaseId: release,
    version: releaseVersion,
    generatedAt: generated.toISOString(),
    fileSetHash: calculateRuntimeFileSetHash(canonical),
    files: canonical,
  }
}

function unverifiedSummary(now) {
  return {
    sourceCommit: null,
    releaseId: null,
    fileSetHash: null,
    state: 'unverified',
    trackedFiles: 0,
    mismatchCount: 0,
    checkedAt: checkedAt(now),
  }
}

export async function inspectRuntimeReleaseProvenance({
  appRoot,
  manifestPath = path.join(appRoot, RUNTIME_RELEASE_PROVENANCE_FILE),
  now = () => new Date(),
} = {}) {
  let manifest
  try {
    const raw = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
    manifest = validateManifest(raw)
  } catch {
    return unverifiedSummary(now)
  }

  let mismatchCount = 0
  for (const entry of manifest.files) {
    try {
      if (await hashRuntimeFile(appRoot, entry.path) !== entry.sha256) mismatchCount += 1
    } catch {
      mismatchCount += 1
    }
  }

  return {
    sourceCommit: manifest.sourceCommit,
    releaseId: manifest.releaseId,
    fileSetHash: manifest.fileSetHash,
    state: mismatchCount === 0 ? 'in_sync' : 'drifted',
    trackedFiles: manifest.files.length,
    mismatchCount,
    checkedAt: checkedAt(now),
  }
}

export function createRuntimeReleaseProvenanceInspector({
  appRoot,
  manifestPath = path.join(appRoot, RUNTIME_RELEASE_PROVENANCE_FILE),
  cacheTtlMs = 10_000,
  now = () => new Date(),
} = {}) {
  let cached = null
  let cachedAt = 0
  let inFlight = null

  return {
    async inspect({ force = false } = {}) {
      const current = now()
      const currentMs = current instanceof Date ? current.getTime() : new Date(current).getTime()
      if (!force && cached && Number.isFinite(currentMs) && currentMs - cachedAt < cacheTtlMs) return cached
      if (inFlight) return inFlight
      inFlight = inspectRuntimeReleaseProvenance({ appRoot, manifestPath, now: () => current })
        .then((summary) => {
          cached = Object.freeze({ ...summary })
          cachedAt = Number.isFinite(currentMs) ? currentMs : Date.now()
          return cached
        })
        .finally(() => { inFlight = null })
      return inFlight
    },
  }
}
