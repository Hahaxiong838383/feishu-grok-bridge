/**
 * Inbound Feishu message parsing (text + media keys).
 */

function postParts(content) {
  return [content, content?.zh_cn, content?.en_us, content?.ja_jp]
    .filter(part => part && typeof part === 'object' && ['content', 'content_v2', 'files'].some(key => Array.isArray(part[key])))
}

export function extractText(message) {
  const msgType = message?.message_type || message?.msg_type
  const raw = message?.content
  if (!raw) return ''
  let content
  try {
    content = typeof raw === 'string' ? JSON.parse(raw) : raw
  } catch {
    return typeof raw === 'string' ? raw : ''
  }
  if (msgType === 'text' || content?.text) return String(content?.text || '').trim()
  if (msgType === 'post' && content) {
    const parts = []
    const walk = (nodes) => {
      if (!Array.isArray(nodes)) return
      for (const row of nodes) {
        if (Array.isArray(row)) walk(row)
        else if (['text', 'a', 'md'].includes(row?.tag) && typeof row.text === 'string') parts.push(row.text)
      }
    }
    for (const part of postParts(content)) {
      for (const rows of [part.content, part.content_v2]) {
        walk(rows)
        const text = parts.join('').trim()
        if (text) return text
        parts.length = 0
      }
    }
    return ''
  }
  // image/file may carry caption in some clients
  if (content?.text) return String(content.text).trim()
  return ''
}

/**
 * @param {object} message
 * @param {string} botOpenId
 */
export function mentionsBot(message, botOpenId) {
  const mentions = message?.mentions
  if (!Array.isArray(mentions) || mentions.length === 0) return false
  const bot = String(botOpenId || '').trim()
  if (!bot) {
    // fallback: any mention (legacy) when bot identity unknown
    return true
  }
  return mentions.some((m) => {
    const oid =
      m?.id?.open_id ||
      m?.id?.user_id ||
      (typeof m?.id === 'string' ? m.id : '') ||
      m?.open_id ||
      ''
    return String(oid).trim() === bot
  })
}

/**
 * Parse media resources from an inbound message.
 * @param {object} message
 * @returns {{ msgType: string, resources: Array<{ type: string, fileKey: string, fileName?: string }>, text: string, issues: string[] }}
 */
export function parseInboundContent(message) {
  const msgType = String(message?.message_type || message?.msg_type || 'text')
  const raw = message?.content
  let content = {}
  if (raw) {
    try {
      content = typeof raw === 'string' ? JSON.parse(raw) : raw
    } catch {
      content = { text: typeof raw === 'string' ? raw : '' }
    }
  }

  const byKey = new Map()
  const issues = new Set()
  function add(item, type) {
    if (item?.is_folder === true) {
      issues.add('文件夹不能作为普通文件下载，请发送其中的文件或压缩包。')
      return
    }
    const key = type === 'image' ? item?.image_key || item?.file_key : item?.file_key
    if (typeof key !== 'string' || !key.trim()) {
      issues.add('有附件缺少资源标识，请重新作为文件发送。')
      return
    }
    if (!byKey.has(key)) byKey.set(key, { type, fileKey: key, fileName: (type === 'image' ? key.slice(0, 12) + '.jpg' : key).slice(0, 180) })
    if (typeof item.file_name === 'string' && item.file_name.trim()) byKey.get(key).fileName = item.file_name.slice(0, 180)
  }
  if (msgType === 'image') {
    add(content, 'image')
  } else if (['file', 'audio', 'media'].includes(msgType)) {
    add(content, 'file')
  } else if (msgType === 'sticker' || msgType === 'merge_forward') {
    issues.add('请直接发送原始图片或文件；不展开表情包或合并转发中的附件。')
  } else if (msgType === 'post' && content) {
    const walk = (nodes) => {
      if (!Array.isArray(nodes)) return
      for (const row of nodes) {
        if (Array.isArray(row)) walk(row)
        else if (row?.tag === 'img') add(row, 'image')
        else if (['file', 'media', 'audio'].includes(row?.tag)) add(row, 'file')
      }
    }
    for (const part of postParts(content)) {
      walk(part.content)
      walk(part.content_v2)
      if (Array.isArray(part.files)) for (const file of part.files) add(file, 'file')
    }
  }

  return {
    msgType,
    resources: [...byKey.values()],
    issues: [...issues],
    text: extractText(message),
  }
}

/**
 * Whether this message can produce a task (text and/or media).
 */
export function hasTaskPayload(message) {
  const { text, resources } = parseInboundContent(message)
  return Boolean(text?.trim()) || resources.length > 0
}
