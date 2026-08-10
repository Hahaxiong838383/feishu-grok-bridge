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
  parseFrontmatter,
  parseLayer,
  scanSharedSkillContent,
  scanSkillContent,
  validateSkillName,
  validateSkillUrl,
} from './skills-scan.mjs'

const MAX_USER_SKILLS = 50
const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n?---[ \t]*\r?\n?/

function sha256Text(content) {
  return crypto.createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex')
}

function stripForkNote(content) {
  const source = String(content || '')
  const frontmatter = source.match(FRONTMATTER_RE)?.[0] || ''
  const rest = source.slice(frontmatter.length)
  // fork 与 share 两种来源注释都要能剥——剥不掉会让 pristine 判定把
  // 「带注释的原样副本」误判成「用户改过」，跟随与撤回双双失灵。
  const note = rest.match(/^<!--\r?\n(?:复制自 H 平台共享 skill|来自 H 平台同事分享)[\s\S]*?-->\r?\n?/)
  return note ? frontmatter + rest.slice(note[0].length) : source
}

function recordedForkSourceSha(skill) {
  const metadata = String(skill?.origin?.sourceSha || '').toLowerCase()
  if (/^[a-f0-9]{12,64}$/.test(metadata)) return metadata
  const note = String(skill?.content || '').match(/原版 sha256:\s*([a-f0-9]{12,64})/i)
  return String(note?.[1] || '').toLowerCase()
}

/** 共享层每个 skill 保留的历史 sha 条数（够覆盖一天内多轮改动，又不让文件膨胀） */
const SHA_HISTORY_MAX = 30

/**
 * fork 是否"未被用户改过"。
 *
 * 只比 `origin.sourceSha` 不够：只要 fork 正文与记账**一度不同步**（历史上有人
 * 绕过本 store 直改 skills.json 就会这样），fork 会被永久判成"用户改过"并
 * **停止跟随共享版** —— 用户的能力从此冻在旧版，且没有任何报错（2026-07-30
 * 实测：某用户 23 个 fork 里两个关键 skill 冻了半天，Bot 行为与其他人不同）。
 *
 * 判据补上「正文命中该 skill 的任一历史版本」：共享层每次更新都把旧 sha 记进
 * `shaHistory`，所以"曾经等于某版共享版"就是**用户没动过**的确证。
 * 真改过的 fork（正文不属于任何历史版本）依旧受保护，绝不覆盖。
 */
function forkIsPristine(forkSkill, sourceSkill) {
  const bodySha = sha256Text(stripForkNote(forkSkill.content))
  if (bodySha === sourceSkill.sha256) return true
  const history = Array.isArray(sourceSkill.shaHistory) ? sourceSkill.shaHistory : []
  if (history.includes(bodySha)) return true
  const recorded = recordedForkSourceSha(forkSkill)
  return Boolean(recorded) && bodySha.startsWith(recorded)
}

