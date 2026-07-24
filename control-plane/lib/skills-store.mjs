/**
 * D2 skills 市场 · 控制面清单库（skills.json）。
 *
 * 架构：**控制面下载 + 扫描 + 存内容，执行面只从控制面拉已审内容**——
 * dev198 出网不确定（走代理环境），且安全门统一在一处最不易漏。
 * skill ≤100KB，content 直接进 JSON 无压力。
 *
 * 键模型：platform / org 层共享全局 name 键（L0/L1 在沙箱同时可见，同名会
 * 互相遮蔽，全局唯一防混乱）；user 层键 = `user:<uid>/<name>`（各用户独立
 * 命名空间，互不冲突）。执行面同步 manifest 用同一 key。
 *
 * 来源家族（multica detectImportSource 模式，2026-07-25 引入）：
 *   github.com/owner/repo | /tree/<ref>/<path> | /blob/<ref>/.../SKILL.md
 *   skills.sh/<owner>/<repo>/<skillId>
 *   raw.githubusercontent.com 直链
 * 一律解析成 raw.githubusercontent.com URL 再走 add() 安全门——白名单零扩展。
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

const MAX_USER_SKILLS = 50

export function createSkillsStore(file, { log = () => {} } = {}) {
  let data = { skills: {} }

  function storeKey(name, layer) {
    return layer.startsWith('user:') ? `${layer}/${name}` : name
  }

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

  /** 列表（不含正文）。status: active=可下发 / pending=org 层待批准。 */
  function list() {
    return Object.entries(data.skills).map(([key, s]) => ({
      key,
      name: s.name,
      url: s.url,
      layer: s.layer,
      sha256: s.sha256,
      size: s.size,
      status: s.status || 'active',
      origin: s.origin || null,
      addedAt: s.addedAt,
      installedAt: s.installedAt || null,
      installedSha: s.installedSha || null,
    }))
  }

  function get(key) {
    return data.skills[key] || null
  }

  /**
   * 安装入库：白名单校验 → 下载（禁重定向，15s 超时）→ 大小门 → 危险扫描 → 存。
   * origin = { type: 'github'|'skills_sh'|'raw'|'market_search', sourceUrl }
   * @returns {{ ok: true, skill, key }} 或 {{ ok: false, error }}
   */
  async function add({ name, url, layer, origin = null }) {
    if (!validateSkillName(name)) {
      return { ok: false, error: 'name 须为小写字母数字连字符（≤40 字符）' }
    }
    const lay = parseLayer(layer)
    if (!lay.ok) return { ok: false, error: lay.error }
    const src = validateSkillUrl(url)
    if (!src.ok) return { ok: false, error: src.error }
    if (lay.kind === 'user') {
      const mine = Object.keys(data.skills).filter((k) => k.startsWith(`user:${lay.uid}/`))
      if (mine.length >= MAX_USER_SKILLS) {
        return { ok: false, error: `个人 skills 已达上限 ${MAX_USER_SKILLS} 个，先移除一些` }
      }
    }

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
    const layerNorm =
      lay.kind === 'org' ? `org:${lay.org}` : lay.kind === 'user' ? `user:${lay.uid}` : 'platform'
    const key = storeKey(name, layerNorm)
    if (data.skills[key]) {
      return { ok: false, error: `同名 skill「${name}」已存在（先移除再装）` }
    }
    // 双审批只对 org 层（影响一群人且非本人装）；platform 是 admin 本人=审批人，
    // user 层只落进自己沙箱风险自担——都单步 active。
    const status = lay.kind === 'org' ? 'pending' : 'active'
    const skill = {
      name,
      url: src.url,
      layer: layerNorm,
      content,
      sha256,
      size: buf.length,
      status,
      origin: origin ? { type: String(origin.type || ''), sourceUrl: String(origin.sourceUrl || '').slice(0, 300) } : null,
      addedAt: new Date().toISOString(),
      installedAt: null,
      installedSha: null,
    }
    data.skills[key] = skill
    await save()
    log('skill added', key, status, `${buf.length}B`, sha256.slice(0, 8))
    return { ok: true, skill, key }
  }

  /**
   * fork：把一个共享 skill（系统全局层/公司部门层）复制成用户自己的 L2 副本，
   * 内容头部附来源注释。同名副本天然覆盖共享版（沙箱 L2 路径优先），用户复制
   * 后可在自己沙箱里随意调整。注释插在 frontmatter 之后——SKILL.md 的 `---`
   * 必须是文件第一行，HTML 注释放最前会破坏 frontmatter 解析。
   */
  function buildForkContent(src, layerLabel) {
    const note = `<!--
复制自 H 平台共享 skill「${src.name}」（${layerLabel}）
原版 sha256: ${src.sha256.slice(0, 12)} · 复制时间: ${new Date().toISOString().slice(0, 16).replace('T', ' ')}
这是你的个人副本（可自行修改）；与共享版同名时，你的副本优先生效。
-->
`
    // frontmatter 块：首行 ---，到闭合 --- 行（含 CRLF、空 frontmatter `---\n---`）。
    // 命中则注释插在其后；否则整体前置（无 frontmatter 的裸 SKILL.md）。
    const m = src.content.match(/^---\r?\n[\s\S]*?\r?\n?---[ \t]*\r?\n?/)
    if (m) {
      const cut = m[0].length
      return src.content.slice(0, cut) + note + src.content.slice(cut)
    }
    return note + src.content
  }

  async function fork({ key, uid, layerLabel = '共享' }) {
    const src = data.skills[key]
    if (!src) return { ok: false, error: '该 skill 不存在（可能已被移除，刷新页面）' }
    if ((src.status || 'active') !== 'active') return { ok: false, error: '该 skill 未生效' }
    const mine = Object.keys(data.skills).filter((k) => k.startsWith(`user:${uid}/`))
    if (mine.length >= MAX_USER_SKILLS) {
      return { ok: false, error: `个人 skills 已达上限 ${MAX_USER_SKILLS} 个，先移除一些` }
    }
    const newKey = `user:${uid}/${src.name}`
    if (data.skills[newKey]) {
      return { ok: false, error: `你已有同名副本「${src.name}」（先移除再复制）` }
    }
    const content = buildForkContent(src, layerLabel)
    const buf = Buffer.from(content, 'utf8')
    const skill = {
      name: src.name,
      url: src.url,
      layer: `user:${uid}`,
      content,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      size: buf.length,
      status: 'active',
      origin: { type: 'fork', sourceUrl: key },
      addedAt: new Date().toISOString(),
      installedAt: null,
      installedSha: null,
    }
    data.skills[newKey] = skill
    await save()
    log('skill forked', key, '→', newKey)
    return { ok: true, skill, key: newKey }
  }

  async function remove(key) {
    if (!data.skills[key]) return { ok: false, error: '该 skill 不存在（可能已被移除，刷新页面）' }
    delete data.skills[key]
    await save()
    log('skill removed', key)
    return { ok: true }
  }

  /** org 层双审批第二步：批准后才对执行面可见。 */
  async function approve(key) {
    const s = data.skills[key]
    if (!s) return { ok: false, error: '该 skill 不存在（可能已被移除，刷新页面）' }
    if ((s.status || 'active') === 'active') return { ok: true }
    s.status = 'active'
    s.approvedAt = new Date().toISOString()
    await save()
    log('skill approved', key)
    return { ok: true }
  }

  /** 执行面回报已下发（管理台显示状态用）。 */
  async function markInstalled(key, sha256) {
    const s = data.skills[key]
    if (!s) return { ok: false, error: '该 skill 不存在（可能已被移除，刷新页面）' }
    s.installedAt = new Date().toISOString()
    s.installedSha = String(sha256 || '').slice(0, 64)
    await save()
    return { ok: true }
  }

  // ── 来源解析（multica 模式：URL 家族 → raw URL + origin + 建议名）─────

  // skills.sh 市场安装：搜索结果只给 source(owner/repo)+skillId，不给仓内路径。
  const MARKET_PATH_CANDIDATES = [
    (id) => `skills/${id}/SKILL.md`,
    (id) => `${id}/SKILL.md`,
    (id) => `.claude/skills/${id}/SKILL.md`,
    () => `SKILL.md`,
  ]

  async function headOk(url) {
    try {
      const res = await fetch(url, {
        method: 'HEAD',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      return res.ok
    } catch {
      return false
    }
  }

  /** GitHub tree API 全仓找 SKILL.md。filter: (path)=>bool。返回全部命中（不挑深度
   * ——「最浅唯一」启发式在 monorepo 会选中 template/SKILL.md 之类骨架，真机踩坑）。 */
  async function githubTreeFind(source, branch, filter) {
    const res = await fetch(
      `https://api.github.com/repos/${source}/git/trees/${branch}?recursive=1`,
      {
        headers: { 'User-Agent': 'h-control', Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(15_000),
      },
    )
    if (!res.ok) return null
    const d = await res.json()
    return (d.tree || []).map((t) => t.path).filter(filter)
  }

  async function resolveMarketUrl(source, skillId) {
    if (!/^[\w.-]{1,64}\/[\w.-]{1,64}$/.test(String(source || ''))) {
      return { ok: false, error: 'source 须为 owner/repo' }
    }
    if (!validateSkillName(skillId)) return { ok: false, error: 'skillId 不合法' }
    for (const branch of ['main', 'master']) {
      for (const mk of MARKET_PATH_CANDIDATES) {
        const url = `https://raw.githubusercontent.com/${source}/${branch}/${mk(skillId)}`
        if (await headOk(url)) return { ok: true, url }
      }
    }
    // 非标准布局仓 fallback（真机踩坑 davila7/claude-code-templates 深层路径）
    const suffix = `/${skillId}/SKILL.md`
    for (const branch of ['main', 'master']) {
      try {
        const hits = await githubTreeFind(
          source,
          branch,
          (p) => p === `${skillId}/SKILL.md` || p.endsWith(suffix),
        )
        if (hits === null) continue
        if (hits.length) {
          const best = [...hits].sort((a, b) => a.length - b.length)[0]
          return { ok: true, url: `https://raw.githubusercontent.com/${source}/${branch}/${best}` }
        }
      } catch {
        /* 试 master / 落空 */
      }
    }
    return { ok: false, error: '未在该仓库找到此 skill 的 SKILL.md' }
  }

  /** 从 SKILL.md frontmatter 提 name；URL 路径目录名兜底。 */
  function suggestNameFromUrl(url) {
    try {
      const parts = new URL(url).pathname.split('/').filter(Boolean)
      const i = parts.findIndex((p) => p.toLowerCase() === 'skill.md')
      const dir = i > 0 ? parts[i - 1] : parts[parts.length - 1]
      const slug = String(dir || '')
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40)
      return validateSkillName(slug) ? slug : null
    } catch {
      return null
    }
  }

  /**
   * multica 式统一入口：接受 4 个来源家族的 URL，解析成 raw URL。
   * @returns {{ok:true,url,origin:{type,sourceUrl},suggestedName}|{ok:false,error}}
   */
  async function resolveImportUrl(input) {
    let u
    try {
      u = new URL(String(input || '').trim())
    } catch {
      return { ok: false, error: 'URL 无法解析' }
    }
    const host = u.hostname.replace(/^www\./, '')
    const parts = u.pathname.split('/').filter(Boolean)
    const mk = (url, type) => ({
      ok: true,
      url,
      origin: { type, sourceUrl: u.toString() },
      suggestedName: suggestNameFromUrl(url),
    })

    if (host === 'raw.githubusercontent.com') {
      return mk(u.toString(), 'raw')
    }
    if (host === 'skills.sh') {
      // skills.sh/<owner>/<repo>/<skillId>
      if (parts.length < 3) return { ok: false, error: 'skills.sh 链接格式：skills.sh/owner/repo/skill' }
      const r = await resolveMarketUrl(`${parts[0]}/${parts[1]}`, parts[2])
      if (!r.ok) return r
      return mk(r.url, 'skills_sh')
    }
    if (host === 'github.com') {
      if (parts.length < 2) return { ok: false, error: 'GitHub 链接至少要 owner/repo' }
      const source = `${parts[0]}/${parts[1]}`
      if (parts[2] === 'blob' && parts.length >= 4) {
        // github.com/o/r/blob/<ref>/.../SKILL.md → raw 直链
        const ref = parts[3]
        const rest = parts.slice(4).join('/')
        if (!rest.toLowerCase().endsWith('skill.md')) {
          return { ok: false, error: 'blob 链接须指向 SKILL.md 文件' }
        }
        const url = `https://raw.githubusercontent.com/${source}/${ref}/${rest}`
        if (!(await headOk(url))) return { ok: false, error: '该路径下载不到（分支/路径核对一下）' }
        return mk(url, 'github')
      }
      if (parts[2] === 'tree' && parts.length >= 4) {
        // github.com/o/r/tree/<ref>/<dir> → <dir>/SKILL.md
        const ref = parts[3]
        const dir = parts.slice(4).join('/')
        const url = `https://raw.githubusercontent.com/${source}/${ref}/${dir ? `${dir}/` : ''}SKILL.md`
        if (!(await headOk(url))) return { ok: false, error: '该目录下没有 SKILL.md' }
        return mk(url, 'github')
      }
      if (parts.length === 2) {
        // bare owner/repo → 全仓最浅 SKILL.md（多个同深报错列出）
        for (const branch of ['main', 'master']) {
          try {
            const hits = await githubTreeFind(source, branch, (p) =>
              p.toLowerCase().endsWith('skill.md'),
            )
            if (hits === null) continue
            if (hits.length === 1) {
              return mk(`https://raw.githubusercontent.com/${source}/${branch}/${hits[0]}`, 'github')
            }
            if (hits.length > 1) {
              return {
                ok: false,
                error: `该仓库有多个 skill，贴具体路径（如 …/tree/${branch}/<目录>）：${hits.slice(0, 3).join('、')}${hits.length > 3 ? '…' : ''}`,
              }
            }
          } catch {
            /* 试 master */
          }
        }
        return { ok: false, error: '该仓库里没找到 SKILL.md' }
      }
      return { ok: false, error: 'GitHub 链接支持 owner/repo、/tree/分支/目录、/blob/分支/…/SKILL.md 三种' }
    }
    return {
      ok: false,
      error: '来源不支持。支持：github.com、skills.sh、raw.githubusercontent.com',
    }
  }

  return { load, list, get, add, fork, remove, markInstalled, approve, resolveMarketUrl, resolveImportUrl }
}
