/**
 * 服务端确定性召回注入（2026-09-06，川哥拍板）。
 *
 * ## 为什么
 *
 * 此前召回靠模型「记得去查」（P08/P09 + memory-recall 提示），概率性的。7 天普查：
 * ai-memory 的 memory_query 413 次、99% 有结果——检索腿是好的，缺的是「每次都用上」。
 * 已实证的规律（task-hints 同源）：prompt 里带着要求就每次对，靠模型自觉就不稳。
 * 所以由 Bridge 在每个任务 spawn 前，用该租户**自己的** ai-memory 实例做一次混合检索
 * （无 LLM、本地、毫秒级），把 top-k 作为带机器标记的「相关记忆」块拼进 prompt。
 *
 * ## 边界（拍板项）
 *
 * - 只对沙箱租户（ctx.kind === 'user'）；owner 先不动。
 * - 私聊注入；群聊第一阶段不注入（H_MEMORY_RECALL_INJECT_GROUP=1 才开）——群里回复
 *   可能把个人记忆复述出去。
 * - short 任务 ≤2 条/≤300 字，full 任务 ≤5 条/≤1200 字（沙箱租户每次请求 prompt 中位
 *   9.4 万 token，这点预算只占 1%；约束在相关性不在预算）。
 * - 无命中 → 不产生任何块（空块比没有更糟：模型会去解释「没有相关记忆」）。
 * - 检索超时/异常 → 跳过并记日志，**绝不阻断任务**。
 * - scopes 必须显式传 main + _global：不传作用域恒返回 0（memory-health 文件头的坑）。
 *
 * ## 已知副作用
 *
 * memory_query 会给命中页 access_count++，喂进 ai-memory 的遗忘策略。被注入但没被用上的
 * 记忆也会被强化。先接受（反复被召回的记忆本来就该活得久），一周后看遗忘曲线。
 */

import fsp from 'node:fs/promises'
import path from 'node:path'

import { mcpCall, MEMORY_WORKSPACE, MEMORY_PROJECT } from './memory-sync.mjs'
import { loadInstanceCreds, MEMORY_ROOT, GLOBAL_PROJECT } from './memory-health.mjs'
import { scrubSecrets } from './memory-digest.mjs'
import { parseUidGate, isUidInGate } from './uid-gate.mjs'

export const RECALL_HEADER =
  '【相关记忆（平台自动召回，来源：你的长期记忆库；可能过时或与本轮无关——**仅在与当前任务确实相关时使用**，以用户本轮所说为准；**不要主动复述这些内容**；需要更多细节再用 memory_query 查）】'
export const RECALL_FOOTER = '【记忆结束】'

function intEnv(env, key, def) {
  const n = Number(env?.[key])
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : def
}

/** 运行时配置：全部可由环境变量覆盖，默认值即拍板值。 */
export function recallConfig(env = process.env) {
  return {
    gate: parseUidGate(env.H_MEMORY_RECALL_INJECT_UIDS),
    allowGroup: String(env.H_MEMORY_RECALL_INJECT_GROUP || '') === '1',
    short: {
      maxItems: intEnv(env, 'H_MEMORY_RECALL_MAX_ITEMS_SHORT', 2),
      maxChars: intEnv(env, 'H_MEMORY_RECALL_MAX_CHARS_SHORT', 300),
    },
    full: {
      maxItems: intEnv(env, 'H_MEMORY_RECALL_MAX_ITEMS_FULL', 5),
      maxChars: intEnv(env, 'H_MEMORY_RECALL_MAX_CHARS_FULL', 1200),
    },
    // 2026-09-06：热路径 120–180 ms；「冷」的真身是本机 ollama 默认 5 分钟卸载查询向量模型
    // （qwen3-embedding:0.6b），空闲后首查要重新加载，实测 ~3.5 s——川哥第一条真实消息就撞在
    // 2000 ms 上失忆。根治是 ollama 侧 keep_alive=-1（已做）；这里放到 3500 只是兜底，
    // 模型常驻时几乎永远用不到。「隔了一会儿的第一句」恰是最需要记忆的一句，宁可多等也别失忆。
    timeoutMs: intEnv(env, 'H_MEMORY_RECALL_TIMEOUT_MS', 3500),
    queryLimit: intEnv(env, 'H_MEMORY_RECALL_QUERY_LIMIT', 8),
    snippetChars: intEnv(env, 'H_MEMORY_RECALL_SNIPPET_CHARS', 200),
    minQueryChars: intEnv(env, 'H_MEMORY_RECALL_MIN_QUERY_CHARS', 8),
  }
}

