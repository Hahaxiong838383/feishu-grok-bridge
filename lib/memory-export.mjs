/**
 * H-D1 · 反向导出腿：ai-memory `_global`（用户常驻偏好）→ grok 原生 global
 * MEMORY.md（物化视图）。与 memory-sync 的导入腿互补，构成「原生自动捕获 →
 * ai-memory 汇聚 → 精华回灌原生」的双向协作。
 *
 * ── 为什么可行（官方接口 + 真机探针 PASS）────────────────────────────
 * grok 手册明文支持外部直改 memory 文件（watcher + session 启动全量重扫）。
 * 2026-08-02 三轮真机探针实证：外部写入 → 新进程 → memory_search score 1.00。
 * 完整调研：docs/architecture/2026-08-02-memory-reverse-flow-and-truth-reconciliation.md
 *
 * ── 四个坑决定的写法（每条都是真机换来的，勿"优化"回去）────────────────
 * 1. 落点只能是 global MEMORY.md 本体：grok 的 list_memory_files 白名单只认
 *    global/workspace MEMORY.md + sessions/*.md，独立文件名进不了启动重扫；
 *    workspace 文件会被 dream 整体重写；sessions 会被 dream 消化删除。
 * 2. 整文件重写、剔除脚手架标记行：chunk trimmed <500B 且含
 *    "Add any cross-project preferences here" 等标记 → 搜索时整 chunk 被
 *    is_scaffold_template 连坐滤掉。追加式写法已实测不可用。
 * 3. 每条带 ASCII 锚（页 path）：FTS5 unicode61 把整段中文压成单 token，
 *    纯中文行原生检索不到；path 是 ASCII slug，天然可检索。
 * 4. 防回环：导出区包在 EXPORT_BEGIN/END 注释内，memory-sync 导入侧用
 *    stripExportBlock 剥掉后再入库，否则 _global 内容会以 grok/MEMORY.md
 *    镜像页的身份二次入库（自我回声）。
 *
 * ── fail-safe 纪律 ─────────────────────────────────────────────────
 * 读 ai-memory 失败（服务挂/库锁）时**绝不动现有文件**——宁可视图旧一轮，
 * 不能把已导出的偏好清空（错误处理红线：不吞错、不按成功路径记账）。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

import { writeSourceFile } from './memory-sync.mjs'

const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'

export const EXPORT_BEGIN = '<!-- h-export:begin 平台从 ai-memory 常驻偏好同步的视图；手改会被覆盖，改偏好请直接告诉助手或去用户后台 -->'
export const EXPORT_END = '<!-- h-export:end -->'
/** 简短 marker（剥离时兼容旧/变体前缀，只认锚词） */
const BEGIN_ANCHOR = '<!-- h-export:begin'
const END_ANCHOR = '<!-- h-export:end'

/** 导出块体积上限：控制 chunk 数（grok 1600 字符/chunk，注入 top-6）。 */
const EXPORT_MAX_CHARS = 6_000
/** 单页正文在导出行里的截断上限。 */
const PAGE_MAX_CHARS = 600

/**
 * grok 初始脚手架的可识别行（逐行精确剔除）。
 * ⚠️ 必须剔：含 "Add any cross-project preferences here" 的文件会触发
 * is_scaffold_template 连坐过滤（<500B 时整 chunk 检索不到）。
 */
const SCAFFOLD_LINE_RES = [
  /^>\s*This file is automatically managed by Grok's memory system\.?\s*$/,
  /^>\s*You can also edit it manually\b.*$/,
  /^<!--\s*Add any cross-project preferences here\s*-->\s*$/,
]

/** _global 骨架说明页（memory-seed ensureGlobalScope 写的）里的固定说明句。 */
const SEED_NOISE_RES = [
  /^#\s*常驻个人偏好\s*$/,
  /^这里存放你的长期个人偏好[：:].*$/,
  /^对助手说「记住[：:].*$/,
  /^并在所有任务里生效。?\s*$/,
]

/**
 * 从文本中剥掉 h-export 托管区段（含 marker 行）。区段缺尾 marker 时整段
 * 视为托管（宁可少导入，不能把托管内容当用户内容回灌 ai-memory）。
 * @returns {{ body: string, hadBlock: boolean }}
 */
export function stripExportBlock(text) {
  const s = String(text || '')
  const i = s.indexOf(BEGIN_ANCHOR)
  if (i < 0) return { body: s, hadBlock: false }
  const j = s.indexOf(END_ANCHOR, i)
  if (j < 0) return { body: s.slice(0, i), hadBlock: true }
  const end = s.indexOf('-->', j)
  const cut = end >= 0 ? end + 3 : j + END_ANCHOR.length
  return { body: s.slice(0, i) + s.slice(cut), hadBlock: true }
}

