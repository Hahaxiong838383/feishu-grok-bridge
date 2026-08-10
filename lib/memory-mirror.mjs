/**
 * H-P1 · 记忆管理界面的执行面：全文镜像上行 + 操作下行执行。
 *
 * 架构（沿用平台单向通道原则，dev198 不暴露公网）：
 *   上行：buildMirror(uid) 读该用户 ai-memory 实例的 wiki 磁盘树（与
 *         memory-digest 同一数据源，但含正文），secret 脱敏后由 bridge 推给
 *         控制面（hash 门控防重复推）。
 *   下行：控制面把用户在后台的操作（编辑/删除/改 SOUL）排队；bridge 轮询
 *         fetchMemoryOps 拉回来，在**该用户自己的实例**上经 MCP 执行，回报
 *         结果。ops 只会作用于发起用户自己的 uid——控制面按 session 归属排队，
 *         执行面按 uid 找实例，两侧都无法指到别人的库。
 *
 * ⚠️ 隐私姿态变化（2026-07-25 与川哥的产品目标对齐）：此前 digest 只推元数据
 * （"正文永不出 dev198"）；产品要求用户在公网后台查看/编辑全文 → 正文经
 * SERVICE_TOKEN 内部通道进控制面、按 uid 落盘 600、仅本人会话可读。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { scrubSecrets } from './memory-digest.mjs'
import { applyGrokSourceDelete, applyGrokSourceEdit, mcpCall, stripAiMemoryFrontmatter } from './memory-sync.mjs'
import {
  createMemoryLifecycleStore,
  lifecycleToTier,
  memoryPageKey,
  normalizeMemoryLifecycle,
} from './memory-lifecycle.mjs'
import { classifyMemory } from './memory-classify.mjs'
import { readProfiles, writeProfile } from './profile-files.mjs'
// 健康判据的唯一真源，与 ops/memory-health-audit.mjs 同源——两份判据必然漂移
import { checkMemoryHealth, healthSummary, loadInstanceCreds } from './memory-health.mjs'
// H-D3 双真源仲裁：判决逻辑在 memory-conflict.mjs，这里只提供「改记忆页」的腿
import { ExcerptGoneError, resolveConflict } from './memory-conflict.mjs'

const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const MAX_PAGES = 300
const MAX_CONTENT_CHARS = 32_000
const SOUL_MAX_BYTES = 16_000
const lifecycleStore = createMemoryLifecycleStore({ root: MEMORY_ROOT })

async function readMeta(dir, key) {
  try {
    const meta = await fs.readFile(path.join(dir, '_meta.md'), 'utf8')
    const m = new RegExp(`^\\s*${key}:\\s*(.+)$`, 'm').exec(meta)
    if (m) return m[1].trim()
  } catch {
    /* no meta */
  }
  return null
}

/**
 * ws/proj 目录名（UUID）→ 真名映射。真值在实例 sqlite（MCP 写入的 project
 * 不落 _meta.md，实测 3 个项目里 2 个没有 _meta）。ID 存的是 16 字节 BLOB，
 * hex 加杠即目录名。node:sqlite 只读打开（Node 22.17 实测可用）；失败则
 * 回退 _meta/目录名——名字仅影响 ops 能否路由，不影响查看。
 */
async function loadNameMaps(uid) {
  const maps = { ws: new Map(), proj: new Map() }
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(path.join(MEMORY_ROOT, uid, 'db', 'memory.sqlite'), {
      readOnly: true,
    })
    const toUuid = (buf) => {
      const h = Buffer.from(buf).toString('hex')
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
    }
    for (const r of db.prepare('select id,name from workspaces').all()) {
      maps.ws.set(toUuid(r.id), String(r.name))
    }
    for (const r of db.prepare('select id,name from projects').all()) {
      maps.proj.set(toUuid(r.id), String(r.name))
    }
    db.close()
  } catch {
    /* 回退 _meta */
  }
  return maps
}

