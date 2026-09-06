/**
 * H-D3 · 双真源冲突检测 + 用户仲裁（SOUL.md vs ai-memory 常驻记忆）。
 *
 * 背景：P25 把归属分了工（SOUL=人格/协作风格，记忆=常驻偏好），但用户仍可能
 * 把同一件事写进两处且说法不一致——bot 面对矛盾只能按教法「摆两出处请确认」，
 * 每次对话都要现场仲裁一遍。本模块把仲裁前移到后台：
 *
 *   检测（pushMirror 时）：SOUL 用户正文 vs 候选记忆页（_global 全部 +
 *     preferences/ 页）→ LLM 找「同一件事两边说法不一致」→ 机器校验 →
 *     conflict-state.json → 随 mirror 推控制面 → 用户后台出仲裁卡。
 *   判决（memory-ops 队列下发）：用户选「以记忆为准 / 以 SOUL 为准 /
 *     不是冲突」→ 输家载体上把旧说法替换成赢家版本；输家原文存进
 *     resolution.superseded（审计可查，不物理删）。
 *
 * 设计红线：
 * - LLM 输出是系统边界输入：excerpt 必须逐字存在于源文本且**恰好出现一次**
 *   （唯一性是后续替换安全的前提），memoryPath 必须在候选集合里；任一不过
 *   整条丢弃并记日志。
 * - 故障不得伪装成「无冲突」：LLM 调用失败 / 返回非法 JSON → lastError 记录、
 *   既有结论原样保留，mirror 里 scanOk=false，后台显示「检测暂不可用」。
 * - 判决乐观锁：excerpt 在当前内容里找不到（用户已手改）→ 拒绝执行、
 *   删该冲突让下轮重扫，绝不盲替换。
 * - 三引擎通用：挂在 pushMirror（grok/kimi/omp 都走），无引擎分支。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { soulTemplateLines, writeProfile } from './profile-files.mjs'
import { stripManagedBlocks } from './profile-topology.mjs'
import { scrubSecrets } from './memory-digest.mjs'

const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const LLM_URL = process.env.H_MEMORY_LLM_URL || 'http://127.0.0.1:18241/v1'
const LLM_MODEL = process.env.H_MEMORY_LLM_MODEL || 'proxy'

const MIN_EXCERPT_CHARS = 6
const MAX_SOUL_CHARS = 4_000
const MAX_PAGE_CHARS = 2_000
const MAX_TOTAL_CHARS = 12_000

/**
 * 进程内计数（2026-09-06，评估文档 §3.6「记忆生效仪表」）。bridge 把它原样挂进
 * /health.memory.conflict。只有数字没有 uid。重启归零。
 */
export const conflictStats = {
  llmCalls: 0, // 真打了 LLM 的次数（指纹门控命中不算）
  llmOk: 0, // 拿到可用数组
  llmFail: 0, // HTTP 失败 / 输出里抠不出数组 → 当「未知」不当「无冲突」
  salvaged: 0, // 输出不干净（围栏/散文/漏逗号）但抢救成功
  itemsAccepted: 0, // 过了 excerpt 白名单校验的冲突项
  itemsRejected: 0, // 被丢弃的项（编造/不唯一/形状不对）
}
const MAX_RESOLVED_KEPT = 10

/** 判决时源文本已变化（用户手改过）——调用方据此区分「可重试」与「需重扫」。 */
export class ExcerptGoneError extends Error {
  constructor(msg) {
    super(msg)
    this.name = 'ExcerptGoneError'
    this.excerptGone = true
  }
}

function statePath(uid) {
  return path.join(MEMORY_ROOT, uid, 'conflict-state.json')
}

export async function loadConflictState(uid) {
  try {
    const st = JSON.parse(await fs.readFile(statePath(uid), 'utf8'))
    if (!st.conflicts) st.conflicts = {}
    if (!Array.isArray(st.resolved)) st.resolved = []
    return st
  } catch {
    return { version: 1, lastScanHash: '', lastScanAt: null, lastOkScanAt: null, lastError: null, conflicts: {}, resolved: [] }
  }
}

async function saveConflictState(uid, st) {
  const fp = statePath(uid)
  await fs.mkdir(path.dirname(fp), { recursive: true })
  const tmp = `${fp}.tmp-${process.pid}`
  await fs.writeFile(tmp, JSON.stringify(st, null, 1), { mode: 0o600 })
  await fs.rename(tmp, fp)
}

/**
 * SOUL 的两个视图：raw = 磁盘原文（替换/唯一性校验的对象）；
 * effective = 剥平台托管块 + 剥三代模板样板行后的用户正文（LLM 只看这个）。
 * 未改模板的用户 effective≈空 → 直接短路，零 LLM 调用（多数租户的常态路径）。
 */