/** 剔除 grok 脚手架行（保留其余外来内容）。 */
export function stripScaffoldLines(text) {
  return String(text || '')
    .split('\n')
    .filter((line) => !SCAFFOLD_LINE_RES.some((re) => re.test(line.trim())))
    .join('\n')
}

/** 是否有实质内容（非空、非标题、非 HTML 注释的行）。 */
export function hasSubstance(text) {
  return String(text || '')
    .split('\n')
    .some((raw) => {
      const line = raw.trim()
      if (!line) return false
      if (/^#{1,6}\s/.test(line) || /^#{1,6}$/.test(line)) return false
      if (/^<!--.*-->$/.test(line)) return false
      return true
    })
}

/**
 * MCP 兜底读 `_global` 页：memory_recent 拿 path 清单 → memory_read_page 逐页全文。
 * 为什么必须有：Mini 跑 node v22.12，`node:sqlite` 是带 flag 的实验模块，直读腿
 * 在那台机上 import 失败（2026-08-02 真机实锤，fail-safe 正确跳过但功能缺失）。
 * MCP 路径与 node 版本解耦，两站通用。返回形状已真机对撞（hits[].path / body）。
 */
async function readGlobalPagesViaMcp(mem) {
  const { mcpCall } = await import('./memory-sync.mjs')
  const unwrap = (r) => {
    const text = r?.content?.[0]?.text
    if (!text) throw new Error('mcp empty envelope')
    return JSON.parse(text)
  }
  const rec = unwrap(
    await mcpCall(mem, 'memory_recent', { workspace: 'default', project: GLOBAL_SCOPE, limit: 50 }),
  )
  const hits = Array.isArray(rec?.hits) ? rec.hits : null
  if (!hits) throw new Error('memory_recent 无 hits')
  const pages = []
  for (const h of hits) {
    if (!h?.path) continue
    const page = unwrap(
      await mcpCall(mem, 'memory_read_page', {
        path: h.path,
        workspace: 'default',
        project: GLOBAL_SCOPE,
      }),
    )
    pages.push({
      path: String(page.path || h.path),
      title: String(page.title || h.title || ''),
      body: String(page.body || ''),
    })
  }
  pages.sort((a, b) => (a.path < b.path ? -1 : 1))
  return pages
}

const GLOBAL_SCOPE = '_global'

/**
 * 读该用户 `_global` 的 latest 页（node:sqlite 只读直读，不打扰服务）。
 * @returns {Promise<{ok:true, pages:Array<{path:string,title:string,body:string}>}|{ok:false, reason:string}>}
 */
export async function readGlobalPages(uid) {
  const dbPath = path.join(MEMORY_ROOT, uid, 'db', 'memory.sqlite')
  try {
    await fs.access(dbPath)
  } catch {
    return { ok: false, reason: 'no db' }
  }
  let sqlite
  try {
    sqlite = await import('node:sqlite')
  } catch {
    return { ok: false, reason: 'node:sqlite unavailable' }
  }
  try {
    const con = new sqlite.DatabaseSync(dbPath, { readOnly: true })
    try {
      // 口径与 memory-health 对齐：workspace=default + project=_global
      const rows = con
        .prepare(
          `select p.path as path, p.title as title, p.body as body
             from pages p
             join projects j on j.id = p.project_id
             join workspaces w on w.id = p.workspace_id
            where p.is_latest = 1 and w.name = ? and j.name = ?
            order by p.path`,
        )
        .all('default', '_global')
      return {
        ok: true,
        pages: rows.map((r) => ({
          path: String(r.path || ''),
          title: String(r.title || ''),
          body: String(r.body || ''),
        })),
      }
    } finally {
      con.close()
    }
  } catch (err) {
    return { ok: false, reason: String(err?.message || err).slice(0, 80) }
  }
}

/** 页正文 → 导出用单块：剥 frontmatter/骨架说明句，压缩空行。 */
function cleanPageBody(body) {
  let text = String(body || '')
  const fm = /^---\n[\s\S]*?\n---\n?/.exec(text)
  if (fm) text = text.slice(fm[0].length)
  text = text
    .split('\n')
    .filter((line) => !SEED_NOISE_RES.some((re) => re.test(line.trim())))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text
}

/**
 * 组装导出块正文。每页一节：`### [<ascii path>] <title>` + 清洗后的正文。
 * path 作 ASCII 检索锚；超限从尾部整页丢弃（偏好页少，实际到不了上限）。
 */
export function buildExportBlock(pages) {
  const sections = []
  for (const p of pages) {
    const body = cleanPageBody(p.body)
    if (!hasSubstance(body)) continue
    const clipped = body.length > PAGE_MAX_CHARS ? `${body.slice(0, PAGE_MAX_CHARS)}…` : body
    const title = p.title && p.title !== p.path ? ` ${p.title}` : ''
    sections.push(`### [${p.path}]${title}\n\n${clipped}`)
  }
  if (!sections.length) return ''
  let out = `## 用户常驻偏好（来自 ai-memory，平台每任务保鲜）\n\n${sections.join('\n\n')}`
  while (out.length > EXPORT_MAX_CHARS && sections.length > 1) {
    sections.pop()
    out = `## 用户常驻偏好（来自 ai-memory，平台每任务保鲜）\n\n${sections.join('\n\n')}（超限截断）`
  }
  return out
}

/**
 * 幂等导出：重写该用户的 global MEMORY.md（托管区 + 保留的外来内容）。
 *
 * 语义矩阵：
 * - 无 .grok/memory 目录（kimi/omp）→ skipped，不建树
 * - 读 _global 失败 → ok:false，**不动现有文件**（fail-safe）
 * - _global 无实质内容：文件里有托管区 → 移除托管区保留其余；否则不动
 * - 有内容 → 整文件重写：`# Global Memory` + 托管区 + 外来内容（剥脚手架）
 *
 * @returns {Promise<{ok:boolean, changed?:boolean, pages?:number, chars?:number, skipped?:string, reason?:string}>}
 */
export async function ensureNativeExport(uid, { mem = null, log = () => {} } = {}) {
  const memDir = path.join(USERS_ROOT, uid, '.grok', 'memory')
  try {
    const st = await fs.stat(memDir)
    if (!st.isDirectory()) return { ok: true, skipped: 'no grok tree' }
  } catch {
    return { ok: true, skipped: 'no grok tree' }
  }

  let read = await readGlobalPages(uid)
  if (!read.ok && mem?.port && mem?.token) {
    // 直读腿不可用（如 Mini 的 node 22 无 node:sqlite）→ 走该实例 MCP 兜底
    const sqliteReason = read.reason || ''
    try {
      read = { ok: true, pages: await readGlobalPagesViaMcp(mem) }
      log('memory export via mcp', uid, `sqlite 不可用(${sqliteReason})，MCP 兜底`)
    } catch (err) {
      read = { ok: false, reason: `sqlite+mcp 双失败: ${String(err?.message || err).slice(0, 60)}` }
    }
  }
  if (!read.ok) {
    log('memory export read fail', uid, read.reason)
    return { ok: false, reason: read.reason }
  }

  const file = path.join(memDir, 'MEMORY.md')
  let cur = ''
  try {
    cur = await fs.readFile(file, 'utf8')
  } catch {
    /* 文件可能还不存在（grok 首跑才建脚手架）——照常生成 */
  }

  // 外来内容 = 现有文件剥掉托管区、剥掉脚手架行、剥掉顶部 H1（重建时统一加回）
  const foreignRaw = stripScaffoldLines(stripExportBlock(cur).body)
    .replace(/^#\s*Global Memory\s*\n?/, '')
    .trim()
  const foreign = hasSubstance(foreignRaw) ? foreignRaw : ''

  const block = buildExportBlock(read.pages)
  if (!block) {
    if (!stripExportBlock(cur).hadBlock) return { ok: true, changed: false, pages: 0 }
    // 之前导出过、现在 _global 清空了：移除托管区，保留外来内容
    const next = foreign ? `# Global Memory\n\n${foreign}\n` : `# Global Memory\n\n## Preferences\n\n<!-- Add any cross-project preferences here -->\n`
    if (next === cur) return { ok: true, changed: false, pages: 0 }
    await writeSourceFile(file, next)
    log('memory export removed', uid, '_global 已空，托管区撤除')
    return { ok: true, changed: true, pages: 0, chars: next.length }
  }

  const next = `# Global Memory\n\n${EXPORT_BEGIN}\n${block}\n${EXPORT_END}\n${foreign ? `\n${foreign}\n` : ''}`
  if (next === cur) return { ok: true, changed: false, pages: read.pages.length, chars: next.length }
  await writeSourceFile(file, next)
  log('memory export', uid, `pages=${read.pages.length} chars=${next.length}${foreign ? ' (+foreign)' : ''}`)
  return { ok: true, changed: true, pages: read.pages.length, chars: next.length }
}
