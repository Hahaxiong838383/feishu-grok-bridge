#!/usr/bin/env node
/**
 * 修 L0 lark-shared 的 owner 专属代理文案（2026-07-30 晚）。
 *
 * 该行含 `~/.zshrc` 与 `127.0.0.1:10808`（owner 机器细节）：
 * ① 对租户沙箱是错误指引；② `127.0.0.1` 命中装前复扫「内网地址」类，
 * 导致 lark-shared 自 07-25 后任何更新都装不上（今天加的「无人值守禁跑
 * 交互式命令」防线正被它卡在门外，bridge 每分钟 install fail）。
 * 用法：sudo -u h-control node fix-lark-shared-line82.mjs <--dry-run|--apply> <stamp>
 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const F = '/srv/h-control/data/skills.json'
const [, , mode, stamp] = process.argv

const OLD = '飞书是**国内域名**，凭证不出境——已配置 `~/.zshrc`：`NO_PROXY`/`no_proxy` 含 `.feishu.cn,.feishucdn.com` + `export LARK_CLI_NO_PROXY=1`，所有 lark-cli / 飞书调用**直连**，不走 `127.0.0.1:10808` 境外代理。只有境外引擎（grok/gemini/codex 境外网关）才走代理。'
const NEW = '飞书是**国内域名**，凭证不出境——统一 `export LARK_CLI_NO_PROXY=1`，所有 lark-cli / 飞书调用**直连**，不走境外代理。只有境外引擎流量才走代理。'

const j = JSON.parse(fs.readFileSync(F, 'utf8'))
const rec = j.skills['lark-shared']
if (!rec || rec.layer !== 'platform') {
  console.error('!! lark-shared 不在 platform 层')
  process.exit(2)
}
if (!rec.content.includes(OLD)) {
  console.error('!! 目标行不存在（内容已变？先人工核对）')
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