export async function readSoulForConflict(uid) {
  let raw = ''
  try {
    raw = await fs.readFile(path.join(USERS_ROOT, uid, 'SOUL.md'), 'utf8')
  } catch {
    return { raw: '', effective: '' }
  }
  const templateLines = soulTemplateLines()
  const effective = stripManagedBlocks(raw)
    .split('\n')
    .filter((line) => {
      const t = line.trim()
      return t && !templateLines.has(t)
    })
    .join('\n')
  return { raw, effective: effective.slice(0, MAX_SOUL_CHARS) }
}

/** 候选记忆页：_global 全部 + 各项目 preferences/ 下的页（mirror.pages 形状）。 */
export function pickConflictCandidates(pages) {
  return (Array.isArray(pages) ? pages : []).filter(
    (p) => p && (p.project === '_global' || String(p.path || '').startsWith('preferences/')),
  )
}

function pageKeyOf(p) {
  return `${p.workspace || 'default'}/${p.project || 'main'}/${p.path}`
}

function conflictId(soulExcerpt, pageKey, memoryExcerpt) {
  return crypto
    .createHash('sha256')
    .update(`${soulExcerpt}\0${pageKey}\0${memoryExcerpt}`)
    .digest('hex')
    .slice(0, 12)
}

function occursExactlyOnce(haystack, needle) {
  const i = haystack.indexOf(needle)
  return i !== -1 && haystack.indexOf(needle, i + 1) === -1
}

const DETECT_PROMPT = `对比下面「SOUL 文件」（用户写的人格与偏好档案）与「长期记忆页」的内容，找出**同一件事在两边说法不一致**的地方。

只认这两类冲突：
1. 同一偏好/约定/习惯，两边的数值、时间、范围或结论不同
2. 同一事实，两边表述矛盾

不算冲突：一边有另一边没有（那是补充不是冲突）；泛泛的风格描述 vs 具体数值；示例、模板、占位、说明性文字。

输出 JSON 数组（没有冲突输出 []），每项：
{"topic":"一句话说清是哪件事","soul":"SOUL 文件里的那句原文（逐字复制整行）","memory":"记忆页里的那句原文（逐字复制整行）","page":"该记忆页的 PAGE 标签值（逐字复制）"}

硬要求：soul 与 memory 必须逐字复制原文，不得改写、翻译或截断到半句；page 必须逐字复制某个 PAGE 标签。只输出 JSON，不要解释。所有项放在同一个 JSON 数组里，项与项之间用英文逗号分隔；不要用 Markdown 代码块，数组前后不要加任何文字。

`

function buildDetectInput(effective, candidates, log) {
  let total = 0
  const kept = []
  const sorted = [...candidates].sort((a, b) => ((a.updatedAt || '') < (b.updatedAt || '') ? 1 : -1))
  for (const p of sorted) {
    const body = String(p.content || '').slice(0, MAX_PAGE_CHARS)
    if (total + body.length > MAX_TOTAL_CHARS) {
      log('memory conflict input cap', `dropped=${pageKeyOf(p)}`)
      continue
    }
    total += body.length
    kept.push({ page: p, body })
  }
  const parts = [`SOUL 文件：\n<<<SOUL\n${effective}\nSOUL>>>\n`]
  for (const { page, body } of kept) {
    parts.push(`长期记忆页 PAGE=${pageKeyOf(page)}\n<<<PAGE\n${body}\nPAGE>>>\n`)
  }
  return { input: parts.join('\n'), kept }
}

