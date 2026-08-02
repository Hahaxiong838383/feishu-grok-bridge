/**
 * H-P3.5 · grok 原生记忆 → 用户 ai-memory 实例 单向同步（读侧管线）。
 *
 * ── 架构（2026-07-25 门控实测后定）──────────────────────────────
 * 写靠 grok 原生自动捕获（dream 巩固 + 会话归档，产物 = 沙箱内
 * .grok/memory/**\/*.md）；读靠 ai-memory 的 hybrid 检索（memory_query，
 * FTS+向量 RRF——中文语义唯一可靠腿，grok 自己的检索腿已实测废：FTS
 * unicode61 + 向量零实现）。本模块是两者之间唯一的桥。
 *
 * ── 隐私卡口（本模块存在的第二个理由）───────────────────────────
 * grok dream 巩固是**零过滤**的——owner 生产实锤：他人 360 评估数据被
 * 原样写进记忆（2026-07-25 已清）。多租户下这必然重演，唯一卡口在同步层：
 *   - HR 关键词命中 → 整文件隔离不同步（宁拦勿漏），记入 state 待人工复核
 *   - secret → scrubSecrets 逐段脱敏（不拦整文件）
 *
 * ── 两个已实锤的坑（勿回退）────────────────────────────────────
 * 1. ai-memory CLI client 模式默认打 :49374（owner 生产实例！），跑 embed
 *    必须成对 pin AI_MEMORY_SERVER_URL + AI_MEMORY_AUTH_TOKEN。
 * 2. memory_query/write 的 project 省略时靠 hook 活动解析，沙箱无 hooks
 *    会切歪 → 读写两侧一律显式钉死 workspace/project（见 WORKSPACE/PROJECT，
 *    与 memory-routing.mjs 的 scope 指令块保持同值）。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { scrubSecrets } from './memory-digest.mjs'
import { ensureUserMemory } from './memory-provision.mjs'
import { backfillEmbeddings } from './memory-embed.mjs'

/** 读写两侧统一钉死的作用域（改这里必须同步 memory-routing.mjs 的指令块） */
export const MEMORY_WORKSPACE = 'default'
export const MEMORY_PROJECT = 'main'

const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
const MAX_FILE_BYTES = 256 * 1024

function grokSourceTarget(uid, wikiPath) {
  const normalized = String(wikiPath || '').replaceAll('\\', '/')
  if (!normalized.startsWith('grok/')) return null
  const rel = normalized.slice('grok/'.length)
  const parts = rel.split('/').filter(Boolean)
  if (!parts.length || parts.some((part) => part === '.' || part === '..')) {
    throw new Error('bad grok memory path')
  }
  const base = path.resolve(USERS_ROOT, uid, '.grok', 'memory')
  const file = path.resolve(base, ...parts)
  if (!file.startsWith(`${base}${path.sep}`)) throw new Error('bad grok memory path')
  return { base, file, rel: parts.join('/') }
}

async function sourceRootExists(base) {
  try {
    return (await fs.stat(base)).isDirectory()
  } catch {
    return false
  }
}

export async function writeSourceFile(file, body) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  await fs.writeFile(tmp, body, { mode: 0o600 })
  await fs.rename(tmp, file)
  await fs.chmod(file, 0o600)
}

/** ai-memory 会在页首注入 tier 等 YAML；这些索引元数据不应倒灌进 Grok 原生记忆。 */
export function stripAiMemoryFrontmatter(body) {
  const text = String(body || '')
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text)
  if (!match || !/^tier\s*:/m.test(match[1])) return text
  return text.slice(match[0].length)
}

async function updateSyncState(uid, rel, body) {
  const statePath = path.join(MEMORY_ROOT, uid, 'grok-sync-state.json')
  let state = { files: {} }
  try {
    state = JSON.parse(await fs.readFile(statePath, 'utf8'))
    if (!state.files) state.files = {}
  } catch {
    /* 首次同步或状态文件尚未创建 */
  }
  if (body == null) delete state.files[rel]
  else {
    const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 16)
    state.files[rel] = { hash, at: new Date().toISOString(), editedByUser: true }
  }
  await fs.mkdir(path.dirname(statePath), { recursive: true })
  await fs.writeFile(statePath, JSON.stringify(state, null, 1), { mode: 0o600 })
}

