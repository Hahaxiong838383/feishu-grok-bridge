#!/usr/bin/env node
/**
 * Hermes /learn 风格：从最近会话归档卡片抽 skill 草案（不自动启用到全局，先写 proposals）。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { evolveRoot } from '../../lib/evolve-log.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')
const HOME = process.env.HOME || '/home/chuan'

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`)
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]
  return def
}

async function latestArchiveCard() {
  const index = path.join(HOME, '.grok', 'sessions-archive', 'INDEX.md')
  const text = await fs.readFile(index, 'utf8')
  const lines = text.split('\n').filter((l) => l.includes('path=`'))
  const last = lines[lines.length - 1] || ''
  const m = last.match(/path=`([^`]+)`/)
  if (!m) return null
  const dir = path.join(HOME, '.grok', 'sessions-archive', m[1])
  const card = path.join(dir, 'MEMORY-CARD.md')
  try {
    return { dir, card, text: await fs.readFile(card, 'utf8') }
  } catch {
    // try any md
    try {
      const files = await fs.readdir(dir)
      const md = files.find((f) => f.endsWith('.md'))
      if (!md) return null
      const p = path.join(dir, md)
      return { dir, card: p, text: await fs.readFile(p, 'utf8') }
    } catch {
      return null
    }
  }
}

function slugify(s) {
  return String(s || 'skill')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'extracted-skill'
}

async function main() {
  const role = arg('role', 'pm')
  const name = arg('name', '')
  const arch = await latestArchiveCard()
  if (!arch) {
    console.error('no archive card found')
    process.exit(1)
  }
  const titleLine =
    arch.text.split('\n').find((l) => l.startsWith('#') || l.startsWith('title')) ||
    'extracted-skill'
  const skillName = name || slugify(titleLine.replace(/^#+\s*/, ''))
  const body = `---
name: ${skillName}
description: |
  从会话归档自动抽取的草案 skill（role=${role}）。
  使用前请人工审阅。Triggers: ${skillName}
version: 0.1.0-draft
metadata:
  hermes_style: skill_extract
  role: ${role}
  source_archive: ${arch.dir}
  status: draft
---

# ${skillName}

> **草案** — 由 skill-extract 从归档生成，对齐 Hermes 复杂任务后沉淀 skill。

## 来源摘要

\`\`\`
${arch.text.slice(0, 2500)}
\`\`\`

## 建议步骤（待编辑）

1. 核对上述摘要中的路径/料号/API 是否仍有效
2. 写成可重复的 Step 1…N + 验收标准
3. 通过后移动到 \`~/.grok/skills/${skillName}/SKILL.md\` 或角色 skills 目录
4. 更新 \`agent-self-improve\` / 角色 PROMPT 的 skills-first 列表

## 验收

- [ ] 无 secret
- [ ] 可在无人值守下执行
- [ ] 有明确失败熔断
`

  const outDir = path.join(evolveRoot(ROOT), 'proposals')
  await fs.mkdir(outDir, { recursive: true })
  const out = path.join(outDir, `skill-draft-${skillName}-${Date.now()}.md`)
  await fs.writeFile(out, body, 'utf8')

  // also role-local draft dir
  const roleSkills =
    role === 'leader'
      ? path.join(ROOT, 'workspace', 'leader', 'skills', skillName)
      : role === 'ai'
        ? path.join(ROOT, 'skills', skillName)
        : path.join(ROOT, 'workspace', '.grok', 'skills', skillName)
  await fs.mkdir(roleSkills, { recursive: true })
  await fs.writeFile(path.join(roleSkills, 'SKILL.md'), body, 'utf8')

  console.log(
    JSON.stringify(
      { ok: true, proposal: out, skillDraft: path.join(roleSkills, 'SKILL.md'), role },
      null,
      2,
    ),
  )
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