/**
 * 每页的向量状态：这条记忆到底能不能被语义检索到。
 *
 * 为什么值得单独暴露：ai-memory 的中文 FTS 走 unicode61，会把整段连续中文
 * 压成**一个** token（整句散文不可检索）—— 所以中文语义检索**唯一可靠的腿
 * 就是向量**。一条记忆没有向量，等于它在库里但搜不出来，而用户在界面上
 * 完全看不出区别。
 *
 * ⚠️ 2026-07-26 实测到的真实故障（这也是本函数存在的直接原因）：
 * 页面被重写时 ai-memory 会新插一行 `is_latest=1`，**向量仍挂在被
 * `supersedes` 掉的旧版本行上，不会重算**。而 memory-sync 是整页覆盖写入，
 * 每同步一次就产生一个新版本、丢一次向量。实测某个 workspace 的 MEMORY.md
 * 有 10 个版本、只有最初那版带向量；两个生产实例的「全局记忆 / 项目记忆」
 * 向量覆盖率分别是 1/3 和 0/2。从未被重写过的页（preferences 下的条目）则正常。
 *
 * 所以这里刻意按 `is_latest = 1` 统计 —— 库里 embedding 的**总条数**是好看的
 * 假象（rayman.chen 有 3 条），按当前有效页算才是真相（只有 1 页搜得到）。
 *
 * 只读打开，失败就返回空（拿不到向量状态不该影响看记忆本身）。
 * @returns {Promise<{byPath: Map<string,boolean>, summary: object|null}>}
 */
async function loadVectorStatus(uid) {
  const byPath = new Map()
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(path.join(MEMORY_ROOT, uid, 'db', 'memory.sqlite'), {
      readOnly: true,
    })
    const rows = db
      .prepare(
        `select p.path as path,
                exists(select 1 from page_embeddings e where e.page_id = p.id) as hasVec
           from pages p
          where p.is_latest = 1`,
      )
      .all()
    for (const r of rows) byPath.set(String(r.path), Boolean(r.hasVec))

    // 向量来源（provider/model/dim）——换 embedding 模型会让旧向量作废，
    // 维度不一致是排障时第一个要看的东西，所以一并暴露。
    let source = null
    const srcRows = db
      .prepare('select provider, model, dim, count(*) as n from page_embeddings group by provider, model, dim')
      .all()
    if (srcRows.length === 1) {
      source = { provider: String(srcRows[0].provider), model: String(srcRows[0].model), dim: Number(srcRows[0].dim) }
    } else if (srcRows.length > 1) {
      // 多来源 = 换过模型且没全量重算，向量之间不可比 —— 这本身是要报警的状态
      source = { mixed: srcRows.map((r) => ({ model: String(r.model), dim: Number(r.dim), n: Number(r.n) })) }
    }
    db.close()

    const total = byPath.size
    const withVec = [...byPath.values()].filter(Boolean).length
    return {
      byPath,
      summary: { total, withVector: withVec, missing: total - withVec, source },
    }
  } catch {
    return { byPath, summary: null }
  }
}

export function epochIso(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return null
  // ai-memory sqlite 的 *_at 是微秒级 epoch（实测全平台 16 位），秒/毫秒/纳秒
  // 按数量级兜底；每档分界取 1e11/1e14/1e17，各覆盖 1970–约 5138 年不重叠。
  let millis
  if (number >= 1e17) millis = number / 1e6
  else if (number >= 1e14) millis = number / 1e3
  else if (number >= 1e11) millis = number
  else millis = number * 1000
  return new Date(millis).toISOString()
}

