/**
 * Download Feishu inbound image/file resources into workspace.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { randomUUID } from 'node:crypto'

function safeName(name) {
  const cleaned = String(name || 'file').replace(/[^\w.\-\u4e00-\u9fff]+/g, '_')
  const suffix = path.extname(cleaned).slice(0, 20)
  let stem = suffix ? cleaned.slice(0, -path.extname(cleaned).length) : cleaned
  stem = stem.slice(0, 120 - suffix.length)
  while (Buffer.byteLength(stem + suffix) > 235) stem = stem.slice(0, -1)
  return stem + suffix
}

function dayStamp(d = new Date()) {
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}${m}${day}`
}

/**
 * Try multiple SDK / raw shapes to get a readable stream or buffer.
 */
async function fetchResourceBinary(client, { messageId, fileKey, type }) {
  // Preferred: official resource API via SDK if present
  if (client?.im?.messageResource?.get) {
    const res = await client.im.messageResource.get({
      path: { message_id: messageId, file_key: fileKey },
      params: { type },
    })
    if (typeof res?.getReadableStream === 'function') return res.getReadableStream()
    if (res instanceof Uint8Array) return res
    if (res?.data instanceof Uint8Array) return res.data
    if (typeof res?.pipe === 'function') return res
    throw new Error('unexpected resource response')
  }

  // Raw request — Feishu OpenAPI
  const url = `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(fileKey)}?type=${encodeURIComponent(type)}`
  if (typeof client.request === 'function') {
    const res = await client.request({
      method: 'GET',
      url,
      responseType: 'arraybuffer',
      data: {},
    })
    if (res instanceof ArrayBuffer) return Buffer.from(res)
    if (Buffer.isBuffer(res)) return res
    if (res instanceof Uint8Array) return Buffer.from(res)
    if (res?.data != null) {
      if (Buffer.isBuffer(res.data)) return res.data
      if (res.data instanceof ArrayBuffer) return Buffer.from(res.data)
      if (typeof res.data?.pipe === 'function') return res.data
    }
    if (typeof res?.pipe === 'function') return res
  }

  throw new Error('no media download method available on client')
}

async function writeBinary(dest, data, maxBytes) {
  const stream = data instanceof Uint8Array ? Readable.from([data]) : data
  const temp = dest + '.' + randomUUID() + '.part'
  // A size rejection can finish the pipeline before a lazy open creates
  // the file. Acquire the exclusive file before consuming the stream.
  const handle = await fs.open(temp, 'wx', 0o600)
  let bytes = 0
  try {
    await pipeline(stream, async function* (source) {
      for await (const chunk of source) {
        if (!(chunk instanceof Uint8Array)) throw new Error('not binary')
        bytes += chunk.byteLength
        if (bytes > maxBytes) throw new Error('exceeds MEDIA_MAX_BYTES')
        yield chunk
      }
    }, handle.createWriteStream())
    if (!bytes) throw new Error('empty download')
    await fs.rename(temp, dest)
    return bytes
  } finally {
    await handle.close()
    await fs.rm(temp, { force: true })
  }
}

/**
 * @param {object} opts
 * @param {object} opts.client
 * @param {string} opts.messageId
 * @param {Array<{ type: string, fileKey: string, fileName?: string }>} opts.resources
 * @param {string} opts.cwd
 * @param {Function} [opts.log]
 * @param {number} [opts.maxBytes]
 * @returns {Promise<{ files: Array<{ path: string, type: string, fileKey: string, bytes: number }>, errors: string[] }>}
 */
export async function downloadInboundMedia(opts) {
  const {
    client,
    messageId,
    resources,
    cwd,
    pathForRunner = value => value,
    log = () => {},
    maxBytes = Number(process.env.MEDIA_MAX_BYTES || 25 * 1024 * 1024),
  } = opts

  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('invalid MEDIA_MAX_BYTES')
  await fs.mkdir(cwd, { recursive: true, mode: 0o700 })
  let outDir = cwd
  for (const segment of ['.inbound-media', dayStamp(), String(messageId || '').replace(/[^\w-]/g, '').slice(0, 40) || 'msg']) {
    outDir = path.join(outDir, segment)
    try {
      await fs.mkdir(outDir, { mode: 0o700 })
    } catch (error) {
      if (error.code !== 'EEXIST' || !(await fs.lstat(outDir)).isDirectory()) throw error
    }
  }

  const files = []
  const errors = []
  let i = 0
  for (const r of resources || []) {
    i += 1
    const type = r.type === 'image' ? 'image' : 'file'
    const base = safeName(r.fileName || `${type}-${i}`)
    const dest = path.join(outDir, `${String(i).padStart(2, '0')}-${base}`)
    try {
      const bin = await fetchResourceBinary(client, {
        messageId,
        fileKey: r.fileKey,
        type,
      })
      const bytes = await writeBinary(dest, bin, maxBytes)
      files.push({
        path: dest,
        runnerPath: pathForRunner(dest),
        type,
        fileKey: r.fileKey,
        bytes,
      })
      log('media saved', `item=${i}`, `bytes=${bytes}`)
    } catch (err) {
      const msg = ['exceeds MEDIA_MAX_BYTES', 'empty download'].includes(err?.message)
        ? err.message : '资源下载或写入失败'
      errors.push(`${base}: ${msg}`)
      log('media download fail', `item=${i}`, msg)
    }
  }
  return { files, errors, dir: outDir }
}

export async function prepareInboundAttachments(parsed, options) {
  const blocked = reason => ({ files: [], errors: [], blockedReason: reason + ' 本条任务未执行。' })
  if (parsed.issues.length) return blocked(parsed.issues.join(' '))
  if (!parsed.resources.length) return { files: [], errors: [] }
  if (!options.messageId) return blocked('缺少消息标识，无法下载附件。')
  try {
    const result = await downloadInboundMedia({ ...options, resources: parsed.resources })
    if (result.files.length !== parsed.resources.length || result.errors.length) {
      return blocked(`附件未收齐（${result.files.length}/${parsed.resources.length}）：${result.errors.join('；')}`)
    }
    return result
  } catch {
    return blocked('无法准备附件目录或下载配置。')
  }
}

/**
 * Build prompt injection for downloaded media.
 * @param {{ files: Array<{ path: string, type: string, bytes: number }>, errors?: string[] }} result
 * @param {string} [userText]
 */
export function formatMediaPrompt(result, userText = '') {
  const lines = []
  const text = String(userText || '').trim()
  if (text) lines.push(text)

  if (result?.files?.length) {
    lines.push('')
    lines.push('【用户通过飞书发送的附件（已下载到本地，可用 Read/Bash 打开）】')
    for (const f of result.files) {
      const kind = f.type === 'image' ? '图片' : '文件'
      lines.push(
        `- ${kind}: \`${f.runnerPath || f.path}\` (${f.bytes} bytes)`,
      )
    }
    lines.push('请根据附件内容完成用户任务；若用户未写文字，请先描述附件要点再行动。')
  }

  if (result?.errors?.length) {
    lines.push('')
    lines.push('【部分附件下载失败】')
    for (const e of result.errors) lines.push(`- ${e}`)
  }

  return lines.join('\n').trim()
}
