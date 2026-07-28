/**
 * Per-key inbound debounce: merge rapid-fire texts into one flush.
 */
export function createInboundDebounce(opts = {}) {
  const delayMs = Math.max(0, Number(opts.delayMs ?? 600))
  const maxBatch = Math.max(1, Number(opts.maxBatch || 8))
  const maxChars = Math.max(500, Number(opts.maxChars || 12000))
  const log = opts.log || (() => {})

  /** @type {Map<string, {
   *   texts: string[],
   *   messageIds: string[],
   *   meta: any,
   *   onFlush: Function|null,
   *   timer: ReturnType<typeof setTimeout>|null,
   *   resolvers: Array<(v:any)=>void>,
   *   rejecters: Array<(e:any)=>void>,
   * }>} */
  const buffers = new Map()

  function clearTimer(buf) {
    if (buf.timer) {
      clearTimeout(buf.timer)
      buf.timer = null
    }
  }

  /**
   * @param {string} key
   * @param {{ text: string, messageId?: string, meta?: any }} item
   * @param {(batch: { texts: string[], messageIds: string[], meta: any, key: string }) => Promise<any>} onFlush
   */
  function push(key, item, onFlush) {
    const k = String(key || 'default')
    let buf = buffers.get(k)
    if (!buf) {
      buf = {
        texts: [],
        messageIds: [],
        meta: item.meta || {},
        onFlush: null,
        timer: null,
        resolvers: [],
        rejecters: [],
      }
      buffers.set(k, buf)
    }
    if (item.text) buf.texts.push(String(item.text))
    if (item.messageId) buf.messageIds.push(String(item.messageId))
    if (item.meta) {
      const previousMeta = buf.meta || {}
      const previousMedia = Array.isArray(previousMeta.mediaFiles)
        ? previousMeta.mediaFiles
        : []
      const incomingMedia = Array.isArray(item.meta.mediaFiles)
        ? item.meta.mediaFiles
        : []
      buf.meta = { ...previousMeta, ...item.meta }
      if (previousMeta.hasMedia || item.meta.hasMedia) buf.meta.hasMedia = true
      if (previousMedia.length || incomingMedia.length) {
        buf.meta.mediaFiles = [...new Set([...previousMedia, ...incomingMedia])]
      }
    }
    buf.onFlush = onFlush

    const chars = buf.texts.join('\n').length
    if (delayMs <= 0 || buf.texts.length >= maxBatch || chars >= maxChars) {
      clearTimer(buf)
      return flushNow(k)
    }

    clearTimer(buf)
    return new Promise((resolve, reject) => {
      buf.resolvers.push(resolve)
      buf.rejecters.push(reject)
      buf.timer = setTimeout(() => {
        flushNow(k).catch((err) => {
          log('debounce flush err', String(err?.message || err).slice(0, 120))
        })
      }, delayMs)
    })
  }

  async function flushNow(key) {
    const buf = buffers.get(key)
    if (!buf) return null
    clearTimer(buf)
    buffers.delete(key)
    const batch = {
      key,
      texts: buf.texts.slice(),
      messageIds: buf.messageIds.slice(),
      meta: buf.meta,
    }
    const onFlush = buf.onFlush
    try {
      const result = onFlush ? await onFlush(batch) : null
      for (const r of buf.resolvers) {
        try {
          r(result)
        } catch {
          /* ignore */
        }
      }
      return result
    } catch (err) {
      for (const rj of buf.rejecters) {
        try {
          rj(err)
        } catch {
          /* ignore */
        }
      }
      throw err
    }
  }

  function pending(key) {
    const buf = buffers.get(String(key || 'default'))
    return buf ? buf.texts.length : 0
  }

  function stats() {
    return { keys: buffers.size }
  }

  return { push, flushNow, pending, stats, delayMs }
}

/**
 * Merge batch texts into one agent prompt body.
 */
export function mergeDebouncedTexts(texts) {
  const list = (texts || []).map((t) => String(t || '').trim()).filter(Boolean)
  if (list.length === 0) return ''
  if (list.length === 1) return list[0]
  return list.map((t, i) => `[消息 ${i + 1}/${list.length}]\n${t}`).join('\n\n')
}