/**
 * 用户后台编辑 grok/* 镜像页时，同时回写 Grok 原生记忆源。
 * 没有 `.grok/memory` 的 Kimi/OMP 用户只写 ai-memory，不凭空创建 Grok 源树。
 */
export async function applyGrokSourceEdit(uid, wikiPath, body, applyMirror, { log = () => {} } = {}) {
  const target = grokSourceTarget(uid, wikiPath)
  if (!target || !(await sourceRootExists(target.base))) return applyMirror()

  let previous = null
  try {
    previous = await fs.readFile(target.file, 'utf8')
    await fs.writeFile(`${target.file}.bak`, previous, { mode: 0o600 })
  } catch {
    /* 新页没有旧内容 */
  }

  const sourceBody = stripAiMemoryFrontmatter(body)
  await writeSourceFile(target.file, sourceBody)
  let result
  try {
    result = await applyMirror()
  } catch (err) {
    if (previous == null) await fs.rm(target.file, { force: true })
    else await writeSourceFile(target.file, previous)
    throw err
  }
  try {
    await updateSyncState(uid, target.rel, sourceBody)
  } catch (err) {
    // 源文件与 ai-memory 都已成功；状态表只影响下轮增量判定，失败时下一轮会按
    // 源文件真实 hash 再同步一次并自愈，不能为了辅助状态反向撤销用户保存。
    log('memory source state fail', uid, target.rel, String(err.message || err).slice(0, 120))
  }
  return result
}

/** 删除 grok/* 镜像页时同步删除原生源；MCP 失败则恢复源文件。 */
export async function applyGrokSourceDelete(uid, wikiPath, applyMirror, { log = () => {} } = {}) {
  const target = grokSourceTarget(uid, wikiPath)
  if (!target || !(await sourceRootExists(target.base))) return applyMirror()

  let previous = null
  try {
    previous = await fs.readFile(target.file, 'utf8')
    await fs.writeFile(`${target.file}.bak`, previous, { mode: 0o600 })
    await fs.rm(target.file)
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
  }

  let result
  try {
    result = await applyMirror()
  } catch (err) {
    if (previous != null) await writeSourceFile(target.file, previous)
    throw err
  }
  try {
    await updateSyncState(uid, target.rel, null)
  } catch (err) {
    log('memory source state fail', uid, target.rel, String(err.message || err).slice(0, 120))
  }
  return result
}

/**
 * 他人 HR 数据高频词（隐私墙对象）。命中任一 → 整文件隔离。
 * 会误杀（用户聊自己的面试也会被拦）——按川哥隐私墙取向：宁拦勿漏，
 * 被拦文件在 state.files[rel].quarantined 里留痕，人工复核后可加白。
 *
 * v1.1（2026-07-25 对抗探测后加固）：①匹配前 NFKC 归一化 + 去空白/零宽
 * （治「3 6 0 评 估」类拆分绕过）②简繁双写 ③英文强词组。
 * 已知仍会漏：同义/口语改写（kpi 打分…）——刻意不收 kpi/okr 这类日常工作
 * 高频词（整文件隔离的误杀代价太高），靠 quarantined 留痕人工反哺词表。
 */
const HR_PATTERNS = [
  /360[度°]?(?:评估|评价|反馈|测评|简报|評估|評價|反饋|測評|簡報)/,
  /绩效|績效|考绩|考績/, /考核|考評/, /述职|述職/,
  /薪酬|薪资|薪資|工资|工資|月薪|年薪|调薪|調薪|涨薪|漲薪|降薪/,
  /\boffer\b/i, /面试|面試/, /背调|背調/, /简历|簡歷|履历|履歷/, /候选人|候選人/,
  /入职|入職|离职|離職|试用期|試用期/, /晋升|晉升|降级|降級|裁员|裁員|评优|評優/,
  /人才盘点|人才盤點|人才梯队|人才梯隊/,
  /\b(?:salary|compensation|comp\s+package|performance\s+review|background\s+check|severance|payroll)\b/i,
]

/**
 * 匹配前归一化：NFKC（全角→半角、兼容字折叠）+ 去空白与零宽字符。
 * 中文模式吃归一化文本（拆分绕不过），英文 \b 模式吃原文（去空格会毁词界）
 * —— 所以 classifyHr 对**两个视图都跑一遍**，任一命中即命中。
 */
