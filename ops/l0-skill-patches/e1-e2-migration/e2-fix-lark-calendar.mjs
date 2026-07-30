#!/usr/bin/env node
/**
 * E2 · 修 L0 lark-calendar 的会议室段（2026-07-30）。
 *
 * 现状：L0 版写着「目前不支持主动预定会议室」——直接违背川哥 E4 拍板
 * 「沙箱里用户的 bot 能去订会议室」，也与 L0 lark-schedule-collab 的
 * +room-find 流程自相矛盾。E4 真机已证明用户身份 +room-find→+create 全通。
 *
 * 改法：换成运行时现查流程（不写死任何 omm_），保留楼层偏好与排除名单
 * （会议室信息=公司共享，川哥第三次纠正边界），去掉内部规则编号；
 * 补 owner 版本有的 lark-schedule-collab 指针（共享层已有该 skill）。
 *
 * 用法：sudo -u h-control node e2-fix-lark-calendar.mjs <--dry-run|--apply> <stamp>
 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const F = '/srv/h-control/data/skills.json'
const [, , mode, stamp] = process.argv

const OLD_ROOM = '   - **会议室**：目前不支持主动预定会议室，除非当前上下文中已经存在对应的会议室ID(omm_ 前缀) 且需要添加到日程中。'
const NEW_ROOM = '   - **会议室**：可用 `+room-find` 查空闲会场，再把返回的 `omm_` 资源 ID 作为参会人写入（`+create --attendee-ids` / `+update --add-attendee-ids`）。本组织默认：线下会必须约会议室；**优先 F5，没有再 F2**；排除名称含「改装车/竞品车辆/P0003」或车位类的资源。上下文已有 `omm_` 时可直接挂。'

const POINTER = `
5. **组织内协作/出差代约（扩展）**
   - 邀同事、多日出差行程、完整会议室流水线 → 共享 skill **\`lark-schedule-collab\`**（平台共享层已内置）
`

const j = JSON.parse(fs.readFileSync(F, 'utf8'))
const rec = j.skills['lark-calendar']
if (!rec || rec.layer !== 'platform') {
  console.error('!! lark-calendar 不在 platform 层')
  process.exit(2)
}
if (!rec.content.includes(OLD_ROOM)) {
  console.error('!! 目标行不存在（内容已变？先人工核对）')
  process.exit(3)
}
let content = rec.content.replace(OLD_ROOM, NEW_ROOM)
if (!content.includes('lark-schedule-collab')) {
  content = `${content.replace(/\s+$/, '')}\n${POINTER}`
}
console.log('== 变更预览（新会议室行）==')
console.log(NEW_ROOM)
console.log(`== 指针已存在: ${rec.content.includes('lark-schedule-collab')}`)
console.log(`== 行数: ${rec.content.split('\n').length} → ${content.split('\n').length}`)
if (mode !== '--apply') {
  console.log('(dry-run)')
  process.exit(0)
}
if (!stamp) {
  console.error('!! 需要 stamp')
  process.exit(9)
}
fs.copyFileSync(F, `${F}.bak-${stamp}`)
rec.content = content
rec.sha256 = crypto.createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex')
rec.size = Buffer.byteLength(content, 'utf8')
rec.updatedAt = new Date().toISOString()
const tmp = `${F}.tmp-${stamp}`
fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 })
fs.renameSync(tmp, F)
console.log(`== 已写盘，备份 .bak-${stamp}；调用方需 restart h-control`)
