/**
 * h-control · per-user credential vault (AES-256-GCM, file per uid).
 *
 * File: <dir>/<uid>.json = {"v":1,"iv":b64,"tag":b64,"data":b64}
 * Plaintext shape (provider-native, so the execution plane can write through):
 *   { xai:  { access, refresh, expires_at(ISO), email, user_id, obtained_at } | null,
 *     kimi: { access_token, refresh_token, expires_at(unix sec), expires_in,
 *             device_id, obtained_at } | null }
 *
 * Key: 32-byte hex in VAULT_KEY_FILE (0600). Never logged, never in git.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const ALG = 'aes-256-gcm'

export async function loadVaultKey(keyFile) {
  let hex
  try {
    hex = (await fs.readFile(keyFile, 'utf8')).trim()
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
    hex = crypto.randomBytes(32).toString('hex')
    await fs.mkdir(path.dirname(keyFile), { recursive: true, mode: 0o700 })
    await fs.writeFile(keyFile, `${hex}\n`, { mode: 0o600 })
  }
  const key = Buffer.from(hex, 'hex')
  if (key.length !== 32) throw new Error(`vault key must be 32 bytes hex: ${keyFile}`)
  return key
}

function safeUid(uid) {
  const s = String(uid || '')
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(s) || s.startsWith('.')) {
    throw new Error(`vault: invalid uid "${s}"`)
  }
  return s
}

export function createVault(dir, key) {
  async function ensureDir() {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  }

  function fileFor(uid) {
    return path.join(dir, `${safeUid(uid)}.json`)
  }

  async function read(uid) {
    let raw
    try {
      raw = await fs.readFile(fileFor(uid), 'utf8')
    } catch (err) {
      if (err.code === 'ENOENT') return null
      throw err
    }
    const box = JSON.parse(raw)
    const iv = Buffer.from(box.iv, 'base64')
    const tag = Buffer.from(box.tag, 'base64')
    const data = Buffer.from(box.data, 'base64')
    const decipher = crypto.createDecipheriv(ALG, key, iv)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(data), decipher.final()])
    return JSON.parse(plain.toString('utf8'))
  }

  async function write(uid, obj) {
    await ensureDir()
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv(ALG, key, iv)
    const plain = Buffer.from(JSON.stringify(obj), 'utf8')
    const data = Buffer.concat([cipher.update(plain), cipher.final()])
    const box = {
      v: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    }
    const file = fileFor(uid)
    const tmp = `${file}.tmp.${process.pid}`
    await fs.writeFile(tmp, JSON.stringify(box), { mode: 0o600 })
    await fs.rename(tmp, file)
  }

  /** Merge-update one provider slot; creates the record when absent. */
  async function merge(uid, patch) {
    const cur = (await read(uid)) || { xai: null, kimi: null }
    const next = { ...cur, ...patch }
    await write(uid, next)
    return next
  }

  async function remove(uid) {
    try {
      await fs.unlink(fileFor(uid))
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
  }

  async function list() {
    try {
      const names = await fs.readdir(dir)
      return names
        .filter((n) => n.endsWith('.json') && !n.includes('.tmp.'))
        .map((n) => n.slice(0, -5))
    } catch (err) {
      if (err.code === 'ENOENT') return []
      throw err
    }
  }

  return { read, write, merge, remove, list }
}