function normalizeForMatch(s) {
  return s.normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff]+/g, '')
}

export function classifyHr(text) {
  const views = [text, normalizeForMatch(text)]
  const hits = []
  for (const re of HR_PATTERNS) {
    for (const v of views) {
      const m = re.exec(v)
      if (m) {
        hits.push(m[0])
        break
      }
    }
    if (hits.length >= 3) break
  }
  return hits
}

async function walkMd(dir, base = dir, out = []) {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) await walkMd(p, base, out)
    else if (e.name.endsWith('.md')) out.push(path.relative(base, p))
  }
  return out
}

/** 通用 MCP tools/call（该用户自己的实例）。memory-mirror 的 ops 执行也用它。 */
export async function mcpCall({ port, token }, tool, args, { timeoutMs = 20_000 } = {}) {
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: tool, arguments: args },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!r.ok) throw new Error(`${tool} HTTP ${r.status}`)
  const d = await r.json()
  if (d.error) throw new Error(`${tool} rpc: ${String(d.error.message).slice(0, 120)}`)
  if (d.result?.isError) {
    const t = d.result?.content?.[0]?.text || ''
    throw new Error(`${tool} tool: ${String(t).slice(0, 120)}`)
  }
  return d.result
}

/** 写页（同步管线用；显式钉死 workspace/project，title 省略走正文 H1）。 */
async function mcpWritePage(mem, { wikiPath, body, tier }) {
  await mcpCall(mem, 'memory_write_page', {
    path: wikiPath,
    body,
    tier,
    workspace: MEMORY_WORKSPACE,
    project: MEMORY_PROJECT,
  })
}

// 向量补算：**必须显式跑**（2026-07-26 修正，原注释说的"服务端 watcher 自动补"
// 已被实测证伪——它只对新建页 embed，重写页的向量永远留在旧版本行上）。
// 由本文件末尾调 backfillEmbeddings（走官方 ai-memory embed），
// 它需要 pin AI_MEMORY_SERVER_URL + AI_MEMORY_AUTH_TOKEN + 显式 --workspace/--project。

/**
 * 同步一个用户：增量（sha256 状态表）、隔离命中不写。
 * 任何单文件失败不影响其余；实例拉不起来整体软失败。
 *
 * ⚠️ 向量：原文档串写的「成功后补向量」曾经是**假的**（2026-07-26 修正）。
 * 当初的判断是「让服务端自己做」，但实测服务端只对**新建页** embed：
 * 页面被重写时 ai-memory 新插一行 is_latest=1，向量仍留在被 supersedes 的
 * 旧行上、不会重算。而本函数正是**整页覆盖**写入 —— 每同步一次就丢一次向量，
 * 同步越勤，能被语义检索到的记忆越少（中文唯一可靠的检索腿就是向量，
 * FTS 的 unicode61 对整句中文是废的）。
 * 现在由本函数末尾显式调 backfillEmbeddings 补回来，**别再假设服务端会兜**。
 * 覆盖率同时由 memory-mirror 暴露到用户后台，坏了看得见。
 * @returns {Promise<{ok:boolean, synced:number, quarantined:number, skipped:number, reason?:string}>}
 */