/** 该任务要不要召回。返回 {ok, reason}，reason 进日志便于统计各类跳过。 */
export function shouldRecall({ uid, kind, chatType } = {}, cfg = recallConfig()) {
  if (kind !== 'user') return { ok: false, reason: 'not-sandbox' }
  if (!isUidInGate(uid, cfg.gate)) return { ok: false, reason: 'gate' }
  if (chatType !== 'p2p' && !cfg.allowGroup) return { ok: false, reason: 'group' }
  return { ok: true, reason: 'ok' }
}

/**
 * 检索词：用户原话去掉 @ 提及与 URL。聊天里追问是常态（「那关于包材 BOM 呢」「这个怎么改」），
 * 只拿本句检索会丢掉主题词——2026-09-06 第二条真实消息实证：本句没有 p003/erp，向量腿召回
 * 的 5 条里 4 条是泛页。所以有上一句用户原话就拼上（本句在前，上一句截 contextChars）；
 * 本句太短（「继续」「好的」）时上一句放前面。上限 200 字，防止整篇文档当 query。
 */
export function buildRecallQuery({ text, previousUserText = '', minChars = 8, contextChars = 100 } = {}) {
  const clean = (s) =>
    String(s || '')
      .replace(/<at[^>]*>.*?<\/at>/g, ' ')
      .replace(/@\S+/g, ' ')
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const q = clean(text)
  const prev = clean(previousUserText)
  if (!prev) return q.slice(0, 200)
  const merged = q.length < minChars ? `${prev} ${q}` : `${q} ${prev.slice(0, contextChars)}`
  return merged.trim().slice(0, 200)
}

/**
 * FTS5 MATCH 语法保护（2026-09-11）。租户原话此前原样进 memory_query，ai-memory 把它当 FTS5 查询串：
 * `(`、`"`、`*`、`:` 与大写 OR/AND/NOT 都是语法，撞上就 `fts5: syntax error`，召回按失败关闭——
 * 09-06 全量以来 12 次 skip 里 11 次是它（5 个租户）。只留字母/数字/下划线/空白与全部非 ASCII 文字
 * （中文原样），其余标点一律换空格；裸操作词转小写（FTS5 操作符只认大写，小写就是普通词）。
 * 向量腿拿到的是同一串，去标点对 embedding 无实质影响。
 */
export function sanitizeFtsQuery(query) {
  return String(query || '')
    .replace(/[^\p{L}\p{N}_\s]/gu, ' ')
    .replace(/\b(AND|OR|NOT|NEAR)\b/g, (m) => m.toLowerCase())
    .replace(/\s+/g, ' ')
    .trim()
}

/** 从 formatHistoryForPrompt 的输出里取最后一条用户消息（行首 `[user…] `）。 */
export function lastUserLine(historyText = '') {
  const lines = String(historyText || '').split('\n')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const m = lines[i].match(/^\[user[^\]]*\]\s*(.*)$/)
    if (m) return m[1]
  }
  return ''
}

function norm(s) {
  return String(s || '').replace(/\s+/g, '').toLowerCase()
}

