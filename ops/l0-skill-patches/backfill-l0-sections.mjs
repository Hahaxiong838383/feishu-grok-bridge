#!/usr/bin/env node
/**
 * 任务2：把 owner 侧缺失的**通用**章节补进 L0（2026-07-30，川哥拍板"7 个都审"）。
 *
 * 逐 skill 审过的结论（见 PLAN 里每项的 why）：
 *  - lark-im / lark-drive：缺的是 lark-cli 官方标准章节与通用技术要点 → 全搬
 *  - lark-doc / lark-whiteboard：缺的是 🔴 红线，内容通用 → 搬，去掉私有规则编号
 *  - lark-wiki：权限表/API Resources 搬；「管理侧常用父节点」含具体节点 token → 不搬
 *  - feishu-channel-rules：内容通用、编号私有 → 搬并去编号
 *  - feishu-mcp：缺的主要是「FUTURUS 知识库归档闭环」等公司内部流程 → 不搬
 *
 * 脱敏：去掉私有规则编号引用（R2x/LR0x）、公司名，并拦真实 ID / 本地路径。
 * 运行在控制面（skills.json 所在机）。改完调用方须 chown + restart h-control。
 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const SKILLS_JSON = '/srv/h-control/data/skills.json'
const OWNER = '/home/chuan/.grok/skills'   // 仅当脚本跑在 dev198 时可读；否则用 --sections-file
const [, , mode, fileStamp, sectionsFile] = process.argv

const PLAN = {
  'lark-im': { all: true, why: 'lark-cli 官方标准章节整块缺失' },
  'lark-drive': { all: true, why: '通用技术要点（权限/评论口径/批量选择）' },
  'lark-doc': { titles: ['表格内只写纯人名', '架构/系统图画板'], why: '通用文档规范红线' },
  'lark-whiteboard': { titles: ['落位红线'], why: '通用画板落位规则' },
  'lark-wiki': { titles: ['权限表', 'API Resources'], skip: ['管理侧常用父节点'], why: '权限与 API 通用；父节点含具体 token 不搬' },
  'feishu-channel-rules': { all: true, why: '内容通用，编号私有（脱敏去编号）' },
  'feishu-mcp': { titles: [], why: '缺失主要是 FUTURUS 公司内部归档流程，不搬' },
}

const DIRTY = /ou_[0-9a-f]{32}|omm_[0-9a-f]{16,}|川哥|信阳|P003|mycc\/|CD83|FUTURUS/i
const sanitize = (t) =>
  t
    .replace(/（\s*全局\s*R\d+[^）]*）/g, '')          // （全局 R23 · …）
    .replace(/（\s*R\d+\s*）/g, '')                     // （R27）
    .replace(/[（(]\s*(全局|管理)?\s*(R\d+|LR\d+)([ ·/、]+(R\d+|LR\d+))*\s*[)）]/g, '')
    .replace(/\s*·\s*(R\d+|LR\d+)(\s*·\s*(R\d+|LR\d+))*/g, '')
    .replace(/\b(全局|管理)\s*(R\d+|LR\d+)\b/g, '相关平台规则')
    .replace(/\b(R\d+|LR\d+)\b/g, '相关规则')
    .replace(/FUTURUS/gi, '公司')
    .replace(/[ \t]+$/gm, '')

/** 按二~四级标题切段 */
function sections(md) {
  const lines = md.split('\n')
  const out = []
  let cur = null
  for (let i = 0; i < lines.length; i += 1) {
    if (/^#{2,4} /.test(lines[i])) {
      if (cur) out.push(cur)
      cur = { title: lines[i].replace(/\s+$/, ''), body: [lines[i]] }
    } else if (cur) cur.body.push(lines[i])
  }
  if (cur) out.push(cur)
  return out
}

const j = JSON.parse(fs.readFileSync(SKILLS_JSON, 'utf8'))
const src = sectionsFile ? JSON.parse(fs.readFileSync(sectionsFile, 'utf8')) : null

let report = []
let touched = 0
for (const [name, plan] of Object.entries(PLAN)) {
  const rec = j.skills?.[name]
  if (!rec) { report.push(`  -- ${name}: L0 无此 skill`); continue }
  const ownerMd = src ? src[name] : (() => {
    try { return fs.readFileSync(`${OWNER}/${name}/SKILL.md`, 'utf8') } catch { return null }
  })()
  if (!ownerMd) { report.push(`  !! ${name}: 读不到 owner 版`); continue }

  const have = new Set(sections(rec.content).map((s) => s.title.replace(/\s+/g, '')))
  const picked = []
  for (const sec of sections(ownerMd)) {
    const key = sec.title.replace(/\s+/g, '')
    if (have.has(key)) continue
    if (plan.skip?.some((k) => sec.title.includes(k))) { report.push(`     跳过(计划内) ${sec.title.slice(0, 40)}`); continue }
    if (!plan.all && !plan.titles?.some((k) => sec.title.includes(k))) continue
    const body = sanitize(sec.body.join('\n'))
    if (DIRTY.test(body)) { report.push(`     跳过(脏词) ${sec.title.slice(0, 40)}`); continue }
    picked.push(body)
  }
  if (!picked.length) { report.push(`  == ${name}: 无需补（${plan.why}）`); continue }

  const MARK = '## 与 owner 侧对齐补齐的章节'
  if (rec.content.includes(MARK)) { report.push(`  == ${name}: 已补过（幂等）`); continue }
  const add = `\n\n---\n\n${MARK}\n\n> 2026-07-30 沙箱内外能力对等：以下章节 owner 侧有、共享层缺，已脱敏补入。\n\n${picked.join('\n')}\n`
  const before = rec.content.length
  rec.content = rec.content.replace(/\s+$/, '') + add
  rec.sha256 = crypto.createHash('sha256').update(Buffer.from(rec.content, 'utf8')).digest('hex')
  rec.size = Buffer.byteLength(rec.content, 'utf8')
  touched += 1
  report.push(`  ✓ ${name}: +${picked.length} 段, ${before}→${rec.content.length} chars (${plan.why})`)

  // fork 副本同步补
  for (const k of Object.keys(j.skills).filter((x) => x.endsWith(`/${name}`))) {
    const f = j.skills[k]
    if (f.content.includes(MARK)) continue
    f.content = f.content.replace(/\s+$/, '') + add
    f.content = f.content.replace(/原版 sha256: [a-f0-9]{6,64}/, `原版 sha256: ${rec.sha256.slice(0, 12)}`)
    f.sha256 = crypto.createHash('sha256').update(Buffer.from(f.content, 'utf8')).digest('hex')
    f.size = Buffer.byteLength(f.content, 'utf8')
    report.push(`     ↳ fork ${k} 同步`)
  }
}

console.log(report.join('\n'))
console.log(`\n== ${touched} 个 skill 待更新`)
if (mode !== '--apply') { console.log('（dry-run，未写盘。加 --apply 生效）'); process.exit(0) }
if (!fileStamp) { console.error('!! --apply 需要 fileStamp'); process.exit(9) }
fs.copyFileSync(SKILLS_JSON, `${SKILLS_JSON}.bak-${fileStamp}`)
const tmp = `${SKILLS_JSON}.tmp-${fileStamp}`
fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 })
fs.renameSync(tmp, SKILLS_JSON)
console.log(`== 已写盘（mode 600），备份 .bak-${fileStamp}`)
console.log('!! 务必：chown h-control:h-control + systemctl restart h-control')