export async function syncUserGrokMemory(uid, { root, log = () => {} } = {}) {
  const memDir = path.join(USERS_ROOT, uid, '.grok', 'memory')
  const mem = await ensureUserMemory(uid, { root, log })
  if (!mem?.port || !mem?.token) {
    return { ok: false, synced: 0, quarantined: 0, skipped: 0, reason: 'no instance' }
  }

  // _global 必须存在（检索姿势是 scopes 双对象，ai-memory 对不存在的 project
  // 直接报错）。挂在这里而不是 bridge 的某个调用点：本函数是所有记忆链路的
  // 必经路径（每任务收尾 debounce + 30 分钟兜底 + boot），一处覆盖全部，
  // 新用户天然继承。失败不阻断同步（进程内缓存，成功一次不再探）。
  try {
    const g = await (await import('./memory-seed.mjs')).ensureGlobalScope(uid, mem, { log })
    if (!g.ok) log('memory global scope ensure fail', uid, g.reason || '')
  } catch (err) {
    log('memory global scope ensure fail', uid, String(err?.message || err).slice(0, 80))
  }

  // H-D1 反向导出腿：_global 常驻偏好 → 原生 global MEMORY.md（物化视图）。
  // 放在导入循环**之前**：本轮导入读到的就是导出后的新文件，防回环剥离在
  // 循环内做。失败不阻断同步（视图旧一轮 vs 记忆断流，前者可容忍）。
  try {
    const { ensureNativeExport } = await import('./memory-export.mjs')
    const ex = await ensureNativeExport(uid, { mem, log })
    if (!ex.ok) log('memory export fail', uid, ex.reason || '')
  } catch (err) {
    log('memory export fail', uid, String(err?.message || err).slice(0, 80))
  }

  // Kimi 用户没有 `.grok/memory`，但网关捕获会直接写 ai-memory；这类用户仍然
  // 必须走末尾的向量补算。不能在检查 Grok 源目录时提前 return。
  let sourceFiles = []
  try {
    await fs.access(memDir)
    sourceFiles = await walkMd(memDir)
  } catch {
    /* 没有 Grok 原生记忆源；继续做 ai-memory 向量补算 */
  }

  const statePath = path.join(MEMORY_ROOT, uid, 'grok-sync-state.json')
  let state = { files: {} }
  try {
    state = JSON.parse(await fs.readFile(statePath, 'utf8'))
    if (!state.files) state.files = {}
  } catch {
    /* 首次同步 */
  }

  let synced = 0
  let quarantined = 0
  let skipped = 0
  for (const rel of sourceFiles) {
    try {
      const full = path.join(memDir, rel)
      const st = await fs.stat(full)
      if (st.size > MAX_FILE_BYTES) {
        skipped += 1
        continue
      }
      const content = await fs.readFile(full, 'utf8')
      if (!content.trim()) {
        skipped += 1
        continue
      }
      const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 16)
      if (state.files[rel]?.hash === hash) {
        skipped += 1
        continue
      }
      // H-D1 防回环：剥掉导出腿写入的 h-export 托管区（那是 ai-memory 自己的
      // _global 物化视图，回灌等于自我回声）。剥完没有实质内容 → 记账跳过，
      // 不产生空镜像页。hash 记原始内容（增量判定以文件真实状态为准）。
      const { stripExportBlock, hasSubstance } = await import('./memory-export.mjs')
      const stripped = stripExportBlock(content)
      const importBody = stripped.hadBlock ? stripped.body : content
      if (stripped.hadBlock && !hasSubstance(importBody)) {
        state.files[rel] = { hash, exportOnly: true, at: new Date().toISOString() }
        skipped += 1
        continue
      }
      const hr = classifyHr(importBody)
      if (hr.length) {
        state.files[rel] = { hash, quarantined: hr, at: new Date().toISOString() }
        quarantined += 1
        log('memory sync quarantine', uid, rel, `hit=${hr.join(',')}`)
        continue
      }
      const tier = rel.includes(`${path.sep}sessions${path.sep}`) ? 'episodic' : 'semantic'
      await mcpWritePage(mem, {
        wikiPath: `grok/${rel.split(path.sep).join('/')}`,
        body: scrubSecrets(importBody),
        tier,
      })
      state.files[rel] = { hash, at: new Date().toISOString() }
      synced += 1
    } catch (err) {
      log('memory sync file fail', uid, rel, String(err.message || err).slice(0, 140))
    }
  }

  try {
    await fs.writeFile(statePath, JSON.stringify(state, null, 1), { mode: 0o600 })
  } catch (err) {
    log('memory sync state fail', uid, String(err.message || err).slice(0, 120))
  }

  // 补向量：整页覆盖会把新版本的向量丢掉（见文件头），这里显式补回来。
  // 失败不影响同步本身的结果——内容已经进库了，只是暂时检索不到，
  // 下一轮还会再试。但**必须记日志**，否则又变成静默失效。
  let embedded = 0
  try {
    const r = await backfillEmbeddings(uid, mem, {
      workspace: MEMORY_WORKSPACE,
      project: MEMORY_PROJECT,
      log,
    })
    embedded = r.embedded || 0
    if (!r.ok) log('memory sync embed skip', uid, r.reason || '')
    else log('memory sync embed', uid, `新增向量 ${embedded} 页`)
  } catch (err) {
    log('memory sync embed fail', uid, String(err.message || err).slice(0, 140))
  }

  return { ok: true, synced, quarantined, skipped, embedded }
}
