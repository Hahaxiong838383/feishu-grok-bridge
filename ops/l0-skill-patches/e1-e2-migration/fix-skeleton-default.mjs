#!/usr/bin/env node
/**
 * L0 lark-schedule-collab 补「一行流水账」反模式（2026-07-30 晚，川哥第三张截图）。
 *
 * 真机：某 Bot 在只读巡检里**完整答出**了 MODE/B/R/O1/O2/P2/C 骨架与两步法，
 * 但用户只说「要有议程」时，它写了一行「测试日程议程：1. … 2. … 3. …」。
 * 知识在、缺省行为不在。托管块已补硬规则；skill 这边把反模式写死，
 * 让"一行流水账"成为**明确的错误**而不是"简略风格"。
 *
 * 用法：sudo -u h-control node fix-skeleton-default.mjs <--dry-run|--apply> <stamp>
 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const F = '/srv/h-control/data/skills.json'
const [, , mode, stamp] = process.argv

const OLD = '- 只建标题不写描述 = 没交代清楚，等于没做完。'
const NEW = `- 只建标题不写描述 = 没交代清楚，等于没做完。
- 🔴 **描述写成一行流水账 = 没做完**（例：\`测试日程议程：1. 确认流程 2. 验证会议室 3. 检查参会人\`）。
  用户说「要有议程」要的就是上面那套完整骨架（【MODE】/B/R/O1/O2/P2 计划卡/C），
  **段间空一行**；这是缺省行为，不必等用户说「注意排版」。内容确实简单时也要保留
  骨架标题，在对应段落写「无」或一句话，**不要把结构压掉**。`

const j = JSON.parse(fs.readFileSync(F, 'utf8'))
const rec = j.skills['lark-schedule-collab']
if (!rec || rec.layer !== 'platform') {
  console.error('!! lark-schedule-collab 不在 platform 层')
  process.exit(2)
}
if (!rec.content.includes(OLD)) {
  console.error('!! 锚点不存在（内容已变？先人工核对）')
  process.exit(3)
}
rec.content = rec.content.replace(OLD, NEW)
rec.sha256 = crypto.createHash('sha256').update(Buffer.from(rec.content, 'utf8')).digest('hex')
rec.size = Buffer.byteLength(rec.content, 'utf8')
rec.updatedAt = new Date().toISOString()
console.log(`新 sha=${rec.sha256.slice(0, 12)} size=${rec.size} 行数=${rec.content.split('\n').length}`)
if (mode !== '--apply') {
  console.log('(dry-run)')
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
console.log(`== 已写盘，备份 .bak-${stamp}；调用方需 restart h-control`)