async function loadPageRuntimeStatus(uid) {
  const byKey = new Map()
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(path.join(MEMORY_ROOT, uid, 'db', 'memory.sqlite'), {
      readOnly: true,
    })
    const rows = db.prepare(
      `select w.name as workspace,
              pr.name as project,
              p.path as path,
              p.tier as tier,
              p.pinned as pinned,
              p.created_at as createdAt,
              p.updated_at as updatedAt,
              p.last_accessed_at as lastAccessedAt,
              p.access_count as accessCount
         from pages p
         join projects pr on pr.id = p.project_id
         join workspaces w on w.id = p.workspace_id
        where p.is_latest = 1`,
    ).all()
    db.close()
    for (const row of rows) {
      const key = memoryPageKey(row)
      byKey.set(key, {
        tier: String(row.tier || ''),
        pinned: Boolean(row.pinned),
        createdAt: epochIso(row.createdAt),
        updatedAt: epochIso(row.updatedAt),
        lastAccessedAt: epochIso(row.lastAccessedAt),
        accessCount: Math.max(0, Number(row.accessCount) || 0),
      })
    }
  } catch {
    /* SQLite 元数据不可用时，镜像仍按文件信息降级。 */
  }
  return byKey
}

async function walkPages(projDir, base, out) {
  let entries
  try {
    entries = await fs.readdir(projDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === '_meta.md') continue
    const p = path.join(projDir, e.name)
    if (e.isDirectory()) await walkPages(p, base, out)
    else if (e.name.endsWith('.md')) out.push(path.relative(base, p))
  }
}

function frontmatterFlag(text, key) {
  const m = new RegExp(`^\\s*${key}:\\s*(.+)$`, 'm').exec(text.slice(0, 800))
  return m ? m[1].trim() : null
}

function titleOf(text, fallback) {
  const m = /^#\s+(.+)$/m.exec(text)
  return (m ? m[1] : fallback).slice(0, 120)
}

/**
 * 给条目补中文说明（川哥 2026-07-25：「Project Memory、Global Memory 最好有
 * 中文示例说明作用」）。grok 原生记忆的系统文件标题是英文且自解释性差，
 * 用户看不出它们是干什么的 —— 这里按路径给一句人话。
 * @returns {{label:string|null, note:string|null}} label 覆盖显示名，note 是说明
 */
function describePage(rel) {
  const p = rel.split(path.sep).join('/')
  if (p === 'grok/MEMORY.md') {
    return {
      label: '全局记忆（跨项目通用）',
      note: '助手在所有任务里都会读到的长期信息：你的固定偏好、习惯、常用信息。适合放「不论做什么都该知道」的事。',
    }
  }
  if (/^grok\/workspace-[^/]+\/MEMORY\.md$/.test(p)) {
    return {
      label: '项目记忆（当前工作区）',
      note: '只在这个工作区生效的项目信息：这个项目的背景、决定、约定。助手做该项目任务时会读到。',
    }
  }
  if (/^grok\/.*\/sessions\//.test(p)) {
    return {
      label: null,
      note: '会话归档摘要：助手自动为一段较长对话生成的要点存档，供以后回忆。',
    }
  }
  if (p.startsWith('preferences/')) {
    return { label: null, note: '偏好条目：助手记下的你的个人习惯，会影响它以后的做法。' }
  }
  if (p.startsWith('decisions/')) {
    return { label: null, note: '决策记录：某件事当时怎么定的、为什么这么定。' }
  }
  if (p.startsWith('notes/') || p.startsWith('concepts/')) {
    return { label: null, note: '知识条目：助手为你长期保存的事实或说明。' }
  }
  return { label: null, note: null }
}

/**
 * 全文镜像 + 记忆系统健康。
 *
 * engine 必须传 —— 健康判据按引擎分派（grok/kimi/omp 的托管块落点与 marker
 * 完全不同）。不传会当 grok 判，对 kimi 用户会造出假故障。
 *
 * @param {string} uid
 * @param {{engine?: string}} [opts]
 * @returns {Promise<object|null>} 无内容且拿不到健康结论时才返回 null
 */
