import fs from 'node:fs'
import crypto from 'node:crypto'
const F = '/srv/h-control/data/skills.json'
const [, , mode, stamp, addFile] = process.argv
const ADD = fs.readFileSync(addFile, 'utf8')
const MARK = '### 会议室（仅线下 · 公司楼内会）'
const j = JSON.parse(fs.readFileSync(F, 'utf8'))
let n = 0
for (const k of Object.keys(j.skills).filter((x) => x === 'lark-schedule-collab' || x.endsWith('/lark-schedule-collab'))) {
  const s = j.skills[k]
  if (s.content.includes(MARK)) { console.log(`  == ${k} 已含（幂等）`); continue }
  const b = s.content.length
  s.content = s.content.replace(/\s+$/, '') + '\n' + ADD
  s.sha256 = crypto.createHash('sha256').update(Buffer.from(s.content, 'utf8')).digest('hex')
  s.size = Buffer.byteLength(s.content, 'utf8')
  n += 1
  console.log(`  ✓ ${k}: ${b}→${s.content.length} chars`)
}
if (!n) { console.log('无改动'); process.exit(0) }
if (mode !== '--apply') { console.log('（dry-run）'); process.exit(0) }
fs.copyFileSync(F, `${F}.bak-${stamp}`)
fs.writeFileSync(`${F}.tmp-${stamp}`, JSON.stringify(j, null, 2), { mode: 0o600 })
fs.renameSync(`${F}.tmp-${stamp}`, F)
console.log(`== 已写盘，备份 .bak-${stamp}`)
