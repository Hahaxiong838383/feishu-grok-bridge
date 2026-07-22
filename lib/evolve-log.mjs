/**
 * Friction / self-evolve event log (Hermes-inspired trace sediment).
 * Append-only JSONL under workspace/evolve/friction.jsonl
 */
import fs from 'node:fs/promises'
import path from 'node:path'

export function evolveRoot(bridgeRoot) {
  return (
    process.env.EVOLVE_ROOT ||
    path.join(bridgeRoot, 'workspace', 'evolve')
  )
}

export function frictionPath(bridgeRoot) {
  return path.join(evolveRoot(bridgeRoot), 'friction.jsonl')
}

/**
 * @param {string} bridgeRoot
 * @param {{
 *   role?: string,
 *   kind: string,
 *   summary?: string,
 *   detail?: string,
 *   sessionKey?: string,
 *   sessionId?: string,
 *   cwd?: string,
 *   ok?: boolean,
 *   sec?: number,
 *   tags?: string[],
 * }} event
 */
export async function appendFriction(bridgeRoot, event) {
  const dir = evolveRoot(bridgeRoot)
  await fs.mkdir(dir, { recursive: true })
  const row = {
    ts: new Date().toISOString(),
    role: event.role || 'leader',
    kind: event.kind || 'note',
    summary: String(event.summary || '').slice(0, 500),
    detail: String(event.detail || '').slice(0, 2000),
    sessionKey: event.sessionKey ? String(event.sessionKey).slice(0, 120) : '',
    sessionId: event.sessionId || '',
    cwd: event.cwd || '',
    ok: event.ok,
    sec: event.sec,
    tags: event.tags || [],
  }
  await fs.appendFile(
    frictionPath(bridgeRoot),
    `${JSON.stringify(row)}\n`,
    'utf8',
  )
  return row
}

/**
 * @param {string} bridgeRoot
 * @param {{ days?: number, role?: string, limit?: number }} [opts]
 */
export async function readFriction(bridgeRoot, opts = {}) {
  const days = Number(opts.days ?? 14)
  const limit = Number(opts.limit ?? 500)
  const role = opts.role
  const since = Date.now() - days * 86400_000
  let text = ''
  try {
    text = await fs.readFile(frictionPath(bridgeRoot), 'utf8')
  } catch {
    return []
  }
  const rows = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const o = JSON.parse(line)
      const t = Date.parse(o.ts || 0)
      if (t && t < since) continue
      if (role && role !== 'all' && o.role !== role) continue
      rows.push(o)
    } catch {
      /* skip */
    }
  }
  return rows.slice(-limit)
}

/**
 * Resolve role prompt file paths (first hit wins for load).
 * @param {{ role: string, cwd: string, bridgeRoot: string }} p
 */
export function promptCandidates(p) {
  const { role, cwd, bridgeRoot } = p
  // cwd 优先（当前任务工作区），再角色默认种子
  const list = [
    path.join(cwd, 'PROMPT.md'),
    path.join(cwd, 'prompts', 'PROMPT.md'),
  ]
  if (role === 'leader') {
    list.push(path.join(bridgeRoot, 'workspace', 'leader', 'PROMPT.md'))
  }
  if (role === 'pm') {
    list.push(path.join(bridgeRoot, 'workspace', 'PROMPT.md'))
  }
  if (role === 'ai') {
    list.push(path.join(bridgeRoot, 'prompts', 'ai', 'PROMPT.md'))
    list.push(path.join(bridgeRoot, 'PROMPT-ai.md'))
  }
  list.push(path.join(bridgeRoot, 'prompts', role, 'PROMPT.md'))
  // unique preserve order
  const seen = new Set()
  return list.filter((f) => {
    const k = path.resolve(f)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/**
 * Load first existing PROMPT.md for role, capped.
 */
export async function loadRolePrompt({ role, cwd, bridgeRoot, maxChars = 6000 }) {
  for (const f of promptCandidates({ role, cwd, bridgeRoot })) {
    try {
      const t = await fs.readFile(f, 'utf8')
      if (t.trim()) {
        return {
          path: f,
          text: t.trim().slice(0, maxChars),
        }
      }
    } catch {
      /* next */
    }
  }
  return null
}

/**
 * Candidate paths for role BEHAVIORAL_RULES (exported for mtime cache sig).
 */
export function rulesFileCandidates({ role, cwd, bridgeRoot }) {
  const candidates = []
  if (role === 'leader') {
    candidates.push(
      path.join(bridgeRoot, 'workspace', 'leader', 'BEHAVIORAL_RULES.md'),
    )
  }
  candidates.push(path.join(cwd, 'BEHAVIORAL_RULES.md'))
  if (role === 'pm') {
    candidates.push(path.join(bridgeRoot, 'workspace', 'BEHAVIORAL_RULES.md'))
  }
  const seen = new Set()
  return candidates.filter((f) => {
    const k = path.resolve(f)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/**
 * Load role behavioral rules if present (capped).
 */
export async function loadRoleRulesFile({ role, cwd, bridgeRoot, maxChars = 4000 }) {
  for (const f of rulesFileCandidates({ role, cwd, bridgeRoot })) {
    try {
      const t = await fs.readFile(f, 'utf8')
      if (t.trim()) return { path: f, text: t.trim().slice(0, maxChars) }
    } catch {
      /* next */
    }
  }
  return null
}
