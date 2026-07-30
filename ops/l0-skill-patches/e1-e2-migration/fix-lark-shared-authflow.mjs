#!/usr/bin/env node
/**
 * 改写 L0 lark-shared 的缺授权指引（2026-07-30 晚，v1.35.0 配套）。
 *
 * 早间加的「禁跑 auth login」是修复前的临时缓解；grok-runner 接上授权墙
 * 检测后，设计流程恢复为：agent 跑一次 auth login（device-flow 轮询等待）
 * → 平台检测到授权 URL 自动推授权卡 → 用户点卡授权 → CLI 解除阻塞继续。
 * 旧指引会让 agent 避开 auth login → 无 URL → 检测永不触发 → 挡住正道。
 * 用法：sudo -u h-control node fix-lark-shared-authflow.mjs <--dry-run|--apply> <stamp>
 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const F = '/srv/h-control/data/skills.json'
const [, , mode, stamp] = process.argv

const OLD = `### ⚠️ 无人值守通道（沙箱 Bot）禁跑交互式命令

\`lark-cli auth login\` / \`lark-cli config init\` 是交互式流程，在无人值守的 Bot 沙箱里会永远等待输入、把整个任务挂死。缺用户授权（报错含 \`need_user_authorization\` / \`token_missing\`）时：**不要运行 auth login**，直接答复用户「请对我发送『配置』完成一次授权绑定」，并原样附上报错里的 scope 信息，然后结束当前任务。`

const NEW = `### ⚠️ 无人值守通道（沙箱 Bot）缺授权时怎么办

缺用户授权（报错含 \`need_user_authorization\` / \`token_missing\`）时：运行**一次** \`lark-cli auth login\`（可带报错提示里的 \`--scope\`）。它会打印授权链接并**轮询等待**——这是正常现象，不要中断、不要重试；平台检测到授权链接后会自动把授权卡推给用户，用户点卡完成授权后命令自行解除阻塞，你接着完成原任务即可。若等待中任务超时，平台会降级送达并在授权完成后自动续跑原任务，**不要自己反复重跑 auth login**。\`lark-cli config init\` 仍然禁止（那是管理员配置流程，会挂死任务）。`

const j = JSON.parse(fs.readFileSync(F, 'utf8'))
const rec = j.skills['lark-shared']
if (!rec || rec.layer !== 'platform') {
  console.error('!! lark-shared 不在 platform 层')
  process.exit(2)
}
if (!rec.content.includes(OLD)) {
  console.error('!! 旧指引段不存在（内容已变？先人工核对）')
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
