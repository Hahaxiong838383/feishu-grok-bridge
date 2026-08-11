/**
 * h-control · 权限导入助手暂存（2026-08-11）。
 *
 * 执行面算出的权限缺口导入 JSON 暂存在这里，换一个不可猜的 id；用户从引导卡
 * 按钮打开 /import-helper/<id>，网页里一键复制。为什么必须网页承载：JSON 走
 * 飞书消息受尽形态之苦——sendText 3500 切块、卡片 9000 切块、文件腿又依赖
 * im 权限（恰恰是最缺权限的用户最可能发不出）。浏览器 clipboard 是唯一
 * 复制可靠性 100% 的通道。
 *
 * 内容边界：只有 scope 名清单 + appId + 摘要，**无 token / open_id / 对话内容**。
 * id 是 128-bit 随机 hex（不可猜 = capability），页面免登录——能拿到卡片的人
 * 本来就是这个缺口的当事人。
 *
 * 一 id 一文件（同 digest-store 模式，600 权限、原子写）；TTL 内可重复打开
 * （卡片会在聊天里躺几天），过期即拒并删文件；写入时顺带清理过期同类。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 天：拖延到下周还能用，再久该重新生成了
const MAX_SCOPES = 2000 // 全量基线也就几百项，超出这个数的请求不是正常缺口

/** 校验并规整导入 JSON；不合形状返回 null（宁可拒收，不存垃圾）。 */
export function sanitizeImportJson(input) {
  const tenant = input?.scopes?.tenant
  const user = input?.scopes?.user
  if (!Array.isArray(tenant) || !Array.isArray(user)) return null
  const clean = (arr) =>
    [...new Set(arr.map((s) => String(s ?? '').trim()).filter((s) => /^[a-z0-9_.:]{1,120}$/i.test(s)))].sort()
  const t = clean(tenant)
  const u = clean(user)
  if (!t.length && !u.length) return null
  if (t.length + u.length > MAX_SCOPES) return null
  return { scopes: { tenant: t, user: u } }
}

export function createScopeImportStore(dir, { log = () => {}, ttlMs = DEFAULT_TTL_MS } = {}) {
  function fileFor(id) {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('bad id')
    return path.join(dir, `${id}.json`)
  }

  /** 惰性清理：写入时顺带扫一遍过期文件。量级几十个，不值得独立定时器。 */
  async function sweep() {
    let names = []
    try {
      names = await fs.readdir(dir)
    } catch {
      return
    }
    const now = Date.now()
    for (const name of names) {
      if (!/^[a-f0-9]{32}\.json$/.test(name)) continue
      try {
        const entry = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'))
        if (!entry?.expiresAt || entry.expiresAt < now) await fs.unlink(path.join(dir, name))
      } catch {
        await fs.unlink(path.join(dir, name)).catch(() => {})
      }
    }
  }

  async function put({ uid = '', appId = '', importJson, consoleUrl = '', summary = '', missingCount = 0 } = {}) {
    const json = sanitizeImportJson(importJson)
    if (!json) return { ok: false, error: '导入 JSON 形状不合法' }
    const id = randomBytes(16).toString('hex')
    const entry = {
      id,
      uid: String(uid).slice(0, 64),
      appId: /^cli_[A-Za-z0-9]+$/.test(String(appId)) ? String(appId) : '',
      importJson: json,
      // 只收飞书官方后台链接，别的一律不进按钮/页面
      consoleUrl: /^https:\/\/open\.feishu\.cn\//.test(String(consoleUrl)) ? String(consoleUrl) : '',
      summary: String(summary).slice(0, 200),
      missingCount: Number(missingCount) || 0,
      createdAt: Date.now(),
      expiresAt: Date.now() + ttlMs,
    }
    await fs.mkdir(dir, { recursive: true })
    const file = fileFor(id)
    const tmp = `${file}.tmp.${process.pid}`
    await fs.writeFile(tmp, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
    await fs.rename(tmp, file)
    void sweep().catch(() => {})
    log('scope import stored', `uid=${entry.uid}`, `app=${entry.appId}`, `scopes=${json.scopes.tenant.length + json.scopes.user.length}`)
    return { ok: true, id }
  }

  async function get(id) {
    let file
    try {
      file = fileFor(String(id || ''))
    } catch {
      return null
    }
    try {
      const entry = JSON.parse(await fs.readFile(file, 'utf8'))
      if (!entry?.expiresAt || entry.expiresAt < Date.now()) {
        await fs.unlink(file).catch(() => {})
        return null
      }
      return entry
    } catch {
      return null
    }
  }

  return { put, get, sweep }
}