// FTS 高亮会把 <mark>…</mark> 直接塞进 title/snippet（2026-09-06 干跑实证），进 prompt 就是噪音
const TAG_RE = /<\/?[a-z][^>]*>/gi
// grok 会话残档同步进 ai-memory 后的路径形态（…/sessions/2026-08-31-….md）：流水账，最多放 1 条
const SESSION_RESIDUE_RE = /(^|\/)sessions\//
// 平台骨架页的固定说明句（memory-seed / grok 原生脚手架）。2026-09-06 金丝雀干跑：4 条注入里 3 条是
// 「常驻个人偏好」README、未填的「项目记忆」模板、验收用页——向量腿对泛问句最爱召回这些空壳说明文。
const SCAFFOLD_PHRASE_RE =
  /这里存放你的长期个人偏好|这里放[\s*]*只跟当前工作区有关|这里放[\s*]*不论做什么任务都该知道|换到别的工作区就读不到了|助手每次对话都会读到本文件|automatically managed by Grok's memory system|Add any cross-project preferences here/
const SCAFFOLD_PATH_RE = /(^|\/)preferences\/README\.md$/

/**
 * 这页是不是「还没有真内容的骨架」：说明页 README 恒为骨架；其它页剥掉 frontmatter/标题/引用说明/
 * HTML 注释/占位行/播种自动写入的「- 称呼：」「- 部门：」后**一个字都不剩**才算骨架
 * （与 memory-seed.looksUnseeded 同一判据）。⚠️ 不能用「少于 N 字」：真实偏好常常就是一行
 * 「- 晚上 10 点后不接会议」，按字数判会把最有价值的那类记忆当骨架扔掉（首版就这么写错过）。
 */
export function isScaffoldPage(text, relPath = '') {
  if (SCAFFOLD_PATH_RE.test(String(relPath || ''))) return true
  const raw = String(text || '')
  const body = raw
    .replace(/^---[\s\S]*?---\n?/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^#.*$/gm, '')
    .replace(/^>.*$/gm, '')
    .replace(/^\s*-\s*（还没有记录.*$/gm, '')
    .replace(/^\s*-\s*(称呼|部门)[：:].*$/gm, '')
    .replace(/\s+/g, '')
  return body.length === 0
}

// 词面重排用的停用词：查询里的功能词二元组 / 英文虚词，出现在任何页里都不算相关信号
const STOP_TERMS = new Set([
  '应该', '怎么', '怎样', '如何', '我们', '你们', '之前', '以前', '一下', '什么', '帮我', '可以', '需要',
  '这个', '那个', '请问', '一个', '是不', '不是', '有没', '没有', '关于', '基于', '状态', '然后', '现在',
  '已经', '就是', '还是', '或者', '但是', '因为', '所以', '如果', '时候', '这样', '那样', '不用', '别的',
  '只回', '回答', '告诉', '看看', '看下', '一次', '是几', '的话', '问题', '情况', '确认', '一直', '那么',
  '这么', '不要', '不能', '可能', '还有', '哪些', '哪个', '哪里', '在哪', '多少', '几个', '知道', '觉得',
  'the', 'and', 'for', 'you', 'are', 'with', 'this', 'that', 'bot', 'ok',
])

/** 查询的词面项：ASCII 词（≥2 字符）+ 连续中文的二元组，去停用词，全小写。 */
export function queryTerms(query) {
  const s = String(query || '').toLowerCase()
  const terms = new Set()
  for (const t of s.match(/[a-z0-9][a-z0-9_.\-]+/g) || []) if (t.length >= 2 && !STOP_TERMS.has(t)) terms.add(t)
  for (const run of s.match(/[\u4e00-\u9fff]+/g) || []) {
    for (let i = 0; i + 1 < run.length; i += 1) {
      const bg = run.slice(i, i + 2)
      if (!STOP_TERMS.has(bg)) terms.add(bg)
    }
  }
  return terms
}

export function lexicalScore(terms, text) {
  if (!terms || !terms.size) return 0
  const hay = String(text || '').toLowerCase()
  let n = 0
  for (const t of terms) if (hay.includes(t)) n += 1
  return n
}

/**
 * 词面重排（2026-09-06 第二条真实消息实证）：向量腿对追问句「那关于包材BOM…应该怎么更新」
 * 召回的 5 条里 4 条是工时/时间偏好/launcher 这类「关于用户」的泛页——语义近、词面零交集。
 * 用查询词面项在 title+snippet+正文里的命中数重排：达到门槛的按命中数降序（同分保持向量序），
 * 没达到的丢掉。门槛：查询词面项 ≥6 时要命中 2 项（防「产品」这种单个常见词把泛页救回来），
 * 否则 1 项；没人达到高门槛就退到 1 项；**一条都没命中则原样保持向量顺序**（同义改写场景
 * 不能把语义腿一刀切）。
 */
export function rerankByLexicalOverlap(hits, query) {
  const list = Array.isArray(hits) ? hits : []
  const terms = queryTerms(query)
  if (!terms.size || list.length < 2) return list
  const scored = list.map((h, i) => ({
    h,
    i,
    score: lexicalScore(terms, `${h?.title || ''} ${h?.snippet || ''} ${h?.scoreText || ''}`),
  }))
  const best = Math.max(...scored.map((x) => x.score))
  if (best === 0) return list
  const minScore = terms.size >= 6 && best >= 2 ? 2 : 1
  return scored
    .filter((x) => x.score >= minScore)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.h)
}

