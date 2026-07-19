/**
 * Feishu interactive card helpers (markdown normalize + status cards).
 */

export function splitText(text, limit = 3000) {
  const chunks = []
  let rest = String(text || '')
  while (rest.length > limit) {
    const slice = rest.slice(0, limit)
    const breakAt = Math.max(
      slice.lastIndexOf('\n\n'),
      slice.lastIndexOf('\n'),
      slice.lastIndexOf(' '),
    )
    const cut = breakAt > 800 ? breakAt : limit
    chunks.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) chunks.push(rest)
  return chunks.length ? chunks : ['(空回复)']
}

function looksLikeTableRow(line) {
  const t = String(line || '').trim()
  if (!t.includes('|')) return false
  const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|')
  return cells.length >= 2
}

function looksLikeTableSep(line) {
  const t = String(line || '').trim()
  if (!t.includes('|') || !t.includes('-')) return false
  return /^[\s|:\-]+$/.test(t)
}

export function convertMarkdownTables(text) {
  const lines = String(text || '').split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    const row = lines[i]
    const next = lines[i + 1]
    if (looksLikeTableRow(row) && looksLikeTableSep(next)) {
      const table = []
      while (i < lines.length && looksLikeTableRow(lines[i])) {
        table.push(lines[i])
        i += 1
      }
      const pretty = table
        .filter((l) => !looksLikeTableSep(l))
        .map((l) =>
          l
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((c) => c.trim())
            .join('  ·  '),
        )
      out.push('```')
      out.push(...pretty)
      out.push('```')
      continue
    }
    out.push(row)
    i += 1
  }
  return out.join('\n')
}

export function normalizeForFeishuCard(text) {
  let s = String(text || '')
  if (s.includes('\\n') && !s.includes('\n')) {
    s = s.replace(/\\n/g, '\n')
  }
  s = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  s = s.replace(/^#{1,3}\s+(.+)$/gm, (_, title) => `**${title.trim()}**`)
  s = s.replace(/^<!--[\s\S]*?-->$/gm, '')
  s = s.replace(/^\s*display\s+render_inline_citation[\s\S]*$/gim, '')
  s = convertMarkdownTables(s)
  s = s.replace(/\n{3,}/g, '\n\n').trim()
  return s || '(空回复)'
}

export function preferCard(text) {
  const s = String(text || '')
  if (s.length < 80 && !/[`|*#\n]/.test(s)) return false
  return (
    s.length >= 60 ||
    /\n/.test(s) ||
    /```|^\s*#{1,6}\s|\*\*|^\s*[-*]\s|^\s*\d+\.\s/m.test(s)
  )
}

export function buildStatusCard({ title, body, template = 'blue' }) {
  const content = normalizeForFeishuCard(body)
  return {
    config: {
      wide_screen_mode: true,
      enable_forward: true,
    },
    header: {
      template,
      title: {
        tag: 'plain_text',
        content: String(title || 'Grok').slice(0, 50),
      },
    },
    elements: [
      {
        tag: 'markdown',
        content: content.slice(0, 10000),
      },
    ],
  }
}
