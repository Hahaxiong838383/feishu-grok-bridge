#!/usr/bin/env node
/**
 * 把「内容追平过某版 L0、但 sourceSha 记账落后」的 fork 追平到最新 L0
 * （2026-07-30 晚，川哥要求全用户效果一致）。
 *
 * 背景：线上 refreshPristineForks 用 origin.sourceSha 判 pristine，一旦记账
 * 落后于正文（历史上绕过 upsertContent 直改过 skills.json 就会这样），它就把
 * fork 判成"用户改过"并**永久停止跟随** → 该用户的 skill 冻在旧版。
 * 实测杨平的 lark-schedule-collab 冻在 279 行版，缺会议室选房规则与描述两步法，
 * 所以她的 Bot 约日程效果与别人不同。
 *
 * 安全判据（关键）：只有当 fork 的**去注释正文 sha** 命中「当前 L0」或
 * 「任一历史快照(.bak-*)里的同名 L0」时，才认定用户未修改、可以安全覆盖。
 * 命不中一律跳过并列出——那可能是真的用户改动，绝不擅自覆盖。
 *
 * 用法：sudo -u h-control node align-forks.mjs <--dry-run|--apply> <stamp>
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const DIR = '/srv/h-control/data'
const F = path.join(DIR, 'skills.json')
const [, , mode, stamp] = process.argv

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n?---[ \t]*\r?\n?/
const NOTE_RE = /^<!--\r?\n复制自 H 平台共享 skill[\s\S]*?-->\r?\n?/
const sha256Text = (c) => crypto.createHash('sha256').update(Buffer.from(c, 'utf8')).digest('hex')

function stripForkNote(content) {
  const source = String(content || '')
  const fm = source.match(FRONTMATTER_RE)?.[0] || ''
  const rest = source.slice(fm.length)
  const note = rest.match(NOTE_RE)
  return note ? fm + rest.slice(note[0].length) : source
}

/** 收集每个 skill 名在历史快照里出现过的所有 L0 sha（含当前） */
function historicalShas(j) {
  const map = new Map()
  const add = (name, sha) => {
    if (!map.has(name)) map.set(name, new Set())
    map.get(name).add(sha)
  }
  for (const [k, s] of Object.entries(j.skills)) {
    if (s.layer === 'platform') add(k, s.sha256)
  }
  for (const f of fs.readdirSync(DIR)) {
    if (!f.startsWith('skills.json.bak-')) continue
    try {
      const old = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))
      for (const [k, s] of Object.entries(old.skills || {})) {
        if (s.layer === 'platform') add(k, s.sha256)
      }
    } catch {
      // 坏备份跳过，不影响判定（只会让判据更严）
    }
  }
  return map
}

/** 逐字复刻 live skills-store 的 buildForkContent */
function buildForkContent(src, layerLabel, copiedAt, syncedAt) {
  const copiedLabel = new Date(copiedAt).toISOString().slice(0, 16).replace('T', ' ')
  const syncedLabel = syncedAt
    ? ` · 最近同步: ${new Date(syncedAt).toISOString().slice(0, 16).replace('T', ' ')}`
    : ''
  const note = `<!--
复制自 H 平台共享 skill「${src.name}」（${layerLabel}）
原版 sha256: ${src.sha256.slice(0, 12)} · 复制时间: ${copiedLabel}${syncedLabel}
这是你的个人副本：未修改时自动跟随共享版；一旦修改正文即停止自动同步。
-->
`
  const m = src.content.match(FRONTMATTER_RE)
  return m ? src.content.slice(0, m[0].length) + note + src.content.slice(m[0].length) : note + src.content
}

function layerLabelOf(layer) {
  if (layer === 'platform') return '系统全局层'
  if (String(layer).startsWith('org:')) return `公司部门层·${String(layer).slice(4)}`
  return '共享'
}

const j = JSON.parse(fs.readFileSync(F, 'utf8'))
const hist = historicalShas(j)
const now = new Date().toISOString()
const aligned = []
const upToDate = []
const skipped = []

for (const [key, fork] of Object.entries(j.skills)) {
  const o = fork.origin || {}
  if (o.type !== 'fork') continue
  const srcKey = o.sourceUrl
  const src = j.skills[srcKey]
  if (!src) {
    skipped.push([key, '源 skill 不存在'])
    continue
  }
  const bodySha = sha256Text(stripForkNote(fork.content))
  if (bodySha === src.sha256) {
    // 正文已是最新，只需把记账修正（消除下次误判）
    if (String(o.sourceSha || '').toLowerCase() !== src.sha256) {
      fork.origin = { ...o, sourceSha: src.sha256, tracking: 'pristine' }
      fork.updatedAt = now
      upToDate.push([key, '正文已最新，修正 sourceSha 记账'])
    }
    continue
  }
  const known = hist.get(srcKey)
  const isKnownOldVersion = known && known.has(bodySha)
  if (!isKnownOldVersion) {
    skipped.push([key, `正文 sha ${bodySha.slice(0, 12)} 不属于任何已知 L0 版本 → 视为用户真实改动，不覆盖`])
    continue
  }
  const content = buildForkContent(src, layerLabelOf(src.layer), fork.addedAt || now, now)
  fork.content = content
  fork.sha256 = sha256Text(content)
  fork.size = Buffer.byteLength(content, 'utf8')
  fork.description = src.description || ''
  fork.summaryZh = src.summaryZh || ''
  fork.url = src.url || ''
  fork.origin = { ...o, sourceSha: src.sha256, tracking: 'pristine' }
  fork.updatedAt = now
  fork.installedAt = null
  fork.installedSha = null
  aligned.push([key, `${bodySha.slice(0, 12)} → ${src.sha256.slice(0, 12)}`])
}

console.log(`== 追平（正文命中历史 L0 = 用户未改）: ${aligned.length}`)
for (const [k, d] of aligned) console.log('   ✓', k, d)
console.log(`== 仅修记账（正文本已最新）: ${upToDate.length}`)
for (const [k, d] of upToDate) console.log('   ·', k, d)
console.log(`== 跳过（疑似真实用户改动，保留原样）: ${skipped.length}`)
for (const [k, d] of skipped) console.log('   !', k, d)

if (mode !== '--apply') {
  console.log('\n(dry-run，未写盘)')
  process.exit(0)
}
if (!aligned.length && !upToDate.length) {
  console.log('\n无需写盘')
  process.exit(0)
}
if (!stamp) {
  console.error('!! 需要 stamp')
  process.exit(9)
}
fs.copyFileSync(F, `${F}.bak-${stamp}`)
const tmp = `${F}.tmp-${stamp}`
fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 })
fs.renameSync(tmp, F)
console.log(`\n== 已写盘（600），备份 .bak-${stamp}；调用方需 restart h-control`)
