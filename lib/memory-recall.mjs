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
    timeoutMs: intEnv(env, 'H_MEMORY_RECALL_TIMEOUT_MS', 800),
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
 * 检索词：用户原话去掉 @ 提及与 URL；太短（「继续」「好的」）时拼上上一条用户消息，
 * 否则查不出东西。上限 200 字，防止整篇文档当 query。
 */
export function buildRecallQuery({ text, previousUserText = '', minChars = 8 } = {}) {
  const clean = (s) =>
    String(s || '')
      .replace(/<at[^>]*>.*?<\/at>/g, ' ')
      .replace(/@\S+/g, ' ')
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  let q = clean(text)
  const prev = clean(previousUserText)
  if (q.length < minChars && prev) q = `${prev} ${q}`.trim()
  return q.slice(0, 200)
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

/**
 * 挑选注入项：按返回顺序（ai-memory 已排好），去重（id/path/同文），
 * 已经出现在近期历史里的不重复注入，按条数与字数双上限截断。
 */
export function selectRecallItems(
  hits,
  { maxItems = 5, maxChars = 1200, historyText = '', snippetChars = 200, scrub = scrubSecrets } = {},
) {
  const items = []
  const seenKey = new Set()
  const seenText = new Set()
  const hist = norm(historyText)
  let used = 0
  for (const h of Array.isArray(hits) ? hits : []) {
    if (items.length >= maxItems) break
    if (!h || typeof h !== 'object') continue
    const title = String(scrub(String(h.title || '')) || '').replace(/\s+/g, ' ').trim().slice(0, 60)
    let snippet = String(scrub(String(h.snippet || h.excerpt || h.text || '')) || '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!title && !snippet) continue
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
  if (!uid || !query) return { hits: [], error: 'no-query' }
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
    const raw = await Promise.race([mcp(creds, 'memory_query', { query, limit, scopes }, { timeoutMs }), timeout])
    const q = unwrapLoose(raw)
    const hits = Array.isArray(q?.hits) ? q.hits : []
    return { hits, error: null }
  } catch (e) {
    return { hits: [], error: String(e?.message || e).slice(0, 100) }
  } finally {
    if (timer) clearTimeout(timer)
  }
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
  const ms = Date.now() - started
  if (error) {
    log('memory recall skip', `uid=${uid}`, `reason=${error}`, `ms=${ms}`)
    return { text: '', items: 0, reason: `fetch:${error}`, query, ms }
  }
  const items = selectRecallItems(hits, {
    maxItems: budget.maxItems,
    maxChars: budget.maxChars,
    historyText,
    snippetChars: cfg.snippetChars,
    scrub: deps.scrub || scrubSecrets,
  })
  if (!items.length) {
    log('memory recall none', `uid=${uid}`, `hits=${hits.length}`, `mode=${mode}`, `ms=${ms}`)
    return { text: '', items: 0, reason: hits.length ? 'all-deduped' : 'no-hits', query, ms }
  }
  const block = renderRecallBlock(items)
  log('memory recall inject', `uid=${uid}`, `mode=${mode}`, `items=${items.length}`, `chars=${block.length}`, `hits=${hits.length}`, `ms=${ms}`)
  return { text: block, items: items.length, reason: 'ok', query, ms }
}
