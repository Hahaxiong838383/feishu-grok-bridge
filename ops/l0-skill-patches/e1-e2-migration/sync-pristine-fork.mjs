#!/usr/bin/env node
/**
 * 手工同步一个 pristine fork（直写 skills.json 的配套纪律：绕过 upsertContent
 * 后 refreshPristineForks 不会自动跑，这里按 live buildForkContent 的**逐字格式**
 * 补齐）。只处理已验证「去注释正文 sha == 记录的原版 sha」的 fork；改过的绝不碰。
 *
 * 本次对象：user:u-01481f4a32/lark-calendar（已验证 pristine，原版 34463824d741
 * → 当前 L0 e07eaa2646c6）。
 * 用法：sudo -u h-control node sync-pristine-fork.mjs <--dry-run|--apply> <stamp>
 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const F = '/srv/h-control/data/skills.json'
const FORK_KEY = 'user:u-01481f4a32/lark-calendar'
const SRC_KEY = 'lark-calendar'
const EXPECT_PRISTINE_SHA = '34463824d741'
const [, , mode, stamp] = process.argv

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n?---[ \t]*\r?\n?/
const sha256Text = (c) => crypto.createHash('sha256').update(Buffer.from(c, 'utf8')).digest('hex')

const j = JSON.parse(fs.readFileSync(F, 'utf8'))
const fork = j.skills[FORK_KEY]
const src = j.skills[SRC_KEY]
if (!fork || !src) {
  console.error('!! fork 或源不存在')
  process.exit(2)
}
// 复核 pristine（不信任上一轮读数，写前再验一次）
const fm = fork.content.match(FRONTMATTER_RE)?.[0] || ''
const rest = fork.content.slice(fm.length)
const note = rest.match(/^<!--\r?\n复制自 H 平台共享 skill[\s\S]*?-->\r?\n?/)
const body = note ? fm + rest.slice(note[0].length) : fork.content
if (!sha256Text(body).startsWith(EXPECT_PRISTINE_SHA)) {
  console.error('!! fork 正文与记录的原版 sha 不符（可能已被用户修改），停手')
  process.exit(3)
}

// 逐字复刻 live buildForkContent
const copiedAt = fork.addedAt || new Date().toISOString()
const copiedLabel = new Date(copiedAt).toISOString().slice(0, 16).replace('T', ' ')
const syncedLabel = ` · 最近同步: ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`
const newNote = `<!--
复制自 H 平台共享 skill「${src.name}」（系统全局层）
原版 sha256: ${src.sha256.slice(0, 12)} · 复制时间: ${copiedLabel}${syncedLabel}
这是你的个人副本：未修改时自动跟随共享版；一旦修改正文即停止自动同步。
-->
`
const m = src.content.match(FRONTMATTER_RE)
const newContent = m
  ? src.content.slice(0, m[0].length) + newNote + src.content.slice(m[0].length)
  : newNote + src.content

console.log(`fork 旧 sha=${fork.sha256.slice(0, 12)} → 新 sha=${sha256Text(newContent).slice(0, 12)}（源 ${src.sha256.slice(0, 12)}）`)
if (mode !== '--apply') {
  console.log('(dry-run)')
  process.exit(0)
}
if (!stamp) {
  console.error('!! 需要 stamp')
  process.exit(9)
}
fs.copyFileSync(F, `${F}.bak-${stamp}`)
fork.content = newContent
fork.sha256 = sha256Text(newContent)
fork.size = Buffer.byteLength(newContent, 'utf8')
fork.description = src.description || ''
fork.summaryZh = src.summaryZh || ''
fork.url = src.url || ''
fork.origin = { ...fork.origin, sourceSha: src.sha256, tracking: 'pristine' }
fork.updatedAt = new Date().toISOString()
fork.installedAt = null
fork.installedSha = null
const tmp = `${F}.tmp-${stamp}`
fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 })
fs.renameSync(tmp, F)
console.log(`== 已写盘，备份 .bak-${stamp}；调用方需 restart h-control`)
