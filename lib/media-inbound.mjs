/**
 * Download Feishu inbound image/file resources into workspace.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'

function safeName(name) {
  return String(name || 'file')
    .replace(/[^\w.\-\u4e00-\u9fff]+/g, '_')
    .slice(0, 120)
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
    try {
      const res = await client.im.messageResource.get({
        path: { message_id: messageId, file_key: fileKey },
        params: { type },
        // some SDK versions return binary when responseType set
        data: {},
      })
      if (res && (Buffer.isBuffer(res) || res instanceof Uint8Array)) {
        return Buffer.from(res)
      }
      if (res?.data && (Buffer.isBuffer(res.data) || res.data instanceof Uint8Array)) {
        return Buffer.from(res.data)
      }
      // axios-like stream
      if (res?.write && typeof res.pipe === 'function') return res
      if (typeof res?.pipe === 'function') return res
    } catch {
      /* fall through */
    }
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
    if (Buffer.isBuffer(res)) return res
    if (res instanceof Uint8Array) return Buffer.from(res)
    if (res?.data != null) {
      if (Buffer.isBuffer(res.data)) return res.data
      if (res.data instanceof ArrayBuffer) return Buffer.from(res.data)
      if (typeof res.data === 'string') {
        // sometimes base64 or json error
        try {
          const j = JSON.parse(res.data)
          if (j?.code && j.code !== 0) {
            throw new Error(`resource api ${j.code} ${j.msg || ''}`)
          }
        } catch (e) {
          if (e.message?.startsWith('resource api')) throw e
        }
        return Buffer.from(res.data)
      }
      if (typeof res.data?.pipe === 'function') return res.data
    }
    if (typeof res?.pipe === 'function') return res
  }

  throw new Error('no media download method available on client')
}

async function writeBinary(dest, data) {
  if (Buffer.isBuffer(data) || data instanceof Uint8Array) {
    await fs.writeFile(dest, data)
    return (await fs.stat(dest)).size
  }
  if (typeof data?.pipe === 'function') {
    await pipeline(data, createWriteStream(dest))
    return (await fs.stat(dest)).size
  }
  if (data && typeof data[Symbol.asyncIterator] === 'function') {
    await pipeline(Readable.from(data), createWriteStream(dest))
    return (await fs.stat(dest)).size
  }
  throw new Error('unsupported binary payload')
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
    log = () => {},
    maxBytes = Number(process.env.MEDIA_MAX_BYTES || 25 * 1024 * 1024),
  } = opts

  const outDir = path.join(
    cwd,
    '.inbound-media',
    dayStamp(),
    String(messageId || 'unknown').replace(/[^\w-]/g, '').slice(0, 40) || 'msg',
  )
  await fs.mkdir(outDir, { recursive: true })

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
      const bytes = await writeBinary(dest, bin)
      if (bytes > maxBytes) {
        await fs.unlink(dest).catch(() => {})
        errors.push(`${base}: exceeds MEDIA_MAX_BYTES (${bytes}>${maxBytes})`)
        continue
      }
      if (bytes === 0) {
        await fs.unlink(dest).catch(() => {})
        errors.push(`${base}: empty download`)
        continue
      }
      files.push({
        path: dest,
        type,
        fileKey: r.fileKey,
        bytes,
      })
      log('media saved', dest, `bytes=${bytes}`)
    } catch (err) {
      const msg = String(err?.message || err).slice(0, 160)
      errors.push(`${base}: ${msg}`)
      log('media download fail', r.fileKey?.slice(0, 16), msg)
    }
  }
  return { files, errors, dir: outDir }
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
        `- ${kind}: \`${f.path}\` (${f.bytes} bytes)`,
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
