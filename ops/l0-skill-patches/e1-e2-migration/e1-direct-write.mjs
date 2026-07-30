#!/usr/bin/env node
/**
 * E1 直写 6 个脱敏 skill 进 L0（2026-07-30）。
 *
 * 为什么直写：控制面 /internal/skills-publish 的 extraPatterns（scrub-terms.local.json）
 * 仍执行「企业域名/部门代号/wiki token 全拦」的旧策略，与川哥三次纠正后的新边界
 * （公司名/会议室/业务案例/内部流程都搬，只拦个人身份标识与真实资源 token）冲突。
 * tasks/h-platform-todo.md E1 做法明确预案 ops/l0-skill-patches 直写模式；
 * bridge 装前复扫（基础 6 类）仍然生效，本脚本先跑同一门再写。
 *
 * 纪律（feedback_bypassing_app_write_path）：备份 + 原子写 + 600 +
 * 调用方必须 sudo systemctl restart h-control；新 skill 无既有 fork 需刷。
 * 用法：sudo -u h-control node e1-direct-write.mjs <--dry-run|--apply> <stamp>
 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import { parseFrontmatter, scanSharedSkillContent } from '/srv/h-control/app/lib/skills-scan.mjs'

const F = '/srv/h-control/data/skills.json'
const SRC = '/tmp/e1-l0'
const SUMMARY = {
  'agent-self-improve': '执行型 Agent 自改进方法：规则棘轮、记忆策略、外置计划、写后回读审计、预算熔断',
  'feishu-whiteboard-to-bitable': '画板目标树按金样板结构化入库多维表：三层树、字段规则、Auditor 回读',
  'h2-sop-onboarding': 'H2 高频场景 SOP 收口：多维表状态字段维护与回读验收样板',
  'ai-collab-method': 'AI 协作方法论 Agent 执行版：BRO/BSO→PDCA、P2 完整计划、切片交付与收工卡',
  'bitable-status-sync-remind': '多维表按起止时间自动同步状态并提醒主责补进展/交付物',
  'org-capability-gap-diagnosis': '组织能力缺口诊断流程：访谈、打分、缺口池、报告与表回写',
}
const NAMES = Object.keys(SUMMARY)
const [, , mode, stamp] = process.argv

const j = JSON.parse(fs.readFileSync(F, 'utf8'))
const skills = j.skills
const now = new Date().toISOString()
const report = []
for (const name of NAMES) {
  const raw = fs.readFileSync(`${SRC}/${name}.md`, 'utf8')
  const content = raw.replace(/\r\n/g, '\n').trim()
  const scan = scanSharedSkillContent(content) // 与 bridge 装前复扫同门（基础 6 类，无 extra）
  if (!scan.ok) {
    console.error(`!! ${name} 基础隐私扫描不过: ${scan.hits.join(',')}`)
    process.exit(3)
  }
  const fm = parseFrontmatter(content)
  if (fm.name !== name) {
    console.error(`!! ${name} frontmatter name=${fm.name || '(空)'} 不一致`)
    process.exit(4)
  }
  const existing = skills[name]
  if (existing && existing.layer !== 'platform') {
    console.error(`!! ${name} 已存在于层 ${existing.layer}，拒绝跨层覆盖`)
    process.exit(5)
  }
  const sha = crypto.createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex')
  skills[name] = {
    name,
    url: '',
    layer: 'platform',
    content,
    sha256: sha,
    size: Buffer.byteLength(content, 'utf8'),
    status: 'active',
    description: String(fm.description || '').replace(/\s+/g, ' ').trim(),
    summaryZh: SUMMARY[name],
    origin: { type: 'owner-publish', sourceUrl: 'verified owner skill promotion (patch-mode per E1 boundary 2026-07-30)' },
    createdBy: 'admin',
    addedAt: now,
  }
  report.push(`  ✓ ${name} sha=${sha.slice(0, 12)} size=${skills[name].size}`)
}
console.log(report.join('\n'))
if (mode !== '--apply') {
  console.log('(dry-run，未写盘)')
  process.exit(0)
}
if (!stamp) {
  console.error('!! --apply 需要 stamp')
  process.exit(9)
}
fs.copyFileSync(F, `${F}.bak-${stamp}`)
const tmp = `${F}.tmp-${stamp}`
fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 })
fs.renameSync(tmp, F)
console.log(`== 已写盘（600），备份 ${F}.bak-${stamp}；调用方需 restart h-control`)