export async function buildMirror(uid, { engine } = {}) {
  const wikiRoot = path.join(MEMORY_ROOT, uid, 'wiki')
  const maps = await loadNameMaps(uid)
  const vec = await loadVectorStatus(uid)
  const runtimeByKey = await loadPageRuntimeStatus(uid)
  const lifecycleEntries = await lifecycleStore.list(uid)
  const pages = []
  let truncated = false
  let wsDirs = []
  try {
    wsDirs = await fs.readdir(wikiRoot, { withFileTypes: true })
  } catch {
    /* 实例还没内容——仍继续，soul/quarantine 可能有 */
  }
  for (const ws of wsDirs) {
    if (!ws.isDirectory() || ws.name.startsWith('.')) continue
    const wsPath = path.join(wikiRoot, ws.name)
    const wsName =
      maps.ws.get(ws.name) || (await readMeta(wsPath, 'workspace')) || ws.name
    let projDirs = []
    try {
      projDirs = await fs.readdir(wsPath, { withFileTypes: true })
    } catch {
      continue
    }
    for (const pr of projDirs) {
      if (!pr.isDirectory()) continue
      const prPath = path.join(wsPath, pr.name)
      const prName =
        maps.proj.get(pr.name) || (await readMeta(prPath, 'project')) || pr.name
      const rels = []
      await walkPages(prPath, prPath, rels)
      for (const rel of rels) {
        if (pages.length >= MAX_PAGES) {
          truncated = true
          break
        }
        try {
          const full = path.join(prPath, rel)
          const st = await fs.stat(full)
          const raw = await fs.readFile(full, 'utf8')
          // H-0065 真机（2026-08-10）：ai-memory 给非缺省 tier 的页写 `---\ntier: working\n---`
          // 头，原样进编辑框不但难看，用户一保存还会把它当正文写回（双重 frontmatter）。
          // 展示层剥掉；tier 真值本来就单独读（nativeTier），不靠这段头。
          const content = scrubSecrets(stripAiMemoryFrontmatter(raw))
          const desc = describePage(rel)
          const relPosix = rel.split(path.sep).join('/')
          const pageKey = memoryPageKey({ workspace: wsName, project: prName, path: relPosix })
          const runtime = runtimeByKey.get(pageKey) || null
          const nativeTier = runtime?.tier || frontmatterFlag(raw, 'tier') || 'semantic'
          const lifecycle = normalizeMemoryLifecycle(lifecycleEntries[pageKey] || {}, nativeTier)
          pages.push({
            workspace: scrubSecrets(wsName).slice(0, 64),
            project: scrubSecrets(prName).slice(0, 64),
            path: relPosix,
            // true=能被语义检索到 / false=在库里但搜不出来 / null=向量状态读不到
            hasVector: vec.byPath.has(relPosix) ? vec.byPath.get(relPosix) : null,
            title: desc.label || scrubSecrets(titleOf(raw, path.basename(rel, '.md'))),
            note: desc.note,
            tier: nativeTier,
            lifecycle: lifecycle.lifecycle,
            cognitiveType: lifecycle.cognitiveType,
            kind: lifecycle.kind,
            // H-0065 分类来源：auto=AI 分的 / manual=用户定的 / default=保守缺省
            classifySource: lifecycleEntries[pageKey]?.source || 'default',
            classifyConfidence: lifecycleEntries[pageKey]?.confidence ?? null,
            expiresAt: lifecycle.expiresAt,
            autoExpire: lifecycle.autoExpire,
            expired: Boolean(lifecycle.expiresAt && Date.parse(lifecycle.expiresAt) <= Date.now()),
            pinned: runtime ? runtime.pinned : frontmatterFlag(raw, 'pinned') === 'true',
            createdAt: runtime?.createdAt || null,
            lastAccessedAt: runtime?.lastAccessedAt || null,
            accessCount: runtime?.accessCount ?? 0,
            updatedAt: runtime?.updatedAt || st.mtime.toISOString(),
            bytes: st.size,
            content:
              content.length > MAX_CONTENT_CHARS
                ? `${content.slice(0, MAX_CONTENT_CHARS)}\n\n…（超长截断，全文 ${content.length} 字符）`
                : content,
          })
        } catch {
          /* 单页失败跳过 */
        }
      }
    }
  }
  pages.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))

  // 同步账本 + 隔离清单，同一份 state 出两样东西。
  //
  // 隔离清单只报元信息、不带被拦正文（被拦的原因就是它可能含他人数据）。
  // 账本是新增的：此前这份数据已经躺在磁盘上，但只有 quarantined 被挑出来推
  // 上去 —— 用户能看到「哪些被拦了」，却看不到「哪些同步了、上次什么时候同步的」。
  // 于是「我说过的话它没记住」这类问题在后台完全无从判断是没同步、被拦了，
  // 还是同步了但没被检索到（后者见 vectors）。
  let quarantined = []
  let syncLedger = null
  try {
    const state = JSON.parse(
      await fs.readFile(path.join(MEMORY_ROOT, uid, 'grok-sync-state.json'), 'utf8'),
    )
    const entries = Object.entries(state.files || {})
    quarantined = entries
      .filter(([, v]) => v.quarantined)
      .map(([rel, v]) => ({ path: rel, hit: v.quarantined, at: v.at }))
    const synced = entries.filter(([, v]) => !v.quarantined)
    // 最近同步时间取所有条目里最大的 at（state 本身不记全局时间戳）
    const lastAt = entries.reduce((m, [, v]) => (v.at && v.at > m ? v.at : m), '')
    syncLedger = {
      tracked: entries.length,
      synced: synced.length,
      quarantined: quarantined.length,
      lastSyncAt: lastAt || null,
      recent: synced
        .map(([rel, v]) => ({ path: rel, at: v.at || null }))
        .sort((a, b) => (a.at || '') < (b.at || '') ? 1 : -1)
        .slice(0, 20),
    }
  } catch {
    /* 没有同步状态（首次同步前）——保持 null，界面据此显示「还没同步过」 */
  }

  // 用户可编辑的配置文件（SOUL.md + 两个 AGENTS.md）
  const profiles = await readProfiles(uid)
  const soul = profiles.find((p) => p.key === 'soul')?.content || ''

  // 记忆系统健康。判据来自 lib/memory-health.mjs（与 ops 巡检同源，不能有第二份）。
  // ⚠️ 这里**必须无条件产出**：以前没内容就整体 return null，界面拿不到任何东西，
  // 只能退回按 engine 猜「kimi/omp 为空是预期」——于是「这人还没攒下记忆」和
  // 「他的记忆系统坏了」在界面上长得一模一样，用户问「记忆 0 条是不是坏了」没人答得出。
  let health = null
  try {
    const { port, token } = await loadInstanceCreds(uid, MEMORY_ROOT)
    // probeRetrieval:false —— 镜像推送是高频路径，真发 memory_query 会给命中页
    // access_count++，既扭曲 ai-memory 的遗忘策略（它吃访问提升），又让下面的
    // hash 去重恒失效。检索腿的验证交给人工巡检（ops/memory-health-audit.mjs）。
    health = await checkMemoryHealth(uid, {
      engine,
      port,
      token,
      memoryRoot: MEMORY_ROOT,
      probeRetrieval: false,
    })
  } catch (err) {
    health = { uid, ok: false, reason: `健康检查失败: ${String(err.message || err).slice(0, 80)}` }
  }
  // 一句话结论**在这边算**：控制面部署在 aliyun-hk，只有 control-plane/ 那 25 个
  // lib 文件，import 不到本文件所在的执行面 lib——若让它自己从一堆布尔里判，
  // 就等于把判据抄成第二份，而漂移的那份会凭空造假故障（本文件顶注释那笔账）。
  // 所以措辞与判据一起留在唯一真源，控制面只负责显示。
  if (health) health.summary = healthSummary(health)

  const empty = !pages.length && !quarantined.length && !profiles.some((p) => p.exists)
  // 空且健康检查也没结论 → 确实无可上报
  if (empty && !health) return null

  const mirror = {
    uid,
    generatedAt: new Date().toISOString(),
    truncated,
    totals: { pages: pages.length, bytes: pages.reduce((n, p) => n + p.bytes, 0) },
    // 语义检索覆盖率。null = 读不到向量库（不是「没有向量」，别在界面上混为一谈）
    vectors: vec.summary,
    syncLedger,
    pages,
    quarantined,
    soul, // 兼容旧字段（控制面老版本读它）
    profiles,
    health,
  }
  return mirror
}

