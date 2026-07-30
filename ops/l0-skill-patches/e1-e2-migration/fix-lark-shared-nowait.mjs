#!/usr/bin/env node
/**
 * lark-shared 缺授权指引 v3（2026-07-30 晚，定稿）。
 *
 * v2 教「跑一次阻塞式 auth login 等平台推卡」——真机验证发现走不通：
 * 阻塞式 auth login 是**工具内轮询**，URL 困在未返回的工具调用里，
 * 永远到不了 runner stdout，检测器看不到。CLI 官方 help 自带 agent 模式：
 * `--no-wait --json` 立即返回含 verification_url 的 JSON → agent 把 URL
 * 写进回复正文 → 必然进 stdout → 平台检测 → 授权卡 + 授权后自动续跑。
 * 用法：sudo -u h-control node fix-lark-shared-nowait.mjs <--dry-run|--apply> <stamp>
 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const F = '/srv/h-control/data/skills.json'
const [, , mode, stamp] = process.argv

const OLD = `### ⚠️ 无人值守通道（沙箱 Bot）缺授权时怎么办

缺用户授权（报错含 \`need_user_authorization\` / \`token_missing\`）时：运行**一次** \`lark-cli auth login\`（可带报错提示里的 \`--scope\`）。它会打印授权链接并**轮询等待**——这是正常现象，不要中断、不要重试；平台检测到授权链接后会自动把授权卡推给用户，用户点卡完成授权后命令自行解除阻塞，你接着完成原任务即可。若等待中任务超时，平台会降级送达并在授权完成后自动续跑原任务，**不要自己反复重跑 auth login**。\`lark-cli config init\` 仍然禁止（那是管理员配置流程，会挂死任务）。`

const NEW = `### ⚠️ 无人值守通道（沙箱 Bot）缺授权时怎么办

缺用户授权（报错含 \`need_user_authorization\` / \`token_missing\`）时，按固定三步：

1. 运行 \`lark-cli auth login --no-wait --json\`（可带报错提示里的 \`--scope\`）——立即返回一段含 \`verification_url\` 的 JSON，**不要**用不带 \`--no-wait\` 的阻塞式写法（会在工具里挂住，链接发不出去）。
2. 把返回的 \`verification_url\` **原样写进你的回复正文**，说明「完成授权后平台会自动续跑本任务，不用重发消息」，然后结束本轮任务。平台检测到授权链接会自动补发带按钮的授权卡。
3. 不要轮询、不要重试、不要跑 \`--device-code\`（授权完成与续跑由平台负责）。\`lark-cli config init\` 永远禁止（管理员配置流程，会挂死任务）。`

const j = JSON.parse(fs.readFileSync(F, 'utf8'))
const rec = j.skills['lark-shared']
if (!rec || rec.layer !== 'platform') {
  console.error('!! lark-shared 不在 platform 层')
  process.exit(2)
}
if (!rec.content.includes(OLD)) {
  console.error('!! v2 指引段不存在（内容已变？先人工核对）')
  process.exit(3)
}
rec.content = rec.content.replace(OLD, NEW)
rec.sha256 = crypto.createHash('sha256').update(Buffer.from(rec.content, 'utf8')).digest('hex')
rec.size = Buffer.byteLength(rec.content, 'utf8')
rec.updatedAt = new Date().toISOString()
console.log(`新 sha=${rec.sha256.slice(0, 12)} size=${rec.size}`)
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
