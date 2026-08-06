import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

function safeKey(key) {
  return crypto.createHash('sha256').update(String(key || ''), 'utf8').digest('hex')
}

async function atomicWrite(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp.${process.pid}`
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  await fs.rename(tmp, file)
}

export function createSkillRevisionsStore({ rootDir, maxPerSkill = 10, log = () => {} } = {}) {
  const root = String(rootDir || '')

  function dirOf(key) {
    return path.join(root, safeKey(key))
  }

  async function capture(key, skill, meta = {}) {
    if (!root || !skill?.sha256 || !skill?.content) return null
    const revision = {
      version: 1,
      id: `${Date.now()}-${String(skill.sha256).slice(0, 12)}`,
      key: String(key),
      name: String(skill.name || ''),
      layer: String(skill.layer || ''),
      sha256: String(skill.sha256),
      content: String(skill.content),
      summaryZh: String(skill.summaryZh || ''),
      capturedAt: new Date().toISOString(),
      reason: String(meta.reason || 'replace').slice(0, 80),
      proposalId: String(meta.proposalId || '').slice(0, 80),
    }
    const dir = dirOf(key)
    const file = path.join(dir, `${revision.id}.json`)
    await atomicWrite(file, revision)
    const names = (await fs.readdir(dir).catch(() => []))
      .filter((name) => name.endsWith('.json'))
      .sort()
      .reverse()
    for (const stale of names.slice(maxPerSkill)) {
      await fs.rm(path.join(dir, stale), { force: true }).catch(() => {})
    }
    log('skill revision captured', key, revision.sha256.slice(0, 8))
    return revision
  }

  async function list(key) {
    if (!root) return []
    const dir = dirOf(key)
    const names = (await fs.readdir(dir).catch(() => []))
      .filter((name) => name.endsWith('.json'))
      .sort()
      .reverse()
    const out = []
    for (const name of names.slice(0, maxPerSkill)) {
      try {
        const item = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'))
        out.push({
          id: item.id,
          sha256: item.sha256,
          capturedAt: item.capturedAt,
          reason: item.reason,
          proposalId: item.proposalId || '',
        })
      } catch {
        // 单个坏版本不影响其余历史。
      }
    }
    return out
  }

  async function get(key, revisionId) {
    if (!root || !/^\d{10,}-[a-f0-9]{12}$/.test(String(revisionId || ''))) return null
    try {
      return JSON.parse(await fs.readFile(path.join(dirOf(key), `${revisionId}.json`), 'utf8'))
    } catch {
      return null
    }
  }

  return { capture, list, get }
}
