import fs from 'node:fs/promises'
import path from 'node:path'
import { atomicWriteFile, enqueueFileMutation } from './file-mutation-queue.mjs'

export const MEMORY_LIFECYCLES = new Set(['short', 'mid', 'long'])
export const MEMORY_COGNITIVE_TYPES = new Set(['episodic', 'semantic'])
export const MEMORY_KINDS = new Set(['fact', 'rule', 'decision', 'gotcha'])

const TIER_BY_LIFECYCLE = Object.freeze({
  short: 'working',
  mid: 'episodic',
  long: 'semantic',
})

const LIFECYCLE_BY_TIER = Object.freeze({
  working: 'short',
  episodic: 'mid',
  semantic: 'long',
  procedural: 'long',
})

function safeUid(uid) {
  const value = String(uid || '').trim()
  return /^[A-Za-z0-9_.-]{1,64}$/.test(value) ? value : ''
}

function safePart(value, max = 200) {
  return String(value || '').trim().replaceAll('\\', '/').slice(0, max)
}

export function memoryPageKey({ workspace = 'default', project = 'main', path: pagePath = '' } = {}) {
  return `${safePart(workspace, 64)}\u0000${safePart(project, 64)}\u0000${safePart(pagePath, 200)}`
}

export function lifecycleToTier(value) {
  return TIER_BY_LIFECYCLE[String(value || '').trim()] || null
}

export function tierToLifecycle(value) {
  return LIFECYCLE_BY_TIER[String(value || '').trim()] || 'long'
}

function normalizeExpiry(value) {
  if (value == null || value === '') return null
  const timestamp = Date.parse(String(value))
  if (!Number.isFinite(timestamp)) throw new Error('invalid memory expiry')
  return new Date(timestamp).toISOString()
}

export function normalizeMemoryLifecycle(input = {}, nativeTier = '') {
  const lifecycle = MEMORY_LIFECYCLES.has(input.lifecycle)
    ? input.lifecycle
    : tierToLifecycle(nativeTier)
  const cognitiveType = MEMORY_COGNITIVE_TYPES.has(input.cognitiveType)
    ? input.cognitiveType
    : lifecycle === 'mid' ? 'episodic' : 'semantic'
  const requestedKind = input.memoryKind || input.kind
  const kind = MEMORY_KINDS.has(requestedKind) ? requestedKind : 'fact'
  const expiresAt = normalizeExpiry(input.expiresAt)
  return {
    lifecycle,
    cognitiveType,
    kind,
    expiresAt,
    autoExpire: Boolean(input.autoExpire && expiresAt),
  }
}

export function createMemoryLifecycleStore({ root = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory', now = () => Date.now() } = {}) {
  function fileOf(uid) {
    const safe = safeUid(uid)
    return safe ? path.join(root, safe, 'lifecycle.v1.json') : null
  }

  async function read(uid) {
    const file = fileOf(uid)
    if (!file) return { version: 1, entries: {} }
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
      if (parsed?.version === 1 && parsed.entries && typeof parsed.entries === 'object') return parsed
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    return { version: 1, entries: {} }
  }

  async function mutate(uid, change) {
    const file = fileOf(uid)
    if (!file) throw new Error('invalid memory uid')
    return enqueueFileMutation(file, async () => {
      const state = await read(uid)
      const result = await change(state)
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      await atomicWriteFile(file, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      await fs.chmod(file, 0o600)
      return result
    })
  }

  async function list(uid) {
    return (await read(uid)).entries
  }

  async function get(uid, page) {
    const entries = await list(uid)
    return entries[memoryPageKey(page)] || null
  }

  async function set(uid, page, metadata, nativeTier = '') {
    const key = memoryPageKey(page)
    if (!safePart(page?.path)) throw new Error('memory lifecycle requires path')
    const normalized = normalizeMemoryLifecycle(metadata, nativeTier)
    return mutate(uid, async (state) => {
      state.entries[key] = {
        workspace: safePart(page.workspace || 'default', 64),
        project: safePart(page.project || 'main', 64),
        path: safePart(page.path, 200),
        ...normalized,
        updatedAt: new Date(now()).toISOString(),
      }
      return state.entries[key]
    })
  }

  async function remove(uid, page) {
    const key = memoryPageKey(page)
    return mutate(uid, async (state) => delete state.entries[key])
  }

  async function expired(uid, nativeByKey = new Map()) {
    const entries = await list(uid)
    const current = now()
    const due = []
    for (const [key, entry] of Object.entries(entries)) {
      if (!entry?.autoExpire || !entry.expiresAt) continue
      const expiresAt = Date.parse(entry.expiresAt)
      if (!Number.isFinite(expiresAt) || expiresAt > current) continue
      if (nativeByKey.get(key)?.pinned) continue
      due.push(entry)
    }
    return due
  }

  return { fileOf, read, list, get, set, remove, expired }
}
