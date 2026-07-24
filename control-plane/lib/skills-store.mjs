/**
 * D2 skills 市场 · 控制面清单库（skills.json）。
 *
 * 架构：**控制面下载 + 扫描 + 存内容，执行面只从控制面拉已审内容**——
 * dev198 出网不确定（走代理环境），且安全门统一在一处最不易漏。
 * skill ≤100KB，content 直接进 JSON 无压力。
 */
import fs from 'node:fs/promises'
import crypto from 'node:crypto'

import {
  MAX_SKILL_BYTES,
  parseLayer,
  scanSkillContent,
  validateSkillName,
  validateSkillUrl,
} from './skills-scan.mjs'

export function createSkillsStore(file, { log = () => {} } = {}) {
  let data = { skills: {} }

  async function load() {
    try {
      data = JSON.parse(await fs.readFile(file, 'utf8'))
      if (!data.skills || typeof data.skills !== 'object') data = { skills: {} }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
      data = { skills: {} }
    }
  }

  async function save() {
    const tmp = `${file}.tmp.${process.pid}`
    await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
    await fs.rename(tmp, file)
  }

  /** 管理台列表（含 content 长度不含正文）。 */
  function list() {
    return Object.values(data.skills).map((s) => ({
      name: s.name,
      url: s.url,
      layer: s.layer,
      sha256: s.sha256,
      size: s.size,
      addedAt: s.addedAt,
      installedAt: s.installedAt || null,
      installedSha: s.installedSha || null,
    }))
  }

  function get(name) {
    return data.skills[name] || null
  }

  /**
   * 安装入库：白名单校验 → 下载（禁重定向，15s 超时）→ 大小门 → 危险扫描 → 存。
   * @returns {{ ok: true, skill }} 或 {{ ok: false, error }}
   */
  async function add({ name, url, layer }) {
    if (!validateSkillName(name)) {
      return { ok: false, error: 'name 须为小写字母数字连字符（≤40 字符）' }
    }
    const lay = parseLayer(layer)
    if (!lay.ok) return { ok: false, error: lay.error }
    const src = validateSkillUrl(url)
    if (!src.ok) return { ok: false, error: src.error }

    let res
    try {
      // redirect:'error'——白名单 URL 302 跳出白名单是经典绕过，直接拒。
      res = await fetch(src.url, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
    } catch (err) {
      return { ok: false, error: `下载失败：${String(err.message || err).slice(0, 120)}` }
    }
    if (!res.ok) return { ok: false, error: `下载失败：HTTP ${res.status}` }
    const lenHeader = Number(res.headers.get('content-length') || 0)
    if (lenHeader > MAX_SKILL_BYTES) {
      return { ok: false, error: `超过大小上限 ${MAX_SKILL_BYTES / 1024}KB` }
    }
    let buf
    try {
      buf = Buffer.from(await res.arrayBuffer())
    } catch (err) {
      return { ok: false, error: `读取失败：${String(err.message || err).slice(0, 120)}` }
    }
    if (buf.length === 0) return { ok: false, error: '内容为空' }
    if (buf.length > MAX_SKILL_BYTES) {
      return { ok: false, error: `超过大小上限 ${MAX_SKILL_BYTES / 1024}KB` }
    }
    const content = buf.toString('utf8')
    const scan = scanSkillContent(content)
    if (!scan.ok) {
      return { ok: false, error: `安全扫描未通过：${scan.hits.join('、')}` }
    }
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
    const skill = {
      name,
      url: src.url,
      layer: lay.kind === 'org' ? `org:${lay.org}` : 'platform',
      content,
      sha256,
      size: buf.length,
      addedAt: new Date().toISOString(),
      installedAt: null,
      installedSha: null,
    }
    data.skills[name] = skill
    await save()
    log('skill added', name, skill.layer, `${buf.length}B`, sha256.slice(0, 8))
    return { ok: true, skill }
  }

  async function remove(name) {
    if (!data.skills[name]) return { ok: false, error: 'unknown skill' }
    delete data.skills[name]
    await save()
    log('skill removed', name)
    return { ok: true }
  }

  /** 执行面回报已下发（管理台显示状态用）。 */
  async function markInstalled(name, sha256) {
    const s = data.skills[name]
    if (!s) return { ok: false, error: 'unknown skill' }
    s.installedAt = new Date().toISOString()
    s.installedSha = String(sha256 || '').slice(0, 64)
    await save()
    return { ok: true }
  }

  return { load, list, get, add, remove, markInstalled }
}
