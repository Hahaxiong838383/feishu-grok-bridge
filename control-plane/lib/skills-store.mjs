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

  /** 管理台列表（含 content 长度不含正文）。status: active=可下发 / pending=org 层待批准。 */
  function list() {
    return Object.values(data.skills).map((s) => ({
      name: s.name,
      url: s.url,
      layer: s.layer,
      sha256: s.sha256,
      size: s.size,
      status: s.status || 'active',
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
    // L1 org 层双审批：装入即 pending，管理台二次「批准下发」才进 /internal/skills。
    // 平台层 L0 单步（平台 admin 本人即审批人）。将来 org admin 角色接入时确认权移交。
    const status = lay.kind === 'org' ? 'pending' : 'active'
    const skill = {
      name,
      url: src.url,
      layer: lay.kind === 'org' ? `org:${lay.org}` : 'platform',
      content,
      sha256,
      size: buf.length,
      status,
      addedAt: new Date().toISOString(),
      installedAt: null,
      installedSha: null,
    }
    data.skills[name] = skill
    await save()
    log('skill added', name, skill.layer, status, `${buf.length}B`, sha256.slice(0, 8))
    return { ok: true, skill }
  }

  /** org 层双审批第二步：批准后才对执行面可见。 */
  async function approve(name) {
    const s = data.skills[name]
    if (!s) return { ok: false, error: 'unknown skill' }
    if ((s.status || 'active') === 'active') return { ok: true }
    s.status = 'active'
    s.approvedAt = new Date().toISOString()
    await save()
    log('skill approved', name, s.layer)
    return { ok: true }
  }

  // skills.sh 市场安装：搜索结果只给 source(owner/repo)+skillId，不给仓内路径。
  // 按社区常见布局探测 raw.githubusercontent.com 候选路径，首个 200 即为安装 URL
  // ——skills.sh 只当索引，内容仍只从白名单域拉，安全门(add)原样适用。
  const MARKET_PATH_CANDIDATES = [
    (id) => `skills/${id}/SKILL.md`,
    (id) => `${id}/SKILL.md`,
    (id) => `.claude/skills/${id}/SKILL.md`,
    () => `SKILL.md`,
  ]

  async function resolveMarketUrl(source, skillId) {
    if (!/^[\w.-]{1,64}\/[\w.-]{1,64}$/.test(String(source || ''))) {
      return { ok: false, error: 'source 须为 owner/repo' }
    }
    if (!validateSkillName(skillId)) return { ok: false, error: 'skillId 不合法' }
    // 第一层：常见布局候选路径直探（快，零 API 配额）
    for (const branch of ['main', 'master']) {
      for (const mk of MARKET_PATH_CANDIDATES) {
        const url = `https://raw.githubusercontent.com/${source}/${branch}/${mk(skillId)}`
        try {
          const res = await fetch(url, {
            method: 'HEAD',
            redirect: 'error',
            signal: AbortSignal.timeout(8000),
          })
          if (res.ok) return { ok: true, url }
        } catch {
          /* 试下一个候选 */
        }
      }
    }
    // 第二层：GitHub tree API 全仓精确找 **/<skillId>/SKILL.md（非标准布局仓，
    // 真机踩坑 davila7/claude-code-templates）。只用来定位路径——内容仍从
    // raw.githubusercontent.com 白名单域拉，安全门不变。未授权 60 次/时/IP，
    // 仅作 fallback 且安装是低频管理操作，够用。
    for (const branch of ['main', 'master']) {
      try {
        const res = await fetch(
          `https://api.github.com/repos/${source}/git/trees/${branch}?recursive=1`,
          {
            headers: { 'User-Agent': 'h-control', Accept: 'application/vnd.github+json' },
            signal: AbortSignal.timeout(15_000),
          },
        )
        if (!res.ok) continue
        const d = await res.json()
        const suffix = `/${skillId}/SKILL.md`
        const hits = (d.tree || [])
          .map((t) => t.path)
          .filter((p) => p === `${skillId}/SKILL.md` || p.endsWith(suffix))
          .sort((a, b) => a.length - b.length)
        if (hits.length) {
          return { ok: true, url: `https://raw.githubusercontent.com/${source}/${branch}/${hits[0]}` }
        }
      } catch {
        /* 试 master / 落空 */
      }
    }
    return { ok: false, error: '未在该仓库找到此 skill 的 SKILL.md' }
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

  return { load, list, get, add, remove, markInstalled, approve, resolveMarketUrl }
}
