#!/usr/bin/env node
/**
 * 全租户记忆系统巡检。给运维看，也给控制面用户管理界面当数据源。
 *
 * ── 为什么要按引擎分派判据（2026-08-01 血的教训）────────────────────
 * 三套 harness 的托管块落点与 marker 完全不同：
 *   grok → ~/.grok/AGENTS.md      `<!-- x:start -->`
 *   kimi → ~/workspace/AGENTS.md  `<!-- x:begin -->`（kimi 原生读 cwd）
 *   omp  → ~/workspace/AGENTS.md  `<!-- x:begin -->`
 * 我拿 grok 判据查了一个 kimi 用户，一次造出三个假故障，还据此建议"挂起"。
 * 用错判据的阴性结果，和真故障返回同一个信号 —— 所以判据必须跟着 engine 走。
 *
 * ── 两个必踩的判空陷阱 ──────────────────────────────────────────
 * ① memory.sqlite 主文件恒 4096 字节，数据全在 -wal。按文件大小判空必假阳性。
 * ② memory_status / memory_query **不传作用域时恒返回 0** —— 作用域靠"近期 hook
 *    活动"解析，而沙箱里跑不了 hooks（observations 全为 0）。必须显式传
 *    workspace/project，这也正是 AGENTS.md 里 SCOPE_BLOCK 存在的理由。
 *
 * 用法：
 *   node ops/memory-health-audit.mjs             # 人类可读
 *   node ops/memory-health-audit.mjs --json      # 给控制面消费
 *   node ops/memory-health-audit.mjs --uid u-x   # 只查一个
 *   node ops/memory-health-audit.mjs --probe     # 加做写-查-删端到端探针（会写库）
 *
 * 退出码：0 全绿 / 1 有租户不达标 / 2 巡检自身失败
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

import { mcpCall, MEMORY_WORKSPACE, MEMORY_PROJECT } from '../lib/memory-sync.mjs'
// 引擎归一必须走执行面唯一的规范化点，不在这里自己写判断 ——
// sandbox.mjs 的注释钉着：漏网三元曾把 minimax 吞成 grok 且全程无报错。
// 我第一版就在这自造了一套，把真实值 `xai` 判成"未知引擎"，9 个租户全报故障。
import { sanitizeEngine, isOmpEngine } from '../lib/sandbox.mjs'

const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const USERS_JSON = process.env.H_USERS_JSON || '/srv/h-platform/users.json'
const SITE = process.env.H_EXECUTION_SITE || 'dev198'

/** 每种引擎的托管块契约。改 harness 时这张表要同步改，否则巡检会说谎。 */
const HARNESS = {
  grok: {
    file: ['.grok', 'AGENTS.md'],
    blocks: ['h-mem-scope', 'h-method', 'h-identity', 'ai-memory'],
    marker: (b) => `<!-- ${b}:start -->`,
    mcp: ['.grok', 'config.toml'],
  },
  kimi: {
    file: ['workspace', 'AGENTS.md'],
    blocks: ['h-soul', 'h-global', 'h-rules', 'h-method', 'h-mem', 'h-feishu-docs'],
    marker: (b) => `<!-- ${b}:begin -->`,
    mcp: ['.kimi-code', 'mcp.json'],
  },
  omp: {
    file: ['workspace', 'AGENTS.md'],
    blocks: ['h-soul', 'h-global', 'h-rules', 'h-method', 'h-mem', 'h-feishu-docs'],
    marker: (b) => `<!-- ${b}:begin -->`,
    mcp: ['.omp', 'agent', 'mcp.json'],
  },
}

/**
 * engine 字段值 → harness 族。归一化交给 sanitizeEngine（唯一真源），
 * 这里只负责把归一后的三种值映射到对应的托管块契约。
 */
function harnessOf(engine) {
  const e = sanitizeEngine(engine)
  if (e === 'kimi') return { name: 'kimi', ...HARNESS.kimi }
  if (isOmpEngine(e)) return { name: e, ...HARNESS.omp }
  return { name: 'grok', ...HARNESS.grok }
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'))
}

/**
 * mcpCall 返回的是 MCP 的 result 信封 `{content:[{type,text}],isError}`，
 * **真正的数据在 content[0].text 里还套着一层 JSON 字符串，它不解包**。
 * 第一版我直接读 `result.counts`，于是恒为 undefined、页数显示 `?`，
 * 而巡检照样打 ✅ —— 报告全绿但核心指标是空的。
 */
