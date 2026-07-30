#!/usr/bin/env node
/**
 * 任务2 第二轮（川哥两条纠正，2026-07-30）：
 *  ① feishu-mcp 的「公司知识库归档闭环」等章节要搬 —— 这个平台本来就是公司内部用的，
 *     公司名是共同上下文不是隐私。故放行 FUTURUS，只拦真实个人标识与本地路径。
 *  ② lark-wiki 的「管理侧常用父节点」：真实 token 不下发，但要留占位 + 查法说明，
 *     确保 Bot 看得懂、照着做 → 用手写脱敏版（wiki-append.md）整段替换。
 *
 * 用法：node backfill-round2.mjs <--dry-run|--apply> <fileStamp> <owner-sections.json> <wiki-append.md>
 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const SKILLS_JSON = '/srv/h-control/data/skills.json'
const [, , mode, fileStamp, sectionsFile, wikiAppendFile] = process.argv
if (!sectionsFile || !wikiAppendFile) { console.error('!! 需要 sectionsFile 与 wikiAppendFile'); process.exit(9) }

const MARK = '## 与 owner 侧对齐补齐的章节'
// 放行公司名（同一家公司的多租户）；仍拦真实个人标识、真实资源 token、本地路径
const DIRTY = /ou_[0-9a-f]{32}|omm_[0-9a-f]{16,}|川哥|信阳|P003|mycc\//i
const sanitize = (t) =>
  t
    .replace(/（\s*全局\s*R\d+[^）]*）/g, '')
    .replace(/（\s*R\d+\s*）/g, '')
    .replace(/\s*·\s*(R\d+|LR\d+)(\s*·\s*(R\d+|LR\d+))*/g, '')
    .replace(/\b(全局|管理)\s*(R\d+|LR\d+)\b/g, '相关平台规则')
    .replace(/\b(R\d+|LR\d+)\b/g, '相关规则')
    .replace(/[ \t]+$/gm, '')

function sections(md) {
  const lines = md.split('\n'); const out = []; let cur = null
  for (const ln of lines) {
    if (/^#{2,4} /.test(ln)) { if (cur) out.push(cur); cur = { title: ln.trimEnd(), body: [ln] } }
    else if (cur) cur.body.push(ln)
  }
  if (cur) out.push(cur)
  return out
}

const j = JSON.parse(fs.readFileSync(SKILLS_JSON, 'utf8'))
const src = JSON.parse(fs.readFileSync(sectionsFile, 'utf8'))
const wikiAppend = fs.readFileSync(wikiAppendFile, 'utf8')
const log = []
let touched = 0

const applyTo = (name, addText, note) => {
  const rec = j.skills?.[name]
  if (!rec) { log.push(`  -- ${name}: L0 无此 skill`); return }
  if (rec.content.includes(MARK)) { log.push(`  == ${name}: 已含补齐段（幂等跳过）`); return }
  const before = rec.content.length
  rec.content = rec.content.replace(/\s+$/, '') + addText
  rec.sha256 = crypto.createHash('sha256').update(Buffer.from(rec.content, 'utf8')).digest('hex')
  rec.size = Buffer.byteLength(rec.content, 'utf8')
  touched += 1
  log.push(`  ✓ ${name}: ${before}→${rec.content.length} chars (${note})`)
  for (const k of Object.keys(j.skills).filter((x) => x.endsWith(`/${name}`))) {
    const f = j.skills[k]
    if (f.content.includes(MARK)) continue
    f.content = f.content.replace(/\s+$/, '') + addText
    f.content = f.content.replace(/原版 sha256: [a-f0-9]{6,64}/, `原版 sha256: ${rec.sha256.slice(0, 12)}`)
    f.sha256 = crypto.createHash('sha256').update(Buffer.from(f.content, 'utf8')).digest('hex')
    f.size = Buffer.byteLength(f.content, 'utf8')
    log.push(`     ↳ fork ${k} 同步`)
  }
}

// ── ① feishu-mcp：搬 L0 完全没有的章节（公司名放行）
{
  const name = 'feishu-mcp'
  const rec = j.skills?.[name]
  const ownerMd = src[name]
  if (rec && ownerMd) {
    const have = new Set(sections(rec.content).map((s) => s.title.replace(/\s+/g, '')))
    const picked = []
    for (const sec of sections(ownerMd)) {
      if (have.has(sec.title.replace(/\s+/g, ''))) continue
      const body = sanitize(sec.body.join('\n'))
      if (DIRTY.test(body)) { log.push(`     跳过(脏词) ${name} / ${sec.title.slice(0, 40)}`); continue }
      picked.push(body)
    }
    if (picked.length) {
      applyTo(name, `\n\n---\n\n${MARK}\n\n> 2026-07-30 沙箱内外能力对等：以下章节 owner 侧有、共享层缺，已补入（公司内部流程属共同上下文，保留）。\n\n${picked.join('\n')}\n`,
        `+${picked.length} 段（含公司知识库归档闭环）`)
    } else log.push(`  == ${name}: 无可补段`)
  }
}

// ── ② lark-wiki：整段用手写脱敏版（真实 token 占位 + 查法）
applyTo('lark-wiki', `\n${wikiAppend}`, '手写脱敏版：token 占位 + 自查命令')

console.log(log.join('\n'))
console.log(`\n== ${touched} 个 skill 待更新`)
if (mode !== '--apply') { console.log('（dry-run）'); process.exit(0) }
fs.copyFileSync(SKILLS_JSON, `${SKILLS_JSON}.bak-${fileStamp}`)
const tmp = `${SKILLS_JSON}.tmp-${fileStamp}`
fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 })
fs.renameSync(tmp, SKILLS_JSON)
console.log(`== 已写盘（600），备份 .bak-${fileStamp}`)
