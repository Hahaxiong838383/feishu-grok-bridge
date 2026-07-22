/**
 * Lightweight per-conversation history window (group/DM recent turns).
 * Stored under workspace/.chat-history/<hash>.jsonl
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'

function fileFor(root, historyKey) {
  const h = createHash('sha256').update(String(historyKey)).digest('hex').slice(0, 24)
  return path.join(root, `${h}.jsonl`)
}

/**
 * @param {string} rootDir
 * @param {string} historyKey
 * @param {{ role: string, text: string, at?: string, openId?: string }} entry
 * @param {{ limit?: number }} [opts]
 */
export async function appendHistory(rootDir, historyKey, entry, opts = {}) {
  const limit = Math.max(1, Number(opts.limit || 40))
  await fs.mkdir(rootDir, { recursive: true })
  const fp = fileFor(rootDir, historyKey)
  const line = JSON.stringify({
    role: entry.role || 'user',
    text: String(entry.text || '').slice(0, 4000),
    openId: entry.openId || '',
    at: entry.at || new Date().toISOString(),
  })
  await fs.appendFile(fp, `${line}\n`, 'utf8')

  // Quicksilver: 仅当文件偏大时再全量读裁剪，避免每条消息读整文件
  try {
    const st = await fs.stat(fp)
    const softBytes = Math.max(limit * 1200, 48_000)
    if (st.size > softBytes) {
      const raw = await fs.readFile(fp, 'utf8')
      const lines = raw.split('\n').filter(Boolean)
      if (lines.length > limit * 2) {
        const keep = lines.slice(-limit)
        await fs.writeFile(fp, `${keep.join('\n')}\n`, 'utf8')
      }
    }
  } catch {
    /* ignore */
  }
}

/**
 * @returns {Promise<Array<{role:string,text:string,openId?:string,at?:string}>>}
 */
export async function loadHistory(rootDir, historyKey, limit = 12) {
  const fp = fileFor(rootDir, historyKey)
  try {
    const raw = await fs.readFile(fp, 'utf8')
    const lines = raw.split('\n').filter(Boolean)
    const slice = lines.slice(-Math.max(1, limit))
    const out = []
    for (const line of slice) {
      try {
        out.push(JSON.parse(line))
      } catch {
        /* skip */
      }
    }
    return out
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
    const who = e.role === 'assistant' ? 'assistant' : e.openId ? `user:${e.openId.slice(0, 12)}` : 'user'
    lines.push(`[${who}] ${String(e.text || '').trim()}`)
  }
  let text = lines.join('\n')
  if (text.length > maxChars) text = text.slice(-maxChars)
  return text
}
