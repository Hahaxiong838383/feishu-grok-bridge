/**
 * H 平台 · 注册成功的飞书 Bot 凭据存储（控制面）。
 *
 * 格式 = dev198 accounts 完全一致（`{accounts:{<appId>:{appId,appSecret:{iv,tag,
 * ciphertext},brand,openId,savedAt}}}`），加密用同一 FEISHU_CREDENTIAL_SECRET +
 * sha256 key + AES-256-GCM → dev198 用现有 app-registry.decryptSecret 直接解，
 * 无需二次转换。执行面激活时经 /internal/bot-cred 拉取。
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

/** 与 dev198 app-registry.decryptSecret 配对的加密。 */
export function encryptSecret(secretKey, plaintext) {
  const key = crypto.createHash('sha256').update(secretKey, 'utf8').digest()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()])
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ct.toString('base64'),
  }
}

export function createBotStore(file, secretKey, { log = () => {} } = {}) {
  if (!secretKey || secretKey.length < 32) {
    throw new Error('FEISHU_CREDENTIAL_SECRET missing/short for bot-store')
  }
  let saving = Promise.resolve()

  async function readAll() {
    try {
      const d = JSON.parse(await fs.readFile(file, 'utf8'))
      return d.accounts && typeof d.accounts === 'object' ? d : { accounts: {} }
    } catch (err) {
      if (err.code === 'ENOENT') return { accounts: {} }
      throw err
    }
  }

  function persist(d) {
    saving = saving.then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true })
      const tmp = `${file}.tmp.${process.pid}`
      await fs.writeFile(tmp, `${JSON.stringify(d, null, 2)}\n`, { mode: 0o600 })
      await fs.rename(tmp, file)
    })
    saving.catch((e) => log('bot-store save error', String(e.message || e)))
    return saving
  }

  /** cred = {appId, appSecret(明文), brand, openId} → 加密落盘。 */
  async function save(cred) {
    const d = await readAll()
    d.accounts[cred.appId] = {
      appId: cred.appId,
      appSecret: encryptSecret(secretKey, cred.appSecret),
      brand: cred.brand || 'feishu',
      openId: cred.openId || '',
      savedAt: new Date().toISOString(),
    }
    await persist(d)
    log('bot-store saved', cred.appId)
  }

  /** 返回 dev198 可直接合并的加密条目（appSecret 仍是 {iv,tag,ciphertext}）。 */
  async function getEncrypted(appId) {
    const d = await readAll()
    return d.accounts[appId] || null
  }

  async function list() {
    const d = await readAll()
    return Object.values(d.accounts).map((a) => ({
      appId: a.appId,
      brand: a.brand,
      openId: a.openId,
      savedAt: a.savedAt,
    }))
  }

  return { save, getEncrypted, list }
}