function unwrapMcp(result) {
  const text = result?.content?.[0]?.text
  if (typeof text !== 'string') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function exists(file) {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}

/** 检查托管块。按引擎取文件与 marker，缺哪块报哪块。 */
async function checkBlocks(uid, harness) {
  const file = path.join(USERS_ROOT, uid, ...harness.file)
  let text
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (err) {
    return { ok: false, file: harness.file.join('/'), reason: `读不到: ${err.code || err.message}` }
  }
  const missing = harness.blocks.filter((b) => !text.includes(harness.marker(b)))
  return {
    ok: missing.length === 0,
    file: harness.file.join('/'),
    chars: text.length,
    missing,
  }
}

/** 检查 MCP 是否挂上：URL 与 token 都要在，缺一个 agent 就调不通。 */
async function checkMcp(uid, harness, port, token) {
  const file = path.join(USERS_ROOT, uid, ...harness.mcp)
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
 * 数据面 + 检索面。**显式传作用域**，否则一律返回 0（见文件头陷阱②）。
 * 同时用 sqlite 直读做对撞——服务读数与磁盘不一致就是真问题。
 */
async function checkMemory(uid, port, token) {
  const mem = { port, token }
  const out = {}

  // 服务活性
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

  // 显式作用域的 status。取不到 counts 视为失败——空值不许当通过
  try {
    const st = unwrapMcp(
      await mcpCall(mem, 'memory_status', {
        workspace: MEMORY_WORKSPACE,
        project: MEMORY_PROJECT,
      }),
    )
    const counts = st?.counts
    if (!counts || typeof counts.pages_all !== 'number') {
      out.statusError = '返回里没有 counts.pages_all（解包失败或结构变了）'
    } else {
      out.pagesAll = counts.pages_all
      out.pagesLatest = counts.pages_latest ?? null
    }
  } catch (err) {
    out.statusError = String(err.message || err).slice(0, 80)
  }

  // 检索面：查得到且带 RRF 分数，才说明 FTS + 向量两条腿都在。
  // 查询词故意用库里必然存在的通用词；命中 0 是**可疑**不是正常，要报出来。
  try {
    const q = unwrapMcp(
      await mcpCall(mem, 'memory_query', {
        query: 'memory OR 记忆 OR 偏好 OR 用户',
        limit: 5,
        workspace: MEMORY_WORKSPACE,
        project: MEMORY_PROJECT,
      }),
    )
    if (!q || !Array.isArray(q.hits)) {
      out.queryError = '返回里没有 hits 数组（解包失败或结构变了）'
    } else {
      out.queryHits = q.hits.length
      out.ranked = q.hits.some((h) => typeof h?.rank === 'number')
    }
  } catch (err) {
    out.queryError = String(err.message || err).slice(0, 80)
  }

  return out
}

/**
 * 直读 sqlite：latest 页的向量覆盖率。差额落在 latest 上才是真故障
 * （落在被 supersedes 的旧版本行上是 by design——向量不随重写重算）。
 *
 * ⚠️ 必须与 memory_status **同口径**（都限定 default/main），否则一行里两个
 * latest 数来自不同范围，看着像 bug 其实是口径混用。pages 表存的是
 * workspace_id/project_id 外键，要 join 出名字。
 */
async function checkVectors(uid) {
  const db = path.join(MEMORY_ROOT, uid, 'db', 'memory.sqlite')
  if (!(await exists(db))) return { ok: false, reason: '无 db 文件' }
  let sqlite
  try {
    sqlite = await import('node:sqlite')
  } catch {
    return { skipped: 'node:sqlite 不可用（需 Node 22 --experimental-sqlite）' }
  }
  const SCOPED =
    'FROM pages p ' +
    'JOIN workspaces w ON w.id = p.workspace_id ' +
    'JOIN projects  j ON j.id = p.project_id ' +
    'WHERE p.is_latest = 1 AND w.name = ? AND j.name = ?'
  try {
    const con = new sqlite.DatabaseSync(db, { readOnly: true })
    try {
      const latest = con.prepare(`SELECT COUNT(*) AS n ${SCOPED}`).get(MEMORY_WORKSPACE, MEMORY_PROJECT).n
      const covered = con
        .prepare(
          `SELECT COUNT(*) AS n ${SCOPED} ` +
            'AND EXISTS (SELECT 1 FROM page_embeddings e WHERE e.page_id = p.id)',
        )
        .get(MEMORY_WORKSPACE, MEMORY_PROJECT).n
      const dims = con
        .prepare('SELECT DISTINCT dim FROM page_embeddings')
        .all()
        .map((r) => r.dim)
      // 全库计数只作参考，用来解释「服务读数 < 全库」是作用域差异而非丢数据
      const allLatest = con.prepare('SELECT COUNT(*) AS n FROM pages WHERE is_latest=1').get().n
      return {
        ok: latest === covered,
        latest,
        covered,
        missing: latest - covered,
        dims,
        allLatest,
      }
    } finally {
      con.close()
    }
  } catch (err) {
    return { ok: false, reason: String(err.message || err).slice(0, 80) }
  }
}

/** 端到端探针：写一页 → 查回来 → 删掉。会写库，默认不跑。 */
async function probeRoundTrip(port, token) {
  const mem = { port, token }
  const nonce = `h-audit-${crypto.randomUUID()}`
  const probePath = `acceptance/${nonce}.md`
  try {
    await mcpCall(mem, 'memory_write_page', {
      path: probePath,
      body: `# audit probe\n\n${nonce}`,
      tier: 'working',
      workspace: MEMORY_WORKSPACE,
      project: MEMORY_PROJECT,
    })
    const r = await mcpCall(mem, 'memory_query', {
      query: nonce,
      limit: 5,
      workspace: MEMORY_WORKSPACE,
      project: MEMORY_PROJECT,
    })
    return { ok: JSON.stringify(r).includes(nonce) }
  } catch (err) {
    return { ok: false, reason: String(err.message || err).slice(0, 80) }
  } finally {
    await mcpCall(mem, 'memory_delete_page', {
      path: probePath,
      workspace: MEMORY_WORKSPACE,
      project: MEMORY_PROJECT,
    }).catch(() => {})
  }
}

async function auditUser(user, ports, opts) {
  const uid = user.uid
  const row = { uid, engine: user.engine || 'grok', site: user.executionSite || 'dev198' }

  // 别的站点在跑的用户，这台机上本来就没有实例——不是故障
  if (row.site !== SITE) {
    return { ...row, skipped: `executionSite=${row.site}，不在本站` }
  }

  // 保留 users.json 里的原始值（如 xai）便于排查，harness 记归一后的族
  const harness = harnessOf(row.engine)
  row.harness = harness.name

  const port = Number(ports[uid])
  if (!Number.isFinite(port)) {
    return { ...row, ok: false, reason: '无 ai-memory 端口分配' }
  }
  let token
  try {
    token = (await fs.readFile(path.join(MEMORY_ROOT, uid, 'auth.token'), 'utf8')).trim()
  } catch (err) {
    return { ...row, ok: false, reason: `读不到 auth.token: ${err.code || err.message}` }
  }

  row.port = port
  row.blocks = await checkBlocks(uid, harness)
  row.mcp = await checkMcp(uid, harness, port, token)
  row.memory = await checkMemory(uid, port, token)
  row.vectors = await checkVectors(uid)
  if (opts.probe) row.probe = await probeRoundTrip(port, token)

  // 判定要把「取不到值」算作失败 —— 否则解包一坏，全员照样打勾（第一版就是这样）。
  // 检索用有条件判据：库里有页却一条都查不出来才是故障，空库返回 0 属正常。
  const m = row.memory
  const hasPages = typeof m.pagesAll === 'number' && m.pagesAll > 0
  row.retrievalOk = !m.queryError && (!hasPages || m.queryHits > 0)
  // 对撞：服务报的 latest 与直读磁盘的 latest 必须相等（已同口径）。
  // 两条独立路径读出同一个数，才算证据；不等说明服务视图与磁盘脱节。
  row.crosscheck =
    typeof m.pagesLatest === 'number' && typeof row.vectors.latest === 'number'
      ? m.pagesLatest === row.vectors.latest
      : null
  row.ok =
    row.blocks.ok === true &&
    row.mcp.ok === true &&
    m.service === 'ok' &&
    !m.statusError &&
    typeof m.pagesAll === 'number' &&
    row.retrievalOk &&
    row.crosscheck !== false &&
    row.vectors.ok !== false &&
    (!opts.probe || row.probe.ok === true)
  return row
}

function render(rows) {
  const lines = []
  for (const r of rows) {
    if (r.skipped) {
      lines.push(`  ⏭  ${r.uid.padEnd(16)} ${r.skipped}`)
      continue
    }
    const mark = r.ok ? '✅' : '❌'
    const v = r.vectors || {}
    const m = r.memory || {}
    const eng = r.harness && r.harness !== r.engine ? `${r.engine}→${r.harness}` : String(r.engine)
    lines.push(
      `  ${mark} ${r.uid.padEnd(16)} ${eng.padEnd(11)} ` +
        `块${r.blocks?.ok ? '✓' : '✗'} MCP${r.mcp?.ok ? '✓' : '✗'} ` +
        `页${m.pagesAll ?? '?'}/latest${m.pagesLatest ?? '?'}${r.crosscheck ? '=磁盘' : ''} ` +
        `向量${v.covered ?? '?'}/${v.latest ?? '?'} ` +
        `检索${m.queryHits ?? '?'}${m.ranked ? '(RRF)' : ''}` +
        (r.probe ? ` 探针${r.probe.ok ? '✓' : '✗'}` : ''),
    )
    if (!r.ok) {
      if (r.reason) lines.push(`       └ ${r.reason}`)
      if (r.blocks && !r.blocks.ok) {
        lines.push(`       └ 托管块(${r.blocks.file}): ${r.blocks.reason || `缺 ${r.blocks.missing.join(',')}`}`)
      }
      if (r.mcp && !r.mcp.ok) lines.push(`       └ MCP(${r.mcp.file}): ${r.mcp.reason || `url=${r.mcp.hasUrl} token=${r.mcp.hasToken}`}`)
      if (m.service && m.service !== 'ok') lines.push(`       └ 服务: ${m.service}`)
      if (m.statusError) lines.push(`       └ status: ${m.statusError}`)
      if (m.queryError) lines.push(`       └ 检索: ${m.queryError}`)
      else if (r.retrievalOk === false) {
        lines.push(`       └ 检索: 库里有 ${m.pagesAll} 页却零命中（作用域或索引异常）`)
      }
      if (r.crosscheck === false) {
        lines.push(
          `       └ 对撞失败: 服务报 latest=${m.pagesLatest}，直读磁盘=${v.latest}（服务视图与磁盘脱节）`,
        )
      }
      if (v.ok === false) lines.push(`       └ 向量: ${v.reason || `latest 缺 ${v.missing}`}`)
      if (r.probe && !r.probe.ok) lines.push(`       └ 探针: ${r.probe.reason || '写入后查不回来'}`)
    }
  }
  return lines.join('\n')
}

async function main() {
  const argv = process.argv.slice(2)
  const opts = {
    json: argv.includes('--json'),
    probe: argv.includes('--probe'),
    uid: argv.includes('--uid') ? argv[argv.indexOf('--uid') + 1] : '',
  }

  const [cfg, ports] = await Promise.all([
    readJson(USERS_JSON),
    readJson(path.join(MEMORY_ROOT, 'ports.json')),
  ])
  let users = Array.isArray(cfg.users) ? cfg.users : []
  if (opts.uid) users = users.filter((u) => u.uid === opts.uid)
  if (!users.length) {
    console.error(opts.uid ? `未找到用户 ${opts.uid}` : 'users.json 里没有用户')
    return 2
  }

  const rows = []
  for (const u of users) rows.push(await auditUser(u, ports, opts))

  const checked = rows.filter((r) => !r.skipped)
  const bad = checked.filter((r) => !r.ok)

  if (opts.json) {
    console.log(JSON.stringify({ site: SITE, total: rows.length, checked: checked.length, bad: bad.length, rows }, null, 1))
  } else {
    console.log(`\n记忆系统巡检 · site=${SITE} · ${checked.length} 个在本站（共 ${rows.length}）\n`)
    console.log(render(rows))
    console.log(`\n结果：${checked.length - bad.length}/${checked.length} 达标${bad.length ? `，${bad.length} 个待处理` : ''}\n`)
  }
  return bad.length ? 1 : 0
}

// 末尾用 exitCode 而不是 process.exit：后者在 stdout 是管道时会腰斩未 flush 的输出
main().then(
  (code) => {
    process.exitCode = code
  },
  (err) => {
    console.error('巡检自身失败:', err?.stack || err)
    process.exitCode = 2
  },
)
