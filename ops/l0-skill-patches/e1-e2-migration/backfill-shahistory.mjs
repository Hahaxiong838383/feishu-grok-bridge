#!/usr/bin/env node
/**
 * 回填 platform/org skill 的 shaHistory（2026-07-30，配套 forkIsPristine 机制）。
 * 数据源：本机 skills.json.bak-* 历史快照里同名 skill 的 sha。
 * 有了它，"内容曾追平过某版共享版"的 fork 才能被判成未修改并自动跟随。
 * 用法：sudo -u h-control node backfill-shahistory.mjs <--dry-run|--apply> <stamp>
 */
import fs from 'node:fs'
import path from 'node:path'

const DIR = '/srv/h-control/data'
const F = path.join(DIR, 'skills.json')
const MAX = 30
const [, , mode, stamp] = process.argv

const j = JSON.parse(fs.readFileSync(F, 'utf8'))
const hist = new Map()
const snaps = fs.readdirSync(DIR).filter((f) => f.startsWith('skills.json.bak-')).sort()
for (const f of snaps) {
  try {
    const old = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))
    for (const [k, s] of Object.entries(old.skills || {})) {
      if (s.layer !== 'platform' && !String(s.layer).startsWith('org:')) continue
      if (!hist.has(k)) hist.set(k, [])
      const arr = hist.get(k)
      if (!arr.includes(s.sha256)) arr.push(s.sha256)
    }
  } catch {}
}
let touched = 0
for (const [k, s] of Object.entries(j.skills)) {
  if (s.layer !== 'platform' && !String(s.layer).startsWith('org:')) continue
  const past = (hist.get(k) || []).filter((x) => x !== s.sha256)
  if (!past.length) continue
  const merged = [...new Set([...(Array.isArray(s.shaHistory) ? s.shaHistory : []), ...past.reverse()])].slice(0, MAX)
  if (JSON.stringify(merged) === JSON.stringify(s.shaHistory || [])) continue
  s.shaHistory = merged
  touched += 1
  console.log(`  ✓ ${k}: ${merged.length} 个历史版本`)
}
console.log(`== ${touched} 个 skill 回填了 shaHistory（扫了 ${snaps.length} 个快照）`)
if (mode !== '--apply') { console.log('(dry-run)'); process.exit(0) }
if (!stamp) { console.error('!! 需要 stamp'); process.exit(9) }
fs.copyFileSync(F, `${F}.bak-${stamp}`)
const tmp = `${F}.tmp-${stamp}`
fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 })
fs.renameSync(tmp, F)
console.log(`== 已写盘，备份 .bak-${stamp}`)