/** 镜像哈希（generatedAt 之外的内容变化才推）。 */
export function mirrorHash(m) {
  const { generatedAt, health, pages, ...rest } = m
  // 去重只看**内容**是否变化，排除三类"看着变了其实没变"的字段：
  //   generatedAt        —— 生成时刻
  //   health.checkedAt   —— 健康检查时刻
  //   pages[].accessCount / lastAccessedAt —— 运行时访问统计。用户每次被检索到
  //     记忆都会 +1，内容一字未改却触发全量镜像重推（既存问题，2026-08-01 发现）
  if (health) rest.health = { ...health, checkedAt: undefined }
  if (Array.isArray(pages)) {
    rest.pages = pages.map(({ accessCount, lastAccessedAt, ...p }) => p)
  }
  return crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex').slice(0, 16)
}

/**
 * 执行控制面下发的操作（在该 uid 自己的实例上）。
 * op: { id, kind: 'create'|'edit'|'delete'|'soul', path?, workspace?, project?,
 *       content?, pinned?, tier? }
 * @returns {Promise<Array<{id:string, ok:boolean, error?:string}>>}
 */
export async function applyMemoryOps(uid, ops, mem, { log = () => {}, classify = classifyMemory } = {}) {
  const results = []
  for (const op of ops) {
    try {
      if (op.kind === 'soul') {
        // 兼容旧 op（控制面老版本只会发 soul）；新版走 profile
        await writeProfile(uid, 'soul', op.content)
      } else if (op.kind === 'profile') {
        await writeProfile(uid, String(op.profileKey || ''), op.content)
      } else if (op.kind === 'profile-reset') {
        await writeProfile(uid, String(op.profileKey || ''), null, { reset: true })
      } else if (op.kind === 'edit' || op.kind === 'create') {
        const pagePath = String(op.path || '')
        const body = String(op.content || '').slice(0, 64_000)
        const page = {
          path: pagePath,
          workspace: String(op.workspace || 'default'),
          project: String(op.project || 'main'),
        }
        const currentLifecycle = (await lifecycleStore.get(uid, page)) || {}
        // H-0065 自动分类。三条路，优先级从高到低：
        //   1) op 显式带分类字段（用户在后台选了）→ manual，自动路径永不再碰
        //   2) 既有 entry 已是 manual → 沿用人工值（编辑正文不降级来源）
        //   3) 都没有 → 调分类器；不可用/低置信落保守默认（long/semantic/fact，
        //      宁长勿短——错标 short 会被到期清理真删）
        const hasExplicit = Boolean(op.lifecycle || op.cognitiveType || op.memoryKind)
        let lifecycle
        let extra
        if (hasExplicit) {
          lifecycle = normalizeMemoryLifecycle({ ...currentLifecycle, ...op }, op.tier)
          extra = { source: 'manual' }
        } else if (currentLifecycle.source === 'manual') {
          lifecycle = normalizeMemoryLifecycle(
            { ...currentLifecycle, expiresAt: op.expiresAt, autoExpire: op.autoExpire },
            op.tier,
          )
          extra = { source: 'manual', confidence: currentLifecycle.confidence }
        } else {
          const suggested = await classify(body, { log })
          if (suggested?.ok) {
            lifecycle = normalizeMemoryLifecycle(
              { ...suggested, expiresAt: op.expiresAt, autoExpire: op.autoExpire },
              op.tier,
            )
            extra = { source: 'auto', confidence: suggested.confidence }
          } else {
            lifecycle = normalizeMemoryLifecycle(
              { ...currentLifecycle, expiresAt: op.expiresAt, autoExpire: op.autoExpire },
              op.tier,
            )
            extra = { source: currentLifecycle.source === 'auto' ? 'auto' : 'default' }
            // 通道故障与判不准分开记（memory-capture 2026-07-31 同型教训）
            log(
              'memory classify fallback',
              uid,
              suggested === null ? 'llm-unavailable' : String(suggested?.reason || 'unknown'),
            )
          }
        }
        const tier = lifecycleToTier(lifecycle.lifecycle) || String(op.tier || 'semantic')
        await applyGrokSourceEdit(
          uid,
          pagePath,
          body,
          () =>
            mcpCall(mem, 'memory_write_page', {
              path: pagePath,
              body,
              workspace: String(op.workspace || 'default'),
              project: String(op.project || 'main'),
              tier,
              pinned: Boolean(op.pinned),
            }),
          { log },
        )
        await lifecycleStore.set(uid, page, lifecycle, tier, extra)
      } else if (op.kind === 'delete') {
        const pagePath = String(op.path || '')
        const page = {
          path: pagePath,
          workspace: String(op.workspace || 'default'),
          project: String(op.project || 'main'),
        }
        await applyGrokSourceDelete(
          uid,
          pagePath,
          () =>
            mcpCall(mem, 'memory_delete_page', {
              path: pagePath,
              workspace: String(op.workspace || 'default'),
              project: String(op.project || 'main'),
            }),
          { log },
        )
        await lifecycleStore.remove(uid, page)
      } else if (op.kind === 'resolve-conflict') {
        // H-D3 用户判决：SOUL 腿与 state 记账在 memory-conflict.mjs；
        // 「改记忆页」这条腿在这里实现——与 edit 分支同一套基建（读回真源
        // 做乐观锁、防回环记账、经 MCP 写回，沿用页面现有 lifecycle）。
        await resolveConflict(
          uid,
          { conflictId: String(op.conflictId || ''), choice: String(op.choice || ''), custom: op.custom },
          {
            log,
            patchPage: async ({ path: pagePath, workspace, project, oldExcerpt, newText }) => {
              const envelope = await mcpCall(mem, 'memory_read_page', {
                path: pagePath,
                workspace,
                project,
              })
              const text = envelope?.content?.[0]?.text
              if (!text) throw new Error('mcp empty envelope')
              const current = String(JSON.parse(text)?.body || '')
              const at = current.indexOf(oldExcerpt)
              if (at === -1 || current.indexOf(oldExcerpt, at + 1) !== -1) {
                throw new ExcerptGoneError('该记忆页内容已变化，请等待重新检测后再确认')
              }
              const body = current.replace(oldExcerpt, newText)
              const page = { path: pagePath, workspace, project }
              const currentLifecycle = (await lifecycleStore.get(uid, page)) || {}
              const lifecycle = normalizeMemoryLifecycle(currentLifecycle, undefined)
              const tier = lifecycleToTier(lifecycle.lifecycle) || 'semantic'
              await applyGrokSourceEdit(
                uid,
                pagePath,
                body,
                () =>
                  mcpCall(mem, 'memory_write_page', {
                    path: pagePath,
                    body,
                    workspace,
                    project,
                    tier,
                  }),
                { log },
              )
            },
          },
        )
      } else {
        throw new Error(`unknown op kind: ${op.kind}`)
      }
      results.push({ id: op.id, ok: true })
      log('memory op ok', uid, op.kind, String(op.path || op.profileKey || op.conflictId || 'SOUL.md'))
    } catch (err) {
      const msg = String(err.message || err).slice(0, 160)
      results.push({ id: op.id, ok: false, error: msg })
      log('memory op fail', uid, op.kind, msg)
    }
  }
  return results
}

