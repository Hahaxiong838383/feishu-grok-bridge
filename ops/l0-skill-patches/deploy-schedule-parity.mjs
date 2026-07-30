#!/usr/bin/env node
/**
 * 补齐 L0 lark-schedule-collab 与 owner 侧的能力差距（2026-07-30）。
 *
 * 起因：owner Bot（沙箱外）与登记用户 Bot（沙箱内）跑同一"代约日程"任务效果差别很大。
 * 根因：共享版 116 行 vs owner 私有版 255 行——时间换算、patch 用法、邀人规则、
 * 回读清单、汇报口径、多日行程、反模式全缺，且缺 references/description-bro-p2.md。
 * 排除项：时区（两边都 Asia/Shanghai）、代理（沙箱内外都能连飞书，176~222ms）。
 *
 * 补进去的内容已脱敏：去掉具体人名、会议室楼层、业务案例编号，换成通用表述。
 *
 * 用法：node deploy-schedule-parity.mjs <append.md 路径> <fileStamp>
 * 之后调用方需：chown/chmod + restart h-control（内存缓存）。
 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const FILE = '/srv/h-control/data/skills.json'
const NAME = 'lark-schedule-collab'
const [, , appendPath, fileStamp] = process.argv
if (!appendPath || !fileStamp) { console.error('!! 需要 appendPath 与 fileStamp'); process.exit(9) }

const APPEND = fs.readFileSync(appendPath, 'utf8')
const MARKER = '与 owner 侧对齐补齐的部分'
const sha = (s) => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex')

const j = JSON.parse(fs.readFileSync(FILE, 'utf8'))
fs.copyFileSync(FILE, `${FILE}.bak-${fileStamp}`)
console.log('备份 →', `${FILE}.bak-${fileStamp}`)

let touched = 0
const keys = Object.keys(j.skills).filter((k) => k === NAME || k.endsWith(`/${NAME}`))
console.log('目标记录:', keys.join(', ') || '(无)')

for (const k of keys) {
  const s = j.skills[k]
  if (s.content.includes(MARKER)) { console.log(`  == ${k}: 已补过（幂等跳过）`); continue }
  const before = s.content.length
  s.content = `${s.content.replace(/\s+$/, '')}\n${APPEND}`
  s.sha256 = sha(s.content)
  s.size = Buffer.byteLength(s.content, 'utf8')
  // fork 头部注释里的「原版 sha」要跟着源走，否则注释在说谎
  if (k.includes('/')) {
    const src = j.skills[NAME]
    if (src) s.content = s.content.replace(/原版 sha256: [a-f0-9]{6,64}/, `原版 sha256: ${src.sha256.slice(0, 12)}`)
    s.sha256 = sha(s.content)
    s.size = Buffer.byteLength(s.content, 'utf8')
  }
  touched += 1
  console.log(`  ✓ ${k}: ${before} → ${s.content.length} chars, sha=${s.sha256.slice(0, 12)}`)
}

// fork 的「原版 sha」必须指向补完后的 L0 sha —— 上面循环里若 fork 先于源处理会取到旧值，
// 这里统一再对齐一次（顺序无关，避免又留下一处说谎的注释）。
for (const k of keys.filter((x) => x.includes('/'))) {
  const s = j.skills[k]
  const src = j.skills[NAME]
  if (!src) continue
  const want = src.sha256.slice(0, 12)
  const m = s.content.match(/原版 sha256: ([a-f0-9]{6,64})/)
  if (m && m[1] !== want) {
    s.content = s.content.replace(/原版 sha256: [a-f0-9]{6,64}/, `原版 sha256: ${want}`)
    s.sha256 = sha(s.content)
    s.size = Buffer.byteLength(s.content, 'utf8')
    console.log(`  ✓ ${k}: fork 注释原版 sha 对齐 → ${want}`)
  }
}

if (touched === 0) { console.log('== 无改动'); process.exit(0) }
const tmp = `${FILE}.tmp-${fileStamp}`
fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 })
fs.renameSync(tmp, FILE)
console.log(`== 已写盘（mode 600），${touched} 条更新`)
console.log('!! 调用方务必：chown h-control:h-control + systemctl restart h-control')
