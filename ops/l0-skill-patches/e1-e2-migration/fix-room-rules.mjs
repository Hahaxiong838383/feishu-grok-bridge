#!/usr/bin/env node
/**
 * 2026-07-30 晚 · 产品专家/AI 专家真机暴露的三处 L0 指引缺口：
 *
 * 1) lark-schedule-collab §4 缺 owner 版选房规则（F5→F2 优先级 + 排除
 *    改装车/竞品车辆/P0003/capacity=1 车位 + 会场名单 + flag 语义）——
 *    Bot 18:30 把「I504 改装车(1)」当正经会议室订了。
 * 2) lark-schedule-collab §6 回读没教核 rsvp_status —— 改装车 decline 了
 *    预订，Bot 仍汇报「回读一致」（房实际没订上）。
 * 3) lark-shared 没警告无人值守通道禁跑交互式命令 —— AI 专家缺授权时
 *    照 CLI 提示跑了 `lark-cli auth login`，在沙箱里挂死 17 分钟。
 *
 * 会议室楼层/名单=公司共享信息（川哥第三次纠正边界），照搬；去内部规则编号。
 * 用法：sudo -u h-control node fix-room-rules.mjs <--dry-run|--apply> <stamp>
 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const F = '/srv/h-control/data/skills.json'
const [, , mode, stamp] = process.argv

const EDITS = [
  {
    key: 'lark-schedule-collab',
    old: `### 4. 线下会议室

仅在组织办公地点的线下会议中查会议室；外部拜访、出差或园区活动只填写真实地点，不占用公司会议室。

\`\`\`bash
lark-cli calendar +room-find --as user \\
  --min-capacity "<人数>" --slot "<开始时间>~<结束时间>"
\`\`\`

会议室忙闲必须以实时查询为准，不保存固定资源标识符。`,
    new: `### 4. 线下会议室

仅在组织办公地点的线下会议中查会议室；外部拜访、出差或园区活动只填写真实地点，不占用公司会议室。

\`\`\`bash
# 优先 5 楼；F5 无正式会议室再查 F2
lark-cli calendar +room-find --as user --floor F5 \\
  --min-capacity "<人数>" --slot "<开始时间>~<结束时间>"
lark-cli calendar +room-find --as user --floor F2 \\
  --min-capacity "<人数>" --slot "<开始时间>~<结束时间>"
\`\`\`

**排除（不当会议室，查到也不选）**：名称含「改装车 / 竞品车辆 / P0003」，或 capacity=1 的车位类资源。
常见会场名（有空优先；忙闲以 room-find 实时结果为准，勿硬编 omm）：

- F5：503 海森堡 / 504 普朗克 / 505 狄拉克 / 506 爱因斯坦
- F2：211·212·213 洽谈室 / 203 马斯洛 / 207 牛顿

会议室忙闲必须以实时查询为准，不保存固定资源标识符。
挂房 flag 语义：创建用 \`+create --attendee-ids ou_…,omm_…\`；已有日程补订用 \`+update --add-attendee-ids omm_…\`（两者不可互换）。`,
  },
  {
    key: 'lark-schedule-collab',
    old: `至少核对：标题、起止时间、地点、说明、参会人、会议室资源。任何一项不一致都应修正后再次回读，不能先报完成。`,
    new: `至少核对：标题、起止时间、地点、说明、参会人、会议室资源。任何一项不一致都应修正后再次回读，不能先报完成。
会议室必须用 \`event.attendees list\` 核对 \`rsvp_status\`：resource 为 \`accept\` 才算订上；\`decline\` = 会议室拒绝了预订（被占用或资源不可订），**必须换一间重订并再次回读**，不得报「已订会议室」。`,
  },
  {
    key: 'lark-shared',
    old: `- **User 权限**：后台开通 scope + 用户通过 \`auth login\` 授权，两层都要满足`,
    new: `- **User 权限**：后台开通 scope + 用户通过 \`auth login\` 授权，两层都要满足

### ⚠️ 无人值守通道（沙箱 Bot）禁跑交互式命令

\`lark-cli auth login\` / \`lark-cli config init\` 是交互式流程，在无人值守的 Bot 沙箱里会永远等待输入、把整个任务挂死。缺用户授权（报错含 \`need_user_authorization\` / \`token_missing\`）时：**不要运行 auth login**，直接答复用户「请对我发送『配置』完成一次授权绑定」，并原样附上报错里的 scope 信息，然后结束当前任务。`,
  },
]

const j = JSON.parse(fs.readFileSync(F, 'utf8'))
let touched = 0
for (const e of EDITS) {
  const rec = j.skills[e.key]
  if (!rec || rec.layer !== 'platform') {
    console.error(`!! ${e.key} 不在 platform 层`)
    process.exit(2)
  }
  if (!rec.content.includes(e.old)) {
    console.error(`!! ${e.key} 锚点不存在（内容已变？）：${e.old.slice(0, 60)}…`)
    process.exit(3)
  }
  rec.content = rec.content.replace(e.old, e.new)
  touched += 1
}
for (const key of ['lark-schedule-collab', 'lark-shared']) {
  const rec = j.skills[key]
  rec.sha256 = crypto.createHash('sha256').update(Buffer.from(rec.content, 'utf8')).digest('hex')
  rec.size = Buffer.byteLength(rec.content, 'utf8')
  rec.updatedAt = new Date().toISOString()
  console.log(`✓ ${key} 新 sha=${rec.sha256.slice(0, 12)} size=${rec.size}`)
}
console.log(`== ${touched} 处编辑就绪`)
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
