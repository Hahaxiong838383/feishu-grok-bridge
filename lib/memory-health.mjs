/**
 * 记忆系统健康判据 —— **全平台唯一真源**。
 *
 * 为什么必须只有一份：判据散成两份就会漂移，而漂移的那份会凭空造出假故障。
 * 2026-08-01 我拿 grok 的判据去查一个 kimi 用户，一次"发现"三个故障，还据此
 * 建议把人挂起；复查发现那个用户一直是好的。用错判据的阴性结果，与真故障
 * 返回同一个信号。所以 ops 巡检脚本与 bridge 推给控制面的健康数据，都从这里取。
 *
 * ── 三套 harness 的契约（改 harness 时这张表要同步改）──────────────
 *   grok → ~/.grok/AGENTS.md       `<!-- x:start -->`   4 块
 *   kimi → ~/workspace/AGENTS.md   `<!-- x:begin -->`   6 块（kimi 原生读 cwd）
 *   omp  → ~/workspace/AGENTS.md   `<!-- x:begin -->`   6 块
 *
 * ── 两个判空陷阱（写任何读记忆状态的代码都要避开）──────────────────
 * ① memory.sqlite 主文件恒 4096 字节，数据全在 -wal。按文件大小判空必假阳性。
 * ② memory_status / memory_query **不传作用域时恒返回 0** —— 作用域靠"近期 hook
 *    活动"解析，而沙箱里跑不了 hooks（observations 全为 0）。必须显式传
 *    workspace/project，这也正是 AGENTS.md 里 SCOPE_BLOCK 存在的理由。
 *    控制面界面若用不带作用域的读数，会永远显示"记忆是空的"。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

import { mcpCall, MEMORY_WORKSPACE, MEMORY_PROJECT } from './memory-sync.mjs'
import { sanitizeEngine, isOmpEngine } from './sandbox.mjs'

export const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
export const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
// ai-memory 的保留 scope：memory_write_page 传 scope:"global" 写进来的用户常驻
// 偏好落在这个 project。检索/统计必须把它算进来（详见 checkService 内注释）。
export const GLOBAL_PROJECT = '_global'

const GROK_HARNESS = {
  name: 'grok',
  file: ['.grok', 'AGENTS.md'],
  blocks: ['h-mem-scope', 'h-method', 'h-identity', 'ai-memory'],
  marker: (b) => `<!-- ${b}:start -->`,
  mcp: ['.grok', 'config.toml'],
}
const AGENTS_BLOCKS = ['h-soul', 'h-global', 'h-rules', 'h-method', 'h-mem', 'h-feishu-docs']
const KIMI_HARNESS = {
  name: 'kimi',
  file: ['workspace', 'AGENTS.md'],
  blocks: AGENTS_BLOCKS,
  marker: (b) => `<!-- ${b}:begin -->`,
  mcp: ['.kimi-code', 'mcp.json'],
}
const OMP_HARNESS = {
  name: 'omp',
  file: ['workspace', 'AGENTS.md'],
  blocks: AGENTS_BLOCKS,
  marker: (b) => `<!-- ${b}:begin -->`,
  mcp: ['.omp', 'agent', 'mcp.json'],
}

/**
 * engine → harness 契约。归一化走 sandbox.mjs 的唯一规范化点，
 * **不在这里自己写三元**（那边注释钉着，还有全仓扫描测试）。
 * 我第一版自造判断，把真实值 `xai` 判成"未知引擎"，10 个租户报错 9 个。
 */
export function harnessFor(engine) {
  const e = sanitizeEngine(engine)
  if (e === 'kimi') return KIMI_HARNESS
  if (isOmpEngine(e)) return { ...OMP_HARNESS, name: e }
  return GROK_HARNESS
}

/**
 * mcpCall 返回的是 MCP result 信封 `{content:[{text}],isError}`，
 * **真数据在 content[0].text 里还套一层 JSON 字符串，它不解包**。
 * 直接读 `.counts` 会恒为 undefined —— 第一版就是这样，页数显示 `?`
 * 而巡检照样打勾：报告全绿但核心指标是空的。
 */