/**
 * H-0065 · 同步链补标：给镜像里还没有分类来源的页（历史存量 + grok 原生同步
 * 进来的新页）补自动分类。每轮限量（默认 3 页）防 LLM 洪峰；每页最多试 3 次，
 * 试满落 default 终态不再重试（防坏页死循环）。幂等：auto/manual 页永不再碰。
 *
 * 调用方（bridge pushMirror 后 fire-and-forget）不 await；本函数自带 uid 级
 * 重入锁，推送频繁时并发调用直接空转返回。
 */
const classifyInflight = new Set()
const CLASSIFY_MAX_ATTEMPTS = 3

export async function classifyUnlabeledPages(uid, mirror, { limit = 3, log = () => {}, classify = classifyMemory } = {}) {
  if (classifyInflight.has(uid)) return { classified: 0, skipped: 'inflight' }
  classifyInflight.add(uid)
  try {
    const pages = Array.isArray(mirror?.pages) ? mirror.pages : []
    const store = createMemoryLifecycleStore({ root: MEMORY_ROOT })
    const entries = await store.list(uid)
    let classified = 0
    let attempted = 0
    for (const page of pages) {
      if (attempted >= limit) break
      if (page.classifySource && page.classifySource !== 'default') continue
      const key = memoryPageKey({ workspace: page.workspace, project: page.project, path: page.path })
      const entry = entries[key] || {}
      if (entry.source === 'manual' || entry.source === 'auto') continue
      const attempts = Number(entry.classifyAttempts) || 0
      if (attempts >= CLASSIFY_MAX_ATTEMPTS) continue
      attempted += 1
      const suggested = await classify(String(page.content || ''), { log })
      const pageRef = { workspace: page.workspace, project: page.project, path: page.path }
      if (suggested?.ok) {
        await store.set(uid, pageRef, {
          ...suggested,
          expiresAt: entry.expiresAt,
          autoExpire: entry.autoExpire,
        }, page.tier, { source: 'auto', confidence: suggested.confidence })
        classified += 1
      } else {
        // 记 attempts（含通道故障——通道长挂时三轮后也该停手），保留现有分类值
        await store.set(uid, pageRef, {
          ...entry,
          expiresAt: entry.expiresAt,
          autoExpire: entry.autoExpire,
        }, page.tier, { source: 'default', classifyAttempts: attempts + 1 })
        log(
          'memory classify backfill fallback',
          uid,
          page.path,
          suggested === null ? 'llm-unavailable' : String(suggested?.reason || 'unknown'),
        )
      }
    }
    if (classified) log('memory classify backfill', uid, `+${classified} 页`)
    return { classified, attempted }
  } catch (err) {
    log('memory classify backfill fail', uid, String(err?.message || err).slice(0, 120))
    return { classified: 0, error: true }
  } finally {
    classifyInflight.delete(uid)
  }
}

export async function sweepExpiredMemory(uid, mem, { now = () => Date.now(), log = () => {} } = {}) {
  const runtimeByKey = await loadPageRuntimeStatus(uid)
  const store = createMemoryLifecycleStore({ root: MEMORY_ROOT, now })
  const due = await store.expired(uid, runtimeByKey)
  const results = []
  for (const page of due) {
    try {
      await applyGrokSourceDelete(
        uid,
        page.path,
        () => mcpCall(mem, 'memory_delete_page', {
          path: page.path,
          workspace: page.workspace,
          project: page.project,
        }),
        { log },
      )
      await store.remove(uid, page)
      results.push({ path: page.path, ok: true })
      log('memory lifecycle expired', uid, page.path)
    } catch (error) {
      results.push({ path: page.path, ok: false, error: String(error?.message || error).slice(0, 160) })
      log('memory lifecycle expire fail', uid, String(error?.message || error).slice(0, 120))
    }
  }
  return { checked: due.length, expired: results.filter((result) => result.ok).length, results }
}