export function createSkillsStore(file, {
  log = () => {},
  sharedPrivacyPatterns = [],
  revisionStore = null,
} = {}) {
  // skills 用 null 原型：key 由外部可控，普通对象会把 '__proto__'/'constructor'
  // 当成「已存在的 skill」（setSummary 写 __proto__ = 进程级原型污染，审查抓出）
  // shares（H-0028 指定用户分享关系）与 skills 同文件：副本与状态单次 save 原子
  // 落盘，不会分家；记录终态后不删除（events 时间线即审计）。
  let data = { skills: Object.create(null), shares: Object.create(null) }
  const has = (k) => Object.prototype.hasOwnProperty.call(data.skills, k)
  const hasShare = (k) => Object.prototype.hasOwnProperty.call(data.shares, k)

  function storeKey(name, layer) {
    return layer.startsWith('user:') ? `${layer}/${name}` : name
  }

  /** 该源 key 是否有存活的分享关系（pending/accepted）——决定 user 层是否记历史。 */
  function hasLiveShares(key) {
    return Object.values(data.shares).some(
      (s) => s.sourceKey === key && (s.status === 'pending' || s.status === 'accepted'),
    )
  }

  async function load() {
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8'))
      const skills = Object.create(null)
      if (raw?.skills && typeof raw.skills === 'object') {
        for (const [k, v] of Object.entries(raw.skills)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
          skills[k] = v
        }
      }
      const shares = Object.create(null)
      if (raw?.shares && typeof raw.shares === 'object') {
        for (const [k, v] of Object.entries(raw.shares)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
          shares[k] = v
        }
      }
      data = { skills, shares }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
      data = { skills: Object.create(null), shares: Object.create(null) }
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
      description: s.description || '',
      summaryZh: s.summaryZh || '',
      origin: s.origin || null,
      // 谁装的：'admin' | '<uid>'。存量记录没有这个字段，由界面按层兜底推断
      // （见 html.mjs ownerKind）——**不在这里瞎填**，null 就是"不知道"。
      createdBy: s.createdBy || null,
      addedAt: s.addedAt,
      installedAt: s.installedAt || null,
      installedSha: s.installedSha || null,
    }))
  }

  function get(key) {
    return has(key) ? data.skills[key] : null
  }

  function refreshPristineForks(sourceKey, sourceSkill) {
    let count = 0
    for (const [forkKey, forkSkill] of Object.entries(data.skills)) {
      // fork（共享层→个人）与 share（个人→指定同事，H-0028）同用 pristine 跟随
      if (!['fork', 'share'].includes(forkSkill?.origin?.type) || forkSkill.origin.sourceUrl !== sourceKey) continue
      // 判 pristine 走 forkIsPristine（含历史版本命中），不再只信 origin.sourceSha
      // ——只信记账会让"内容曾追平过但记账落后"的 fork 永久冻结（见函数注释）。
      if (!forkIsPristine(forkSkill, sourceSkill)) continue
      const layerLabel = sourceSkill.layer === 'platform'
        ? '系统全局层'
        : sourceSkill.layer.startsWith('org:')
          ? `公司部门层·${sourceSkill.layer.slice(4)}`
          : '共享'
      const content = forkSkill.origin.type === 'share'
        ? buildShareContent(sourceSkill, {
            sharedBy: forkSkill.origin.sharedBy || '',
            copiedAt: forkSkill.addedAt,
            syncedAt: new Date().toISOString(),
          })
        : buildForkContent(sourceSkill, layerLabel, {
            copiedAt: forkSkill.addedAt,
            syncedAt: new Date().toISOString(),
          })
      forkSkill.content = content
      forkSkill.sha256 = sha256Text(content)
      forkSkill.size = Buffer.byteLength(content, 'utf8')
      forkSkill.description = sourceSkill.description || ''
      forkSkill.summaryZh = sourceSkill.summaryZh || ''
      forkSkill.url = sourceSkill.url || ''
      forkSkill.origin = {
        ...forkSkill.origin,
        sourceSha: sourceSkill.sha256,
        tracking: 'pristine',
      }
      forkSkill.updatedAt = new Date().toISOString()
      forkSkill.installedAt = null
      forkSkill.installedSha = null
      count += 1
      log('pristine fork followed upstream', sourceKey, '→', forkKey)
    }
    return count
  }

  /**
   * 入库核心（URL 下载与本地内容共用）：名称/层/配额 → 大小门 → 危险扫描 →
   * frontmatter 提简介 → 存。所有来源（URL / 手动创建 / 本地文件 / fork）都走
   * 这一条路，安全门只有一处，不会漏。
   */
  async function intake({
    name,
    content,
    layer,
    url = '',
    origin = null,
    summaryZh = '',
    createdBy = null,
    replace = false,
    expectedSha,
    revisionMeta = null,
  }) {
    if (!validateSkillName(name)) {
      return { ok: false, error: '名称须为小写字母、数字、连字符（≤40 字符）' }
    }
    const lay = parseLayer(layer)
    if (!lay.ok) return { ok: false, error: lay.error }
    const layerNorm =
      lay.kind === 'org' ? `org:${lay.org}` : lay.kind === 'user' ? `user:${lay.uid}` : 'platform'
    const key = storeKey(name, layerNorm)
    const current = has(key) ? data.skills[key] : null
    if (expectedSha !== undefined) {
      const expected = String(expectedSha || '')
      const actual = String(current?.sha256 || '')
      if (expected !== actual) {
        return {
          ok: false,
          code: 'STALE',
          error: current
            ? `skill 已被修改，请重新生成建议（当前版本 ${actual.slice(0, 8)}）`
            : 'skill 状态已变化，请重新生成建议',
          currentSha: actual,
        }
      }
    }
    if (current && replace && current.layer !== layerNorm) {
      return { ok: false, error: `同名 skill「${name}」已存在于其它层，禁止跨层覆盖` }
    }
    if (lay.kind === 'user' && !current) {
      const mine = Object.keys(data.skills).filter((k) => k.startsWith(`user:${lay.uid}/`))
      if (mine.length >= MAX_USER_SKILLS) {
        return { ok: false, error: `个人 skills 已达上限 ${MAX_USER_SKILLS} 个，先移除一些` }
      }
    }
    const buf0 = Buffer.from(content, 'utf8')
    if (buf0.length === 0) return { ok: false, error: '内容为空' }
    if (buf0.length > MAX_SKILL_BYTES) {
      return { ok: false, error: `超过大小上限 ${MAX_SKILL_BYTES / 1024}KB` }
    }
    const scan = scanSkillContent(content)
    if (!scan.ok) return { ok: false, error: `安全扫描未通过：${scan.hits.join('、')}` }
    if (lay.kind !== 'user') {
      const privacy = scanSharedSkillContent(content, sharedPrivacyPatterns)
      if (!privacy.ok) {
        return { ok: false, error: `共享层隐私扫描未通过：${privacy.hits.join('、')}` }
      }
    }

    if (current && !replace) {
      return { ok: false, error: `同名 skill「${name}」已存在（先移除再装）` }
    }
    let finalContent = content
    const fm = parseFrontmatter(content)
    // frontmatter 的 name 与存储/目录 name 必须一致：否则「校验的标识符 ≠ 引擎
    // 读到的标识符」，两条 skill 可声明同名互相遮蔽（审查抓出）。不一致就改写。
    if (fm.name && fm.name !== name) {
      finalContent = content.replace(/^(---\r?\n[\s\S]*?)^name:[ \t]*.*$/m, `$1name: ${name}`)
      log('frontmatter name 已对齐', `${fm.name} -> ${name}`)
    }
    // 双审批只对 org 层（影响一群人且非本人装）；platform 是 admin 本人=审批人，
    // user 层只落进自己沙箱风险自担——都单步 active。
    const status = lay.kind === 'org' ? 'pending' : 'active'
    const buf = Buffer.from(finalContent, 'utf8')
    const skill = {
      name,
      url,
      layer: layerNorm,
      content: finalContent,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      size: buf.length,
      status,
      description: fm.description || '',
      summaryZh: String(summaryZh || '').slice(0, 200),
      origin: origin
        ? { type: String(origin.type || ''), sourceUrl: String(origin.sourceUrl || '').slice(0, 300) }
        : null,
      // 归属：管理台装的记 'admin'，用户自己装的记 uid。管理台「归属」筛选靠它，
      // 层级推不出来——部门负责人也能往 org 层发布，org 层 ≠ 管理员装的。
      createdBy: createdBy ? String(createdBy).slice(0, 64) : null,
      addedAt: new Date().toISOString(),
      installedAt: null,
      installedSha: null,
    }
    const unchanged = Boolean(current && current.sha256 === skill.sha256)
    if (current) {
      skill.addedAt = current.addedAt || skill.addedAt
      skill.installedAt = unchanged ? current.installedAt || null : null
      skill.installedSha = unchanged ? current.installedSha || null : null
      skill.updatedAt = new Date().toISOString()
    }
    // 共享层保留历史 sha：fork 的 pristine 判定要靠它（见 forkIsPristine）。
    // platform/org 恒记；user 层默认是终点——但一旦有存活的 share（H-0028），
    // 它就是别人副本的上游，同样要记历史，否则接收方的跟随会被"记账落后"冻死。
    if (lay.kind !== 'user' || hasLiveShares(key)) {
      const prior = Array.isArray(current?.shaHistory) ? current.shaHistory : []
      const merged = current && current.sha256 !== skill.sha256 ? [current.sha256, ...prior] : prior
      const seen = new Set()
      skill.shaHistory = merged.filter((s) => /^[a-f0-9]{64}$/.test(s) && !seen.has(s) && seen.add(s)).slice(0, SHA_HISTORY_MAX)
    }
    if (current && !unchanged && revisionStore) {
      await revisionStore.capture(key, current, revisionMeta || {})
    }
    data.skills[key] = skill
    const followedForks = current && current.sha256 !== skill.sha256 && (lay.kind !== 'user' || hasLiveShares(key))
      ? refreshPristineForks(key, skill)
      : 0
    await save()
    log(current ? 'skill replaced' : 'skill added', key, status, `${buf.length}B`, skill.sha256.slice(0, 8))
    return { ok: true, skill, key, changed: !unchanged, followedForks }
  }

  /**
   * 从白名单 URL 安装：白名单校验 → 下载（禁重定向，15s 超时）→ intake。
   * origin = { type: 'github'|'skills_sh'|'raw'|'claudeskills'|..., sourceUrl }
   */
  async function add({ name, url, layer, origin = null, summaryZh = '', createdBy = null }) {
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
    if (buf.length > MAX_SKILL_BYTES) {
      return { ok: false, error: `超过大小上限 ${MAX_SKILL_BYTES / 1024}KB` }
    }
    return intake({
      name,
      content: buf.toString('utf8'),
      layer,
      url: src.url,
      origin,
      summaryZh,
      createdBy,
    })
  }

  /**
   * 手动创建 / 本地文件导入：内容由前端直接给（不经网络），同样过 intake 全部
   * 安全门。无 frontmatter 时自动补一个最小 frontmatter（引擎按 name 识别）。
   */
  async function addContent({
    name,
    content,
    layer,
    origin = null,
    summaryZh = '',
    createdBy = null,
  }) {
    let body = String(content || '').replace(/\r\n/g, '\n').trim()
    if (!body) return { ok: false, error: '内容为空' }
    if (!/^---\r?\n/.test(body)) {
      const desc = String(summaryZh || '').slice(0, 200) || `${name} skill`
      body = `---\nname: ${name}\ndescription: ${desc}\n---\n\n${body}\n`
    }
    return intake({ name, content: body, layer, url: '', origin, summaryZh, createdBy })
  }

  async function upsertContent({
    name,
    content,
    layer,
    origin = null,
    summaryZh = '',
    createdBy = null,
    expectedSha,
    revisionMeta = null,
  }) {
    let body = String(content || '').replace(/\r\n/g, '\n').trim()
    if (!body) return { ok: false, error: '内容为空' }
    if (!/^---\r?\n/.test(body)) {
      const desc = String(summaryZh || '').slice(0, 200) || `${name} skill`
      body = `---\nname: ${name}\ndescription: ${desc}\n---\n\n${body}\n`
    }
    return intake({
      name,
      content: body,
      layer,
      url: '',
      origin,
      summaryZh,
      createdBy,
      replace: true,
      expectedSha,
      revisionMeta,
    })
  }

  /**
   * fork：把一个共享 skill（系统全局层/公司部门层）复制成用户自己的 L2 副本，
   * 内容头部附来源注释。同名副本天然覆盖共享版（沙箱 L2 路径优先），用户复制
   * 后可在自己沙箱里随意调整。注释插在 frontmatter 之后——SKILL.md 的 `---`
   * 必须是文件第一行，HTML 注释放最前会破坏 frontmatter 解析。
   */
  function buildForkContent(src, layerLabel, { copiedAt = new Date().toISOString(), syncedAt = '' } = {}) {
    const copiedLabel = new Date(copiedAt).toISOString().slice(0, 16).replace('T', ' ')
    const syncedLabel = syncedAt
      ? ` · 最近同步: ${new Date(syncedAt).toISOString().slice(0, 16).replace('T', ' ')}`
      : ''
    const note = `<!--
复制自 H 平台共享 skill「${src.name}」（${layerLabel}）
原版 sha256: ${src.sha256.slice(0, 12)} · 复制时间: ${copiedLabel}${syncedLabel}
这是你的个人副本：未修改时自动跟随共享版；一旦修改正文即停止自动同步。
-->
`
    // frontmatter 块：首行 ---，到闭合 --- 行（含 CRLF、空 frontmatter `---\n---`）。
    // 命中则注释插在其后；否则整体前置（无 frontmatter 的裸 SKILL.md）。
    const m = src.content.match(FRONTMATTER_RE)
    if (m) {
      const cut = m[0].length
      return src.content.slice(0, cut) + note + src.content.slice(cut)
    }
    return note + src.content
  }

  async function fork({ key, uid, layerLabel = '共享' }) {
    const src = has(key) ? data.skills[key] : null
    if (!src) return { ok: false, error: '该 skill 不存在（可能已被移除，刷新页面）' }
    if ((src.status || 'active') !== 'active') return { ok: false, error: '该 skill 未生效' }
    const mine = Object.keys(data.skills).filter((k) => k.startsWith(`user:${uid}/`))
    if (mine.length >= MAX_USER_SKILLS) {
      return { ok: false, error: `个人 skills 已达上限 ${MAX_USER_SKILLS} 个，先移除一些` }
    }
    const newKey = `user:${uid}/${src.name}`
    if (has(newKey)) {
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
      description: src.description || '',
      summaryZh: src.summaryZh || '',
      origin: {
        type: 'fork',
        sourceUrl: key,
        sourceSha: src.sha256,
        tracking: 'pristine',
      },
      createdBy: String(uid).slice(0, 64), // 复制出来的副本归复制人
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
    if (!has(key)) return { ok: false, error: '该 skill 不存在（可能已被移除，刷新页面）' }
    delete data.skills[key]
    await save()
    log('skill removed', key)
    return { ok: true }
  }

  // ── H-0028 指定用户分享（个人 L2 → 指定同事 L2）────────────────
  //
  // 需求五要素落点：可见范围=share 记录的 toUid；审批=接收方 shareDecide；
  // 版本=sourceSha + shaHistory 跟随；签名=全链 sha256；审计=记录不删 + events。

  /** share 副本的来源注释（与 fork 注释同结构，stripForkNote 两种都能剥）。 */
  function buildShareContent(src, { sharedBy = '', copiedAt = new Date().toISOString(), syncedAt = '' } = {}) {
    const copiedLabel = new Date(copiedAt).toISOString().slice(0, 16).replace('T', ' ')
    const syncedLabel = syncedAt
      ? ` · 最近同步: ${new Date(syncedAt).toISOString().slice(0, 16).replace('T', ' ')}`
      : ''
    const note = `<!--
来自 H 平台同事分享「${src.name}」（分享者 ${sharedBy}）
原版 sha256: ${src.sha256.slice(0, 12)} · 接受时间: ${copiedLabel}${syncedLabel}
这是你的个人副本：未修改时自动跟随分享者的更新，分享者撤回时会被移除；
一旦修改正文即停止自动同步，撤回时你的修改版会被保留。
-->
`
    const m = src.content.match(FRONTMATTER_RE)
    if (m) {
      const cut = m[0].length
      return src.content.slice(0, cut) + note + src.content.slice(cut)
    }
    return note + src.content
  }

  /**
   * 发起分享：只能分享自己的 L2；离开本人沙箱即共享语义，必须过共享隐私门
   * （user 层入库时刻意不过这道门——风险自担只对本人成立，分享打破了它）。
   * pending 期间幂等；终态（rejected/revoked）记录重新发起时复位为 pending，
   * events 追加保留全史。
   */
  async function shareCreate({ sourceKey, toUid, sharedBy }) {
    const src = has(sourceKey) ? data.skills[sourceKey] : null
    if (!src) return { ok: false, error: '该 skill 不存在（可能已被移除，刷新页面）' }
    if (src.layer !== `user:${sharedBy}`) return { ok: false, error: '只能分享你自己的个人 skill' }
    const to = String(toUid || '').trim()
    if (!to) return { ok: false, error: '缺少分享对象' }
    if (to === sharedBy) return { ok: false, error: '不能分享给自己' }
    const privacy = scanSharedSkillContent(src.content, sharedPrivacyPatterns)
    if (!privacy.ok) {
      return { ok: false, error: `隐私扫描未通过（分享会让内容离开你的沙箱）：${privacy.hits.join('、')}` }
    }
    const id = `${sharedBy}:${to}:${src.name}`
    const now = new Date().toISOString()
    const existing = hasShare(id) ? data.shares[id] : null
    if (existing && existing.status === 'pending') return { ok: true, share: existing }
    if (existing && existing.status === 'accepted') {
      return { ok: false, error: '对方已接受过这次分享（更新会自动跟随，无需重发）' }
    }
    const share = existing || {
      id,
      sourceKey,
      name: src.name,
      fromUid: sharedBy,
      toUid: to,
      createdAt: now,
      events: [],
    }
    share.status = 'pending'
    share.sourceSha = src.sha256
    // 被拒后重新发起 = 新一轮邀请，接收方 Bot 要再提醒一次
    delete share.notifiedAt
    share.events.push({ type: 'created', at: now })
    data.shares[id] = share
    await save()
    log('skill share created', id, src.sha256.slice(0, 8))
    return { ok: true, share }
  }

  function shareGet(id) {
    return hasShare(id) ? data.shares[id] : null
  }

  /** H-0086：待提醒清单——pending 且接收方 Bot 还没发过飞书卡片的分享。 */
  function shareNotifyPending() {
    return Object.values(data.shares).filter((s) => s.status === 'pending' && !s.notifiedAt)
  }

  /** 执行面发卡成功后回报；标记进 events 留审计，下轮不再列入待提醒。 */
  async function shareMarkNotified(id) {
    const share = hasShare(id) ? data.shares[id] : null
    if (!share) return { ok: false, error: '分享不存在' }
    share.notifiedAt = new Date().toISOString()
    share.events.push({ type: 'notified', at: share.notifiedAt })
    await save()
    return { ok: true }
  }

  /** 接收方审批：accept 建副本（同名 fail-closed，绝不遮蔽既有 skill）；reject 只流转。 */
  async function shareDecide({ id, toUid, accept }) {
    const share = hasShare(id) ? data.shares[id] : null
    if (!share) return { ok: false, error: '分享不存在（可能已被撤回，刷新页面）' }
    if (share.toUid !== toUid) return { ok: false, error: '只能处理分享给你的条目' }
    if (share.status !== 'pending') return { ok: false, error: `该分享已处理（${share.status}）` }
    const now = new Date().toISOString()
    if (!accept) {
      share.status = 'rejected'
      share.decidedAt = now
      share.events.push({ type: 'rejected', at: now })
      await save()
      log('skill share rejected', id)
      return { ok: true, share }
    }
    const src = has(share.sourceKey) ? data.skills[share.sourceKey] : null
    if (!src) return { ok: false, error: '源 skill 已被删除，该分享失效' }
    const newKey = `user:${toUid}/${share.name}`
    if (has(newKey)) {
      // H-0083 教训：同名静默遮蔽是劫持通道。fail closed，提案保持 pending。
      return { ok: false, error: `你已有同名 skill「${share.name}」，接受会互相遮蔽——先改名或移除再接受` }
    }
    const mine = Object.keys(data.skills).filter((k) => k.startsWith(`user:${toUid}/`))
    if (mine.length >= MAX_USER_SKILLS) {
      return { ok: false, error: `个人 skills 已达上限 ${MAX_USER_SKILLS} 个，先移除一些` }
    }
    const content = buildShareContent(src, { sharedBy: share.fromUid, copiedAt: now })
    const buf = Buffer.from(content, 'utf8')
    data.skills[newKey] = {
      name: share.name,
      url: src.url,
      layer: `user:${toUid}`,
      content,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      size: buf.length,
      status: 'active',
      description: src.description || '',
      summaryZh: src.summaryZh || '',
      origin: {
        type: 'share',
        sourceUrl: share.sourceKey,
        sourceSha: src.sha256,
        sharedBy: share.fromUid,
        tracking: 'pristine',
      },
      createdBy: String(toUid).slice(0, 64),
      addedAt: now,
      installedAt: null,
      installedSha: null,
    }
    share.status = 'accepted'
    share.sourceSha = src.sha256
    share.decidedAt = now
    share.events.push({ type: 'accepted', at: now })
    await save()
    log('skill share accepted', id, '→', newKey)
    return { ok: true, share, key: newKey }
  }

  /**
   * 发布者撤回：pending 直接作废；accepted 时未修改副本移除（sync 随之清沙箱），
   * 接收者改过的副本保留并断开跟随（审计标 keptModified）——不销毁别人的劳动。
   */
  async function shareRevoke({ id, fromUid }) {
    const share = hasShare(id) ? data.shares[id] : null
    if (!share) return { ok: false, error: '分享不存在' }
    if (share.fromUid !== fromUid) return { ok: false, error: '只能撤回你自己发起的分享' }
    if (!['pending', 'accepted'].includes(share.status)) {
      return { ok: false, error: `该分享已结束（${share.status}）` }
    }
    const now = new Date().toISOString()
    let keptModified = false
    const copyKey = `user:${share.toUid}/${share.name}`
    const copy = has(copyKey) ? data.skills[copyKey] : null
    // 认领校验：只动"这次分享装出去的"副本，接收者自建的同名与他人分享的不碰
    if (copy && copy.origin?.type === 'share' && copy.origin.sharedBy === fromUid) {
      const src = has(share.sourceKey) ? data.skills[share.sourceKey] : null
      const pristine = src ? forkIsPristine(copy, src) : false
      if (pristine) {
        delete data.skills[copyKey]
        log('skill share copy removed', id, copyKey)
      } else {
        keptModified = true
        copy.origin = { ...copy.origin, tracking: 'detached' }
        log('skill share copy kept (modified)', id, copyKey)
      }
    }
    share.status = 'revoked'
    share.revokedAt = now
    share.events.push({ type: 'revoked', at: now, keptModified })
    await save()
    return { ok: true, share, keptModified }
  }

  /** 双视角列表（不含正文）。copyPresent=接收方副本当前是否还在（诚实展示）。 */
  function shareList({ uid }) {
    const brief = (s) => ({
      id: s.id,
      name: s.name,
      fromUid: s.fromUid,
      toUid: s.toUid,
      status: s.status,
      sourceSha: s.sourceSha,
      createdAt: s.createdAt,
      decidedAt: s.decidedAt || null,
      revokedAt: s.revokedAt || null,
      copyPresent: has(`user:${s.toUid}/${s.name}`),
    })
    const all = Object.values(data.shares)
    return {
      outgoing: all.filter((s) => s.fromUid === uid).map(brief),
      incoming: all.filter((s) => s.toUid === uid).map(brief),
    }
  }

  /** org 层双审批第二步：批准后才对执行面可见。 */
  async function approve(key) {
    const s = has(key) ? data.skills[key] : null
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
    const s = has(key) ? data.skills[key] : null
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

  /** 读外部 JSON 的统一门：content-length 预检 + 实读字节上限（防单进程 OOM）。 */
  async function fetchJsonCapped(url, { timeout = 12_000, maxBytes = 8 * 1024 * 1024, headers } = {}) {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) })
    if (!res.ok) return { ok: false, status: res.status }
    const len = Number(res.headers.get('content-length') || 0)
    if (len > maxBytes) return { ok: false, status: 0, error: 'response too large' }
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > maxBytes) return { ok: false, status: 0, error: 'response too large' }
    try {
      return { ok: true, data: JSON.parse(buf.toString('utf8')) }
    } catch {
      return { ok: false, status: 0, error: 'invalid json' }
    }
  }

  /** GitHub tree API 全仓找 SKILL.md。filter: (path)=>bool。返回全部命中（不挑深度
   * ——「最浅唯一」启发式在 monorepo 会选中 template/SKILL.md 之类骨架，真机踩坑）。 */
  async function githubTreeFind(source, branch, filter) {
    const r = await fetchJsonCapped(
      `https://api.github.com/repos/${source}/git/trees/${branch}?recursive=1`,
      {
        headers: { 'User-Agent': 'h-control', Accept: 'application/vnd.github+json' },
        timeout: 12_000,
      },
    )
    if (!r.ok) return null
    return (r.data.tree || []).map((t) => t.path).filter(filter)
  }

  // ClaudeSkills.info 目录缓存（全量 100+ 条，5 分钟内复用；每次搜索都整包拉是
  // 内存/带宽放大面）。导出给 server 的多源搜索共用。
  let csCache = { at: 0, list: [] }
  async function claudeSkillsCatalog({ maxAgeMs = 5 * 60 * 1000, now = Date.now() } = {}) {
    if (csCache.list.length && now - csCache.at < maxAgeMs) return csCache.list
    const r = await fetchJsonCapped('https://claudeskills.info/api/skills', { timeout: 12_000 })
    if (!r.ok) {
      if (csCache.list.length) return csCache.list // 拉失败用旧缓存兜底
      throw new Error(r.error || `HTTP ${r.status}`)
    }
    const list = Array.isArray(r.data?.skills) ? r.data.skills : []
    csCache = { at: now, list }
    return list
  }

  /**
   * 供应链身份校验：装 ClaudeSkills 结果时**不信前端传的 repoUrl**，回目录按
   * slug 复查其登记的 repo_url。前端被篡改 / 中间人改包都会被这一步挡掉。
   */
  async function verifyClaudeSkill(slug) {
    let list
    try {
      list = await claudeSkillsCatalog()
    } catch (err) {
      return { ok: false, error: `无法核对来源目录：${String(err.message || err).slice(0, 60)}` }
    }
    const hit = list.find((s) => String(s.slug || '') === slug)
    if (!hit) return { ok: false, error: `目录里查无此 skill「${slug}」（可能已下架，刷新重搜）` }
    const repoUrl = String(hit.repo_url || '')
    if (!repoUrl) return { ok: false, error: '该条目未登记源码仓库地址，无法安装' }
    return { ok: true, repoUrl, summary: String(hit.summary || '').slice(0, 200) }
  }

  async function resolveMarketUrl(source, skillId) {
    if (!/^[\w.-]{1,64}\/[\w.-]{1,64}$/.test(String(source || ''))) {
      return { ok: false, error: '来源仓库格式须为 owner/repo' }
    }
    if (!validateSkillName(skillId)) return { ok: false, error: 'skill 名称不合法' }
    // 8 个候选并发探（串行最坏 8×8s=64s 占死连接，真机审查抓出）；按原优先级取首个命中
    const candidates = []
    for (const branch of ['main', 'master']) {
      for (const mk of MARKET_PATH_CANDIDATES) {
        candidates.push(`https://raw.githubusercontent.com/${source}/${branch}/${mk(skillId)}`)
      }
    }
    const hits = await Promise.all(candidates.map((u) => headOk(u)))
    const idx = hits.findIndex(Boolean)
    if (idx !== -1) return { ok: true, url: candidates[idx] }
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
    if (host === 'claudeskills.info') {
      // claudeskills.info/skills/<slug>（或任意含 slug 的路径末段）→ 回目录查
      // 其登记的 repo_url → 递归解析成 raw。故来源卡高亮与实际可导入一致。
      const slug = [...parts].reverse().find((p) => validateSkillName(p))
      if (!slug) return { ok: false, error: '链接里认不出 skill 名，直接用搜索市场装更快' }
      const v = await verifyClaudeSkill(slug)
      if (!v.ok) return v
      const inner = await resolveImportUrl(v.repoUrl)
      if (!inner.ok) return inner
      return { ...inner, origin: { type: 'claudeskills', sourceUrl: v.repoUrl } }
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
      error: '这个来源暂不支持。可导入：GitHub、Skills.sh、ClaudeSkills、raw 直链',
    }
  }

    /** 管理员编辑中文简介（用户看到的说明文字）。 */
  async function setSummary(key, summaryZh) {
    const s = has(key) ? data.skills[key] : null
    if (!s) return { ok: false, error: '该 skill 不存在（可能已被移除，刷新页面）' }
    s.summaryZh = String(summaryZh || '').slice(0, 200)
    await save()
    return { ok: true }
  }

  return { load, list, get, add, addContent, upsertContent, fork, remove, markInstalled, approve, setSummary, resolveMarketUrl, resolveImportUrl, claudeSkillsCatalog, verifyClaudeSkill, shareCreate, shareGet, shareDecide, shareRevoke, shareList, shareNotifyPending, shareMarkNotified }
}