export function unwrapMcp(result) {
  const text = result?.content?.[0]?.text
  if (typeof text !== 'string') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function checkBlocks(uid, harness, usersRoot) {
  const file = path.join(usersRoot, uid, ...harness.file)
  let text
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (err) {
    return { ok: false, file: harness.file.join('/'), reason: `读不到: ${err.code || err.message}` }
  }
  const missing = harness.blocks.filter((b) => !text.includes(harness.marker(b)))
  return { ok: missing.length === 0, file: harness.file.join('/'), chars: text.length, missing }
}

async function checkMcp(uid, harness, port, token, usersRoot) {
  const file = path.join(usersRoot, uid, ...harness.mcp)
  let text
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (err) {
    return { ok: false, file: harness.mcp.join('/'), reason: `读不到: ${err.code || err.message}` }
  }
  const hasUrl = text.includes(`127.0.0.1:${port}/mcp`)
  const hasToken = text.includes(token)
  return { ok: hasUrl && hasToken, file: harness.mcp.join('/'), hasUrl, hasToken }
}

/**
 * 服务活性 + 显式作用域的页数与检索。取不到值一律记为错误，不许当通过。
 *
 * ⚠️ probeRetrieval：真发一次 memory_query **会改变被检查对象** —— ai-memory
 * 会给命中的页 `access_count++`、更新 `last_accessed_at`，而它的遗忘机制
 * （salience × 衰减 + 访问提升）正是吃这两个值。高频路径（镜像推送）每次探活
 * 就等于每次替用户"访问"了一遍那些页，既扭曲遗忘策略，又让镜像 hash 去重恒失效。
 * 所以：镜像推送传 false（纯只读），人工巡检才传 true。
 */
async function checkService(port, token, { probeRetrieval = true } = {}) {
  const mem = { port, token }
  const out = {}
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/v1/projects`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8_000),
    })
    out.service = r.ok ? 'ok' : `HTTP ${r.status}`
  } catch (err) {
    out.service = `unreachable: ${String(err.message || err).slice(0, 60)}`
    return out
  }

  // 页数 = main + _global 两个 project 之和。_global 是 ai-memory 的保留 scope，
  // 存用户常驻偏好（memory_write_page 的 scope:"global" 写进去的）——只算 main
  // 会比 dashboard 列表（wiki 磁盘全树）恒少，用户看到 8 条而健康说 7，又是一种
  // 「数字对不上」。memory_status 显式传参只回单 project，所以调两次求和。
  let all = 0
  let latest = 0
  let got = false
  for (const project of [MEMORY_PROJECT, GLOBAL_PROJECT]) {
    // 逐 project 各自 try：_global 可能还不存在（用户没写过常驻偏好、或
    // ensureGlobalScope 还没跑到），ai-memory 对不存在的 project 是**抛 RPC 错**
    // 不是回空——共用一个 try 会让 _global 的 not found 把 main 已取到的数
    // 一起吞掉，2026-08-01 上线当晚 9/10 租户因此全红。
    try {
      const st = unwrapMcp(
        await mcpCall(mem, 'memory_status', { workspace: MEMORY_WORKSPACE, project }),
      )
      const counts = st?.counts
      if (!counts || typeof counts.pages_all !== 'number') {
        if (project === MEMORY_PROJECT) {
          out.statusError = '返回里没有 counts.pages_all（解包失败或结构变了）'
        }
        continue
      }
      got = true
      all += counts.pages_all
      latest += counts.pages_latest ?? 0
    } catch (err) {
      const msg = String(err?.message || err)
      if (project === GLOBAL_PROJECT && /not found/i.test(msg)) {
        out.globalScope = 'missing' // 合法状态，计 0；装配腿会在下轮 sync 补建
        continue
      }
      out.statusError = msg.slice(0, 80)
      break
    }
  }
  if (got && !out.statusError) {
    out.pagesAll = all
    out.pagesLatest = latest
  }

  if (!probeRetrieval) {
    out.retrievalProbed = false
    return out
  }
  try {
    // 探针姿势必须与教给 bot 的一致（SCOPE_BLOCK / h-mem 块）：scopes 双对象。
    // 探旧姿势（显式 main）会漏 _global——探针通过 ≠ bot 真实检索面通过。
    // _global 还没建时（合法窗口期）退回 main 单 scope，别把它报成检索故障。
    const probe = (scopes) =>
      mcpCall(mem, 'memory_query', { query: 'memory OR 记忆 OR 偏好 OR 用户', limit: 5, scopes })
    let raw
    try {
      raw = await probe([
        { workspace: MEMORY_WORKSPACE, project: MEMORY_PROJECT },
        { workspace: MEMORY_WORKSPACE, project: GLOBAL_PROJECT },
      ])
    } catch (err) {
      if (!/not found/i.test(String(err?.message || err))) throw err
      out.globalScope = out.globalScope || 'missing'
      raw = await probe([{ workspace: MEMORY_WORKSPACE, project: MEMORY_PROJECT }])
    }
    const q = unwrapMcp(raw)
    if (!q || !Array.isArray(q.hits)) {
      out.queryError = '返回里没有 hits 数组（解包失败或结构变了）'
    } else {
      out.queryHits = q.hits.length
      out.ranked = q.hits.some((h) => typeof h?.rank === 'number')
    }
  } catch (err) {
    out.queryError = String(err.message || err).slice(0, 80)
  }
  out.retrievalProbed = true
  return out
}

/**
 * 直读 sqlite 的 latest 页向量覆盖率。**必须与 memory_status 同口径**
 * （都限定 default/main），否则一行里两个 latest 数来自不同范围。
 * pages 存的是 workspace_id/project_id 外键，要 join 出名字。
 */
async function checkVectors(uid, memoryRoot) {
  const db = path.join(memoryRoot, uid, 'db', 'memory.sqlite')
  try {
    await fs.access(db)
  } catch {
    return { ok: false, reason: '无 db 文件' }
  }
  let sqlite
  try {
    sqlite = await import('node:sqlite')
  } catch {
    return { skipped: 'node:sqlite 不可用' }
  }
  // 口径与 checkService 对齐：main + _global（对撞的两侧必须量同一个东西）
  const SCOPED =
    'FROM pages p ' +
    'JOIN workspaces w ON w.id = p.workspace_id ' +
    'JOIN projects  j ON j.id = p.project_id ' +
    'WHERE p.is_latest = 1 AND w.name = ? AND j.name IN (?, ?)'
  try {
    const con = new sqlite.DatabaseSync(db, { readOnly: true })
    try {
      const latest = con
        .prepare(`SELECT COUNT(*) AS n ${SCOPED}`)
        .get(MEMORY_WORKSPACE, MEMORY_PROJECT, GLOBAL_PROJECT).n
      const covered = con
        .prepare(
          `SELECT COUNT(*) AS n ${SCOPED} ` +
            'AND EXISTS (SELECT 1 FROM page_embeddings e WHERE e.page_id = p.id)',
        )
        .get(MEMORY_WORKSPACE, MEMORY_PROJECT, GLOBAL_PROJECT).n
      const allLatest = con.prepare('SELECT COUNT(*) AS n FROM pages WHERE is_latest=1').get().n
      return { ok: latest === covered, latest, covered, missing: latest - covered, allLatest }
    } finally {
      con.close()
    }
  } catch (err) {
    return { ok: false, reason: String(err.message || err).slice(0, 80) }
  }
}

/**
 * 单用户记忆健康。**无论有没有内容都产出结果** —— 界面必须能区分
 * 「这人还没攒下记忆」和「他的记忆系统坏了」，这两件事以前都显示成"空"。
 *
 * @returns {Promise<object>} 含 ok / blocks / mcp / service / vectors / crosscheck
 */
export async function checkMemoryHealth(
  uid,
  { engine, port, token, memoryRoot = MEMORY_ROOT, usersRoot = USERS_ROOT, probeRetrieval = true } = {},
) {
  const harness = harnessFor(engine)
  const out = { uid, engine: engine || null, harness: harness.name, checkedAt: new Date().toISOString() }

  if (!Number.isFinite(Number(port)) || !token) {
    return { ...out, ok: false, reason: '无 ai-memory 实例（未分配端口或缺 auth.token）' }
  }
  out.port = Number(port)
  out.blocks = await checkBlocks(uid, harness, usersRoot)
  out.mcp = await checkMcp(uid, harness, out.port, token, usersRoot)
  Object.assign(out, await checkService(out.port, token, { probeRetrieval }))
  out.vectors = await checkVectors(uid, memoryRoot)

  // 库里有页却一条都查不出来才是故障；空库返回 0 属正常（有条件判据）。
  // 没探测过检索时记 null——不参与判定，也别假装"通过"。
  // 判「有没有页」认 latest：检索只搜最新版本，pagesAll>0 而 latest=0（全删光）
  // 时零命中是正常的，按 pagesAll 判会把它误报成检索故障。
  const hasPages = typeof out.pagesLatest === 'number' && out.pagesLatest > 0
  out.retrievalOk = out.retrievalProbed
    ? !out.queryError && (!hasPages || out.queryHits > 0)
    : null
  // 对撞：服务读数与直读磁盘（已同口径）必须相等。两条独立路径读出同一个数才算证据
  out.crosscheck =
    typeof out.pagesLatest === 'number' && typeof out.vectors.latest === 'number'
      ? out.pagesLatest === out.vectors.latest
      : null

  out.ok =
    out.blocks.ok === true &&
    out.mcp.ok === true &&
    out.service === 'ok' &&
    !out.statusError &&
    typeof out.pagesAll === 'number' &&
    out.retrievalOk !== false &&
    out.crosscheck !== false &&
    out.vectors.ok !== false
  return out
}

/**
 * 读该用户 ai-memory 实例的连接凭据。只读，不会拉起实例
 * （拉起是 ensureUserMemory 的职责，巡检/镜像不该有那个副作用）。
 */
export async function loadInstanceCreds(uid, memoryRoot = MEMORY_ROOT) {
  let port = NaN
  let token = ''
  try {
    const ports = JSON.parse(await fs.readFile(path.join(memoryRoot, 'ports.json'), 'utf8'))
    port = Number(ports[uid])
  } catch {
    /* 没有端口表 → 交给 checkMemoryHealth 统一报「无实例」 */
  }
  try {
    token = (await fs.readFile(path.join(memoryRoot, uid, 'auth.token'), 'utf8')).trim()
  } catch {
    /* 同上 */
  }
  return { port, token }
}

/** 给界面用的一句话结论。别让用户自己从一堆布尔里猜。 */
export function healthSummary(h) {
  if (!h) return { level: 'unknown', text: '还没检查过' }
  if (h.reason) return { level: 'error', text: h.reason }
  if (h.service && h.service !== 'ok') return { level: 'error', text: `记忆服务不可用：${h.service}` }
  if (h.blocks && !h.blocks.ok) {
    const what = h.blocks.reason || `缺 ${(h.blocks.missing || []).join('、')}`
    return { level: 'error', text: `助手的记忆指令未装齐（${what}）` }
  }
  if (h.mcp && !h.mcp.ok) return { level: 'error', text: '记忆工具未挂到助手上' }
  if (h.crosscheck === false) return { level: 'error', text: '服务读数与磁盘不一致' }
  if (h.vectors && h.vectors.ok === false) {
    return { level: 'warn', text: `语义检索不完整（${h.vectors.reason || `缺 ${h.vectors.missing} 页向量`}）` }
  }
  if (!h.ok) return { level: 'warn', text: '记忆系统有异常，详见明细' }
  // 人话只说 latest 条数。pagesAll 是含历史版本的总行数（同一页每次重写 +1），
  // 对用户是纯噪音——真机反馈：界面列表 8 条、健康句说「87 页」，川哥直接问
  // 「显示很奇怪」。87 这种数字留给巡检明细行，不进人话。
  if (!h.pagesLatest) return { level: 'ok', text: '记忆系统正常，还没有攒下内容' }
  return { level: 'ok', text: `记忆系统正常，${h.pagesLatest} 条记忆` }
}
