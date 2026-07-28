/**
 * Lightweight per-conversation history window (group/DM recent turns).
 * Stored under workspace/.chat-history/<hash>.jsonl
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { atomicWriteFile, enqueueFileMutation } from './file-mutation-queue.mjs'

export function historyFileFor(root, historyKey) {
  const h = createHash('sha256').update(String(historyKey)).digest('hex').slice(0, 24)
  return path.join(root, `${h}.jsonl`)
}

function parseLines(raw) {
  const entries = []
  for (const line of String(raw || '').split('\n')) {
    if (!line.trim()) continue
    try {
      entries.push(JSON.parse(line))
    } catch {
      // Ignore partial crash tail.
    }
  }
  return entries
}

function checkpointSummary(entries, maxChars = 2200) {
  const lines = []
  for (const entry of entries) {
    const label = entry.role === 'assistant' ? 'assistant' : entry.role === 'system' ? 'system' : 'user'
    const text = String(entry.text || '').replace(/\s+/g, ' ').trim()
    if (text) lines.push(`- ${label}: ${text.slice(0, 220)}`)
  }
  return lines.join('\n').slice(0, maxChars)
}

function compactEntries(entries, limit) {
  if (entries.length <= limit) return { entries, checkpoint: null }
  const keepCount = Math.max(2, limit - 1)
  const dropped = entries.slice(0, -keepCount)
  const kept = entries.slice(-keepCount)
  const checkpoint = {
    role: 'system',
    text: `【历史压缩 checkpoint】\n${checkpointSummary(dropped)}`,
    at: new Date().toISOString(),
    checkpoint: {
      id: createHash('sha256').update(JSON.stringify(dropped)).digest('hex').slice(0, 20),
      sourceCount: dropped.length,
      from: dropped[0]?.at || null,
      to: dropped.at(-1)?.at || null,
    },
  }
  return { entries: [checkpoint, ...kept], checkpoint }
}

/**
 * @param {string} rootDir
 * @param {string} historyKey
 * @param {{ role: string, text: string, at?: string, openId?: string }} entry
 * @param {{ limit?: number }} [opts]
 */
export async function appendHistory(rootDir, historyKey, entry, opts = {}) {
  const limit = Math.max(1, Number(opts.limit || 40))
  const fp = historyFileFor(rootDir, historyKey)
  const line = JSON.stringify({
    role: entry.role || 'user',
    text: String(entry.text || '').slice(0, 4000),
    openId: entry.openId || '',
    at: entry.at || new Date().toISOString(),
  })
  return enqueueFileMutation(fp, async () => {
    await fs.mkdir(rootDir, { recursive: true })
    await fs.appendFile(fp, `${line}\n`, 'utf8')
    try {
      const st = await fs.stat(fp)
      const softBytes = Math.max(limit * 1200, 48_000)
      if (st.size > softBytes) {
        const raw = await fs.readFile(fp, 'utf8')
        const entries = parseLines(raw)
        if (entries.length > limit * 2) {
          const compacted = compactEntries(entries, limit)
          await atomicWriteFile(fp, `${compacted.entries.map((item) => JSON.stringify(item)).join('\n')}\n`, 'utf8')
          return compacted.checkpoint
        }
      }
    } catch {
      /* ignore */
    }
    return null
  })
}

/**
 * @returns {Promise<Array<{role:string,text:string,openId?:string,at?:string}>>}
 */
export async function loadHistory(rootDir, historyKey, limit = 12) {
  const fp = historyFileFor(rootDir, historyKey)
  try {
    const raw = await fs.readFile(fp, 'utf8')
    return parseLines(raw).slice(-Math.max(1, limit))
  } catch {
    return []
  }
}

/**
 * Format history for prompt injection.
 */
export function formatHistoryForPrompt(entries, { maxChars = 3000 } = {}) {
  if (!entries?.length) return ''
  const lines = []
  for (const e of entries) {
    const who = e.role === 'assistant' ? 'assistant' : e.role === 'system' ? 'system' : e.openId ? `user:${e.openId.slice(0, 12)}` : 'user'
    lines.push(`[${who}] ${String(e.text || '').trim()}`)
  }
  let text = lines.join('\n')
  if (text.length > maxChars) text = text.slice(-maxChars)
  return text
}

export async function compactHistory(rootDir, historyKey, { limit = 40 } = {}) {
  const file = historyFileFor(rootDir, historyKey)
  return enqueueFileMutation(file, async () => {
    let raw = ''
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (err) {
      if (err?.code === 'ENOENT') return null
      throw err
    }
    const compacted = compactEntries(parseLines(raw), Math.max(2, Number(limit) || 40))
    if (!compacted.checkpoint) return null
    await atomicWriteFile(file, `${compacted.entries.map((item) => JSON.stringify(item)).join('\n')}\n`, 'utf8')
    return compacted.checkpoint
  })
}

export async function forkHistory(rootDir, sourceKey, forkKey, { label = 'fork' } = {}) {
  const source = historyFileFor(rootDir, sourceKey)
  const target = historyFileFor(rootDir, forkKey)
  return enqueueFileMutation(target, async () => {
    const entries = parseLines(await fs.readFile(source, 'utf8'))
    const marker = {
      role: 'system',
      text: `【会话分叉】${String(label).slice(0, 120)}`,
      at: new Date().toISOString(),
      fork: {
        parent: createHash('sha256').update(String(sourceKey)).digest('hex').slice(0, 20),
        id: createHash('sha256').update(String(forkKey)).digest('hex').slice(0, 20),
      },
    }
    await atomicWriteFile(target, `${[marker, ...entries].map((item) => JSON.stringify(item)).join('\n')}\n`, 'utf8')
    return marker.fork
  })
}

export async function mergeHistoryFork(rootDir, targetKey, forkKey, { maxChars = 2200 } = {}) {
  const forkEntries = await loadHistory(rootDir, forkKey, 80)
  const summary = checkpointSummary(forkEntries, maxChars)
  return appendHistory(rootDir, targetKey, {
    role: 'system',
    text: `【分叉归并】\n${summary}`,
    at: new Date().toISOString(),
  })
}