/** 从 s[open]（'[' 或 '{'）起找配平的闭合下标；字符串感知（含转义）。找不到返回 -1。 */
function matchClose(s, open) {
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = open; i < s.length; i++) {
    const ch = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '[' || ch === '{') depth++
    else if (ch === ']' || ch === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function parseArrayOrUndefined(s) {
  try {
    const v = JSON.parse(s)
    return Array.isArray(v) ? v : undefined
  } catch {
    return undefined
  }
}

/**
 * 从 LLM 回复里抠出 JSON 数组（2026-09-06）。上线后 7 天普查：检测调用失败 156 次，
 * 全是 `JSON.parse` 直接炸（"Expected ',' or ']' after array element"）——小模型会在
 * 数组外包一句话、项与项之间漏逗号、或整段套代码块。这里分三级：
 *   1. 整段就是数组 → 直接用
 *   2. 剥围栏；再从第一个 '[' 起字符串感知地配平到 ']'，中间那段当数组（吃掉前后散文）
 *   3. 数组区里逐个抠平衡的 {…} 各自解析（吃掉漏逗号、尾逗号、个别坏项）
 * 三级都拿不到东西才抛错——调用方按 null（未知）处理，**绝不能当「无冲突」**。
 * 返回 { items, salvaged }：salvaged=true 表示走了 2/3 级（进日志与仪表，好知道模型多不听话）。
 * 抢救出来的项照样要过下游的 excerpt 白名单校验，编造的进不了结论。
 */
export function extractJsonArray(raw) {
  const text = String(raw || '').trim()
  const direct = parseArrayOrUndefined(text)
  if (direct) return { items: direct, salvaged: false }

  const unfenced = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
  const fenced = parseArrayOrUndefined(unfenced)
  if (fenced) return { items: fenced, salvaged: true }

  // 散文里自己可能就带方括号（"说明：[见下]"），所以每个 '[' 都当候选起点试一遍
  let start = unfenced.indexOf('[')
  if (start === -1) throw new Error('no json array in llm output')
  while (start !== -1) {
    const end = matchClose(unfenced, start)
    const region = end === -1 ? unfenced.slice(start) : unfenced.slice(start, end + 1)
    const sliced = end === -1 ? undefined : parseArrayOrUndefined(region)
    if (sliced) return { items: sliced, salvaged: true }
    const items = salvageObjects(region)
    if (items.length) return { items, salvaged: true }
    start = unfenced.indexOf('[', start + 1)
  }
  throw new Error('json array unparseable')
}

/** 第 3 级：在一段文本里逐个抠配平的 {…} 各自 JSON.parse；坏的丢掉，好的保留。 */
function salvageObjects(region) {
  const items = []
  let i = region.indexOf('{')
  while (i !== -1) {
    const j = matchClose(region, i)
    if (j === -1) break
    try {
      const v = JSON.parse(region.slice(i, j + 1))
      if (v && typeof v === 'object' && !Array.isArray(v)) items.push(v)
    } catch {
      // 单项坏了就丢这一项，别连累其它项
    }
    i = region.indexOf('{', j + 1)
  }
  return items
}

/**
 * 让 LLM 找冲突。返回语义（memory-capture 同款纪律）：
 *   Array → 正常应答（可能为空数组=无冲突）
 *   null  → 调用失败/非法输出，**不可当「无冲突」用**
 */
async function llmDetect(input, { log = () => {}, fetchImpl = fetch } = {}) {
  let out = ''
  conflictStats.llmCalls++
  try {
    const res = await fetchImpl(`${LLM_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [{ role: 'user', content: DETECT_PROMPT + input }],
        max_tokens: 900,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(45_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const d = await res.json()
    out = String(d?.choices?.[0]?.message?.content || '').trim()
    const { items, salvaged } = extractJsonArray(out)
    if (salvaged) {
      conflictStats.salvaged++
      log('memory conflict llm salvaged', `items=${items.length}`, `head=${JSON.stringify(scrubSecrets(out.slice(0, 80)))}`)
    }
    conflictStats.llmOk++
    return items
  } catch (err) {
    conflictStats.llmFail++
    // 失败样本头部（脱敏 80 字）一起进日志：此前只记错误信息，7 天 156 次
    // 「Expected ',' or ']'」却没人知道模型到底吐了什么形状。
    const head = out ? ` head=${JSON.stringify(scrubSecrets(out.slice(0, 80)))}` : ''
    log('memory conflict llm fail', String(err.message || err).slice(0, 120) + head)
    return null
  }
}

/**
 * 跑一轮检测并落盘 state。指纹门控：SOUL 有效正文 + 候选页内容没变就直接
 * 返回缓存结论（这是绝大多数调用走的免费路径——检测挂在 pushMirror 高频点上，
 * 全靠这道门控才敢挂）。
 *
 * @param {string} uid
 * @param {{pages:Array, log?:Function, fetchImpl?:Function}} o  pages=mirror.pages
 */
export async function detectMemoryConflicts(uid, { pages, log = () => {}, fetchImpl } = {}) {
  const state = await loadConflictState(uid)
  const { raw, effective } = await readSoulForConflict(uid)
  const candidates = pickConflictCandidates(pages)

  // 无可比对象（SOUL 没写正文 / 没有偏好类记忆页）→ 冲突必然不存在。
  // open/dismissed 全清（对象没了结论也该没），这条也是 Mini 灰度与
  // 未改模板租户的常态路径——不碰 LLM。
  // 幂等时不写盘也不动时间戳：lastScanAt 会进 mirror，抖一下就废掉 mirror 去重。
  if (!effective.trim() || !candidates.length) {
    const alreadyEmpty =
      state.lastScanHash === 'empty' && !Object.keys(state.conflicts).length && !state.lastError
    if (alreadyEmpty) return state
    state.conflicts = {}
    state.lastError = null
    state.lastScanHash = 'empty'
    state.lastScanAt = new Date().toISOString()
    state.lastOkScanAt = state.lastScanAt
    await saveConflictState(uid, state)
    return state
  }

  const fingerprint = crypto
    .createHash('sha256')
    .update(effective)
    .update('\0')
    .update(candidates.map((p) => `${pageKeyOf(p)}\0${p.content || ''}`).join('\0'))
    .digest('hex')
    .slice(0, 16)
  if (fingerprint === state.lastScanHash && !state.lastError) return state
  // 失败退避：LLM 挂掉时若每次 pushMirror 都重试，任务收尾要陪着等 45s 超时。
  // 10 分钟窗口内不再打（lastError 会持续暴露在 mirror 里，不是静默）。
  if (
    state.lastError &&
    state.lastScanAt &&
    Date.now() - Date.parse(state.lastScanAt) < Number(process.env.H_CONFLICT_RETRY_MS || 10 * 60 * 1000)
  ) {
    return state
  }

  const { input, kept } = buildDetectInput(effective, candidates, log)
  const items = await llmDetect(input, { log, fetchImpl })
  state.lastScanAt = new Date().toISOString()

  if (items === null) {
    // 故障不得伪装成「无冲突」：既有结论原样保留，只记失败。
    state.lastError = `检测调用失败（${state.lastScanAt}）`
    await saveConflictState(uid, state)
    return state
  }

  const byKey = new Map(kept.map(({ page }) => [pageKeyOf(page), page]))
  const next = {}
  for (const it of items) {
    const soulExcerpt = String(it?.soul || '').trim()
    const memoryExcerpt = String(it?.memory || '').trim()
    const pageKey = String(it?.page || '').trim()
    const topic = String(it?.topic || '').trim().slice(0, 80)
    const page = byKey.get(pageKey)
    // LLM 散文=边界输入：逐条白名单校验，任何一条不过整项丢弃。
    if (!page || soulExcerpt.length < MIN_EXCERPT_CHARS || memoryExcerpt.length < MIN_EXCERPT_CHARS) {
      conflictStats.itemsRejected++
      log('memory conflict item rejected', uid, 'shape', pageKey.slice(0, 60))
      continue
    }
    // 唯一性 = 后续替换安全的前提。SOUL 对磁盘原文验（样板区可能藏同文行），
    // 记忆对该页 content 验。
    if (!occursExactlyOnce(raw, soulExcerpt) || !occursExactlyOnce(String(page.content || ''), memoryExcerpt)) {
      conflictStats.itemsRejected++
      log('memory conflict item rejected', uid, 'not-unique', topic.slice(0, 40))
      continue
    }
    conflictStats.itemsAccepted++
    const id = conflictId(soulExcerpt, pageKey, memoryExcerpt)
    const prev = state.conflicts[id]
    next[id] =
      prev && (prev.status === 'dismissed' || prev.status === 'open')
        ? prev // 同 id：open 保留首见时间，dismissed 不复活（用户说过不是冲突）
        : {
            id,
            topic,
            soul: { excerpt: soulExcerpt },
            memory: {
              excerpt: memoryExcerpt,
              path: page.path,
              workspace: page.workspace || 'default',
              project: page.project || 'main',
              updatedAt: page.updatedAt || null,
            },
            detectedAt: new Date().toISOString(),
            status: 'open',
          }
  }
  // 本轮没检出的 open/dismissed 一律丢：内容变了 id 必变，旧结论已无对象。
  state.conflicts = next
  state.lastError = null
  state.lastScanHash = fingerprint
  state.lastOkScanAt = state.lastScanAt
  await saveConflictState(uid, state)
  const openCount = Object.values(next).filter((c) => c.status === 'open').length
  if (openCount) log('memory conflict detected', uid, `open=${openCount}`)
  return state
}

/** 推给控制面的展示块（excerpt 过 scrub；state 原文留在执行面）。 */
export function conflictsForMirror(state) {
  const open = []
  let dismissed = 0
  for (const c of Object.values(state.conflicts || {})) {
    if (c.status === 'dismissed') {
      dismissed += 1
      continue
    }
    if (c.status !== 'open') continue
    open.push({
      id: c.id,
      topic: scrubSecrets(c.topic || ''),
      soul: { excerpt: scrubSecrets(c.soul?.excerpt || '') },
      memory: {
        excerpt: scrubSecrets(c.memory?.excerpt || ''),
        path: c.memory?.path || '',
        project: c.memory?.project || 'main',
        updatedAt: c.memory?.updatedAt || null,
      },
      detectedAt: c.detectedAt,
    })
  }
  return {
    scanOk: !state.lastError,
    lastScanAt: state.lastScanAt || null,
    lastOkScanAt: state.lastOkScanAt || null,
    error: state.lastError || null,
    open,
    dismissed,
    resolved: (state.resolved || []).slice(0, MAX_RESOLVED_KEPT).map((r) => ({
      id: r.id,
      topic: scrubSecrets(r.topic || ''),
      choice: r.resolution?.choice || '',
      decidedAt: r.resolution?.decidedAt || null,
    })),
  }
}

/**
 * 执行用户判决。改「记忆页」这条腿通过注入的 patchPage 回调完成
 * （实现在 memory-mirror.mjs——它持有 edit 基建：lifecycle/防回环记账/MCP），
 * 本函数负责 SOUL 腿、乐观锁与 state 记账。
 *
 * @param {string} uid
 * @param {{conflictId:string, choice:'memory'|'soul'|'dismiss'|'custom', custom?:string}} o
 * @param {{patchPage:Function, log?:Function}} deps
 *        patchPage({path,workspace,project,oldExcerpt,newText}) → Promise
 */
export async function resolveConflict(uid, { conflictId: cid, choice, custom }, { patchPage, log = () => {} }) {
  const state = await loadConflictState(uid)
  const c = state.conflicts?.[String(cid)]
  if (!c || c.status !== 'open') {
    throw new Error('该冲突已不存在或已处理（内容可能已变化，稍后会重新检测）')
  }

  if (choice === 'dismiss') {
    c.status = 'dismissed'
    c.resolution = { choice: 'dismiss', decidedAt: new Date().toISOString() }
    await saveConflictState(uid, state)
    log('memory conflict dismissed', uid, c.id)
    return { ok: true, choice }
  }

  const customText = String(custom || '').trim()
  const winnerText =
    choice === 'memory' ? c.memory.excerpt : choice === 'soul' ? c.soul.excerpt : choice === 'custom' ? customText : ''
  if (!winnerText) throw new Error('bad choice')

  const superseded = {}
  try {
    // 输家载体替换为赢家版本；custom 两边都换。顺序 SOUL 先、记忆后：
    // SOUL 腿失败（乐观锁）时记忆还没动，无半成品。
    if (choice === 'memory' || choice === 'custom') {
      await patchSoul(uid, c.soul.excerpt, winnerText)
      superseded.soul = c.soul.excerpt
    }
    if (choice === 'soul' || choice === 'custom') {
      await patchPage({
        path: c.memory.path,
        workspace: c.memory.workspace || 'default',
        project: c.memory.project || 'main',
        oldExcerpt: c.memory.excerpt,
        newText: winnerText,
      })
      superseded.memory = c.memory.excerpt
    }
  } catch (err) {
    if (err?.excerptGone) {
      // 源文本已被用户手改——这份冲突快照作废，删掉让下轮重扫。
      delete state.conflicts[c.id]
      state.lastScanHash = '' // 强制下轮重扫
      await saveConflictState(uid, state)
    }
    throw err
  }

  c.status = 'resolved'
  c.resolution = { choice, decidedAt: new Date().toISOString(), superseded }
  if (choice === 'custom') c.resolution.custom = customText.slice(0, 500)
  state.resolved = [c, ...(state.resolved || [])].slice(0, MAX_RESOLVED_KEPT)
  delete state.conflicts[c.id]
  state.lastScanHash = '' // 内容已变，下轮重扫确认冲突消失
  await saveConflictState(uid, state)
  log('memory conflict resolved', uid, c.id, choice)
  return { ok: true, choice }
}

/** SOUL 腿：磁盘原文上做唯一替换，经 writeProfile 写回（自带 .bak 与托管块合并）。 */
async function patchSoul(uid, oldExcerpt, newText) {
  let raw = ''
  try {
    raw = await fs.readFile(path.join(USERS_ROOT, uid, 'SOUL.md'), 'utf8')
  } catch {
    throw new ExcerptGoneError('SOUL.md 已不存在')
  }
  if (!occursExactlyOnce(raw, oldExcerpt)) {
    throw new ExcerptGoneError('SOUL.md 内容已变化，请等待重新检测后再确认')
  }
  await writeProfile(uid, 'soul', raw.replace(oldExcerpt, newText))
}