/**
 * 挑选注入项：先按查询词面重排（见 rerankByLexicalOverlap），再去重（id/path/同文），
 * 已经出现在近期历史里的不重复注入，按条数与字数双上限截断。
 */
export function selectRecallItems(
  hits,
  { maxItems = 5, maxChars = 1200, historyText = '', snippetChars = 200, scrub = scrubSecrets, maxSessionItems = 1, query = '' } = {},
) {
  const items = []
  const seenKey = new Set()
  const seenText = new Set()
  const hist = norm(historyText)
  let used = 0
  let sessionUsed = 0
  const candidates = (Array.isArray(hits) ? hits : []).filter((h) => h && typeof h === 'object')
  for (const h of rerankByLexicalOverlap(candidates, query)) {
    if (items.length >= maxItems) break
    if (h.scaffold || SCAFFOLD_PATH_RE.test(String(h.path || ''))) continue
    const title = String(scrub(String(h.title || '')) || '').replace(TAG_RE, '').replace(/\s+/g, ' ').trim().slice(0, 60)
    let snippet = String(scrub(String(h.snippet || h.excerpt || h.text || '')) || '')
      .replace(TAG_RE, '')
      .replace(/---\s*(?:tier|title|tags|h_seeded)\s*:[^-]*---/g, ' ')
      .replace(/(^|\s)#{1,6}\s+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!title && !snippet) continue
    if (SCAFFOLD_PHRASE_RE.test(snippet) || SCAFFOLD_PHRASE_RE.test(title)) continue
    const isSession = SESSION_RESIDUE_RE.test(String(h.path || ''))
    if (isSession && sessionUsed >= maxSessionItems) continue
    const key = String(h.id || h.path || `${title}|${snippet.slice(0, 40)}`)
    if (seenKey.has(key)) continue
    const core = norm(snippet).slice(0, 40)
    if (core && seenText.has(core)) continue
    // 近期历史里已有这段话（同一件事刚聊过）→ 不重复注入
    if (core.length >= 12 && hist.includes(core)) continue
    if (snippet.length > snippetChars) snippet = `${snippet.slice(0, snippetChars)}…`
    const line = `- 《${title || '未命名'}》：${snippet}`
    if (used + line.length > maxChars) {
      // 预算不够整条：还能塞 ≥40 字就截，否则停
      const room = maxChars - used
      if (room < 60) break
      snippet = `${snippet.slice(0, Math.max(0, room - (title.length + 12)))}…`
    }
    const finalLine = `- 《${title || '未命名'}》：${snippet}`
    items.push({ title: title || '未命名', snippet, path: h.path || null, rank: typeof h.rank === 'number' ? h.rank : null, line: finalLine })
    if (isSession) sessionUsed++
    seenKey.add(key)
    if (core) seenText.add(core)
    used += finalLine.length + 1
    if (used >= maxChars) break
  }
  return items
}

/** 渲染成 prompt 块；无项返回空串（调用方据此不注入）。 */
export function renderRecallBlock(items) {
  if (!Array.isArray(items) || !items.length) return ''
  return [RECALL_HEADER, ...items.map((it) => it.line), RECALL_FOOTER].join('\n')
}

/**
 * 真检索：只读该租户自己的实例；任何失败都返回 {hits: [], error}，不抛。
 * 超时用 Promise.race——mcpCall 自带 timeoutMs 但那是 20s 量级，注入等不了那么久。
 */
export async function fetchRecallHits({
  uid,
  query,
  limit = 8,
  timeoutMs = 800,
  memoryRoot = MEMORY_ROOT,
  mcp = mcpCall,
  loadCreds = loadInstanceCreds,
} = {}) {
  const safeQuery = sanitizeFtsQuery(query)
  if (!uid || !safeQuery) return { hits: [], error: 'no-query' }
  let creds
  try {
    creds = await loadCreds(uid, memoryRoot)
  } catch (e) {
    return { hits: [], error: `creds: ${String(e?.message || e).slice(0, 80)}` }
  }
  if (!Number.isFinite(creds?.port) || !creds?.token) return { hits: [], error: 'no-instance' }
  const scopes = [
    { workspace: MEMORY_WORKSPACE, project: MEMORY_PROJECT },
    { workspace: MEMORY_WORKSPACE, project: GLOBAL_PROJECT },
  ]
  let timer = null
  // ⚠️ 这个定时器不能 unref：mcp 永不返回时它是唯一能让 race 收口的东西，
  // unref 掉事件循环会直接排空（node:test 里表现为「Promise still pending」）。
  // 最长 timeoutMs（默认 800ms），finally 里必清。
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('recall timeout')), Math.max(50, timeoutMs))
  })
  try {
    const raw = await Promise.race([mcp(creds, 'memory_query', { query: safeQuery, limit, scopes }, { timeoutMs }), timeout])
    const q = unwrapLoose(raw)
    const hits = Array.isArray(q?.hits) ? q.hits : []
    return { hits, error: null }
  } catch (e) {
    return { hits: [], error: String(e?.message || e).slice(0, 100) }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 项目目录清单：`<memoryRoot>/<uid>/wiki/<ws>/<proj>/`，按 main → _global → 其它排序
 * （名字取各目录 `_meta.md` 的 `project:` 行；没有 _meta 的排最后）。只读，失败返回 []。
 */
export async function listProjectDirs(uid, memoryRoot = MEMORY_ROOT) {
  const wiki = path.join(memoryRoot, uid, 'wiki')
  const out = []
  let wsEntries = []
  try {
    wsEntries = await fsp.readdir(wiki, { withFileTypes: true })
  } catch {
    return out
  }
  for (const ws of wsEntries) {
    if (!ws.isDirectory()) continue
    let projEntries = []
    try {
      projEntries = await fsp.readdir(path.join(wiki, ws.name), { withFileTypes: true })
    } catch {
      continue
    }
    for (const pj of projEntries) {
      if (!pj.isDirectory()) continue
      const dir = path.join(wiki, ws.name, pj.name)
      let project = null
      try {
        const meta = await fsp.readFile(path.join(dir, '_meta.md'), 'utf8')
        const m = /^\s*project:\s*(.+)$/m.exec(meta)
        if (m) project = m[1].trim()
      } catch {
        /* 没有 _meta：排最后 */
      }
      out.push({ dir, project })
    }
  }
  const order = (p) => (p === MEMORY_PROJECT ? 0 : p === GLOBAL_PROJECT ? 1 : 2)
  return out.sort((a, b) => order(a.project) - order(b.project))
}

/** 从页面正文提炼 title（frontmatter title: > 首个 H1 > 文件名）与 snippet（去 frontmatter/H1/markdown 符号后的正文开头）。 */
export function pageExcerpt(text, relPath, { snippetChars = 200 } = {}) {
  const raw = String(text || '')
  let body = raw
  let fmTitle = null
  // 有的页带两段 frontmatter（重写时又叠了一层，真机实锤），逐段剥到没有为止
  for (let guard = 0; guard < 3; guard++) {
    const fm = /^\s*---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(body)
    if (!fm) break
    body = body.slice(fm[0].length)
    const t = /^\s*title:\s*(.+)$/m.exec(fm[1])
    if (t && !fmTitle) fmTitle = t[1].trim().replace(/^["']|["']$/g, '')
  }
  const h1 = /^#\s+(.+)$/m.exec(body)
  const title = String(fmTitle || (h1 ? h1[1] : '') || path.basename(String(relPath || ''), '.md'))
    .trim()
    .slice(0, 60)
  // 摘录只要真内容：种子页填了内容后，开头仍是模板说明（引用块 + HTML 注释 + 二级标题），
  // 按「页首 200 字」取会永远取到模板句（2026-09-06 金丝雀干跑实证）。所以先剥掉
  // HTML 注释、引用说明行、所有标题行、模板句行，再取开头。
  const cleaned = body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^\s*>.*$/gm, ' ')
    .replace(/^\s*#{1,6}\s+.*$/gm, ' ')
    .split('\n')
    .filter((line) => !SCAFFOLD_PHRASE_RE.test(line))
    .join(' ')
    .replace(/^\s*[-*+]\s+/gm, ' ')
    .replace(/[`*_>#|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // body：正文前 2000 字，只给词面重排打分用，不进 prompt
  return { title, snippet: cleaned.slice(0, snippetChars * 2), body: cleaned.slice(0, 2000) }
}

/**
 * 给「只有 path 没有 title/snippet」的命中从盘上补正文（返回新数组新对象，不改输入）。
 *
 * 2026-09-06 干跑实证：ai-memory 混合检索里**只有 FTS 腿命中才带 title/snippet**；中文整句
 * 查询 FTS 基本不中（unicode61 把连续中文压成一个 token，memory-mirror 文件头同一个坑），
 * 于是向量腿命中全是空壳——而向量腿恰恰是中文语义召回唯一可靠的腿。不补的话
 * 「我之前设置的工时日报提醒是几点」8 条命中全被丢，注入为零。
 *
 * 会话残档页（…/sessions/…）不补：页头是流水账不是命中段落，补了只会稀释相关性；
 * 它们只在 FTS 真命中（自带 snippet）时才可能被注入。路径含 `..` 一律拒绝。
 */
export async function hydrateHits(
  hits,
  { uid, memoryRoot = MEMORY_ROOT, snippetChars = 200, maxReads = 8, readFile = (p) => fsp.readFile(p, 'utf8'), projectDirs } = {},
) {
  const list = Array.isArray(hits) ? hits : []
  const need = list.filter(
    (h) =>
      h &&
      h.path &&
      !String(h.title || '').trim() &&
      !String(h.snippet || '').trim() &&
      !SESSION_RESIDUE_RE.test(String(h.path)) &&
      !String(h.path).includes('..'),
  )
  if (!need.length || !uid) return list
  const dirs = projectDirs || (await listProjectDirs(uid, memoryRoot))
  if (!dirs.length) return list
  const hydrated = new Map()
  await Promise.all(
    need.slice(0, maxReads).map(async (h) => {
      const rel = String(h.path).replace(/^\/+/, '')
      for (const { dir } of dirs) {
        try {
          const text = await readFile(path.join(dir, rel))
          if (isScaffoldPage(text, rel)) {
            hydrated.set(h, { ...h, scaffold: true })
            return
          }
          const ex = pageExcerpt(text, rel, { snippetChars })
          hydrated.set(h, { ...h, title: ex.title, snippet: ex.snippet, scoreText: ex.body, hydrated: true })
          return
        } catch {
          /* 下一个项目目录 */
        }
      }
    }),
  )
  return list.map((h) => hydrated.get(h) || h)
}

// ai-memory 的 MCP 返回有时是 {content:[{type:'text',text:'<json>'}]}，有时已是对象；
// 复用 memory-health.unwrapMcp 的语义但不依赖其导出形状变化。
function unwrapLoose(raw) {
  if (!raw) return null
  if (raw.hits) return raw
  const content = raw.content || raw.result?.content
  if (Array.isArray(content)) {
    const text = content.find((c) => c?.type === 'text')?.text
    if (text) {
      try {
        return JSON.parse(text)
      } catch {
        return null
      }
    }
  }
  if (raw.result?.hits) return raw.result
  return null
}

/**
 * 编排：门 → query → 检索 → 挑选 → 渲染。返回 {text, items, reason, query, ms}。
 * text 为空串就是「不注入」。永不抛。
 */
export async function recallForTask({
  uid,
  kind,
  chatType,
  text,
  historyText = '',
  taskMode = null,
  env = process.env,
  log = () => {},
  deps = {},
} = {}) {
  const cfg = recallConfig(env)
  const gate = shouldRecall({ uid, kind, chatType }, cfg)
  if (!gate.ok) return { text: '', items: 0, reason: gate.reason, query: '', ms: 0 }
  const started = Date.now()
  const mode = taskMode?.mode === 'short' ? 'short' : 'full'
  const budget = cfg[mode]
  const query = buildRecallQuery({ text, previousUserText: lastUserLine(historyText), minChars: cfg.minQueryChars })
  if (!query) return { text: '', items: 0, reason: 'empty-query', query, ms: 0 }
  const { hits, error } = await fetchRecallHits({
    uid,
    query,
    limit: cfg.queryLimit,
    timeoutMs: cfg.timeoutMs,
    memoryRoot: deps.memoryRoot,
    mcp: deps.mcp,
    loadCreds: deps.loadCreds,
  })
  if (error) {
    const ms = Date.now() - started
    log('memory recall skip', `uid=${uid}`, `reason=${error}`, `ms=${ms}`)
    return { text: '', items: 0, reason: `fetch:${error}`, query, ms }
  }
  const hydrated = await hydrateHits(hits, {
    uid,
    memoryRoot: deps.memoryRoot,
    snippetChars: cfg.snippetChars,
    readFile: deps.readFile,
    projectDirs: deps.projectDirs,
  })
  const hydratedCount = hydrated.filter((h) => h?.hydrated).length
  const ms = Date.now() - started
  const items = selectRecallItems(hydrated, {
    maxItems: budget.maxItems,
    maxChars: budget.maxChars,
    historyText,
    snippetChars: cfg.snippetChars,
    scrub: deps.scrub || scrubSecrets,
    query,
  })
  if (!items.length) {
    log('memory recall none', `uid=${uid}`, `hits=${hits.length}`, `hydrated=${hydratedCount}`, `mode=${mode}`, `ms=${ms}`)
    return { text: '', items: 0, reason: hits.length ? 'all-deduped' : 'no-hits', query, ms }
  }
  const block = renderRecallBlock(items)
  log('memory recall inject', `uid=${uid}`, `mode=${mode}`, `items=${items.length}`, `chars=${block.length}`, `hits=${hits.length}`, `hydrated=${hydratedCount}`, `ms=${ms}`)
  return { text: block, items: items.length, reason: 'ok', query, ms }
}
