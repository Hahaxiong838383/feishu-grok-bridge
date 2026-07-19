/**
 * Inbound Feishu message parsing (text + media keys).
 */

/**
 * @param {object} message
 * @returns {string}
 */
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
  if (msgType === 'text' || content.text) return String(content.text || '').trim()
  if (msgType === 'post' && content) {
    const parts = []
    const walk = (nodes) => {
      if (!Array.isArray(nodes)) return
      for (const row of nodes) {
        if (Array.isArray(row)) walk(row)
        else if (row?.tag === 'text' && row.text) parts.push(row.text)
        else if (row?.tag === 'a' && row.text) parts.push(row.text)
      }
    }
    if (content.content) walk(content.content)
    else if (content.zh_cn?.content) walk(content.zh_cn.content)
    return parts.join('').trim()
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
 * @returns {{ msgType: string, resources: Array<{ type: string, fileKey: string, fileName?: string }>, text: string }}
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

  /** @type {Array<{ type: string, fileKey: string, fileName?: string }>} */
  const resources = []

  if (msgType === 'image' && content?.image_key) {
    resources.push({
      type: 'image',
      fileKey: String(content.image_key),
      fileName: `${String(content.image_key).slice(0, 12)}.jpg`,
    })
  } else if ((msgType === 'file' || msgType === 'audio' || msgType === 'media') && content?.file_key) {
    const t =
      msgType === 'audio' ? 'file' : msgType === 'media' ? 'file' : 'file'
    resources.push({
      type: t,
      fileKey: String(content.file_key),
      fileName: String(content.file_name || content.file_key).slice(0, 180),
    })
  } else if (msgType === 'sticker' && content?.file_key) {
    resources.push({
      type: 'image',
      fileKey: String(content.file_key),
      fileName: `sticker-${String(content.file_key).slice(0, 12)}.png`,
    })
  } else if (msgType === 'post' && content) {
    const walk = (nodes) => {
      if (!Array.isArray(nodes)) return
      for (const row of nodes) {
        if (Array.isArray(row)) walk(row)
        else if (row?.tag === 'img' && (row.image_key || row.file_key)) {
          resources.push({
            type: 'image',
            fileKey: String(row.image_key || row.file_key),
            fileName: `${String(row.image_key || row.file_key).slice(0, 12)}.jpg`,
          })
        } else if (row?.tag === 'media' && row.file_key) {
          resources.push({
            type: 'file',
            fileKey: String(row.file_key),
            fileName: String(row.file_name || row.file_key).slice(0, 180),
          })
        }
      }
    }
    if (content.content) walk(content.content)
    else if (content.zh_cn?.content) walk(content.zh_cn.content)
  }

  return {
    msgType,
    resources,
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
