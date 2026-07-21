#!/usr/bin/env node
/**
 * Build human-reviewable proposals from mine-latest + friction.
 * Optionally calls grok headless for richer text (--llm).
 * Hermes GEPA-style "reflective" step is approximated by structured templates
 * unless --llm is set.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFriction, evolveRoot, promptCandidates } from '../../lib/evolve-log.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`)
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]
  return def
}
function has(flag) {
  return process.argv.includes(`--${flag}`)
}

async function loadMine() {
  const p = path.join(evolveRoot(ROOT), 'mine-latest.json')
  try {
    return JSON.parse(await fs.readFile(p, 'utf8'))
  } catch {
    return null
  }
}

async function currentPrompt(role) {
  const cwd =
    role === 'leader'
      ? path.join(ROOT, 'workspace', 'leader')
      : role === 'pm'
        ? path.join(ROOT, 'workspace')
        : ROOT
  for (const f of promptCandidates({ role, cwd, bridgeRoot: ROOT })) {
    try {
      return { path: f, text: await fs.readFile(f, 'utf8') }
    } catch {
      /* */
    }
  }
  return { path: null, text: '' }
}

function templateProposal(role, mine, friction) {
  const themes = mine?.cluster?.themes || []
  const roleRows = friction.filter((r) => r.role === role)
  const errs = roleRows.filter((r) =>
    /error|fail|max|timeout|纠正/i.test(`${r.kind} ${r.summary}`),
  )
  const title = `${role}-evolve-${new Date().toISOString().slice(0, 10)}`
  const bullets = []
  if (errs.length) {
    bullets.push(
      `- 近期 ${errs.length} 条失败/纠正类摩擦，抽样：${errs
        .slice(-3)
        .map((e) => e.summary.slice(0, 80))
        .join(' | ')}`,
    )
  }
  for (const th of themes) {
    bullets.push(`- 主题 **${th.theme}** ×${th.count}`)
  }
  if (!bullets.length) {
    bullets.push('- 摩擦样本不足；建议巩固现有 PROMPT 自检条目，不强制改文案。')
  }

  const targetPrompt =
    role === 'leader'
      ? 'workspace/leader/PROMPT.md'
      : role === 'pm'
        ? 'workspace/PROMPT.md'
        : 'prompts/ai/PROMPT.md'

  return `---
id: ${title}
role: ${role}
status: pending
created: ${new Date().toISOString()}
targets:
  - ${targetPrompt}
  - ${role === 'leader' ? 'workspace/leader/BEHAVIORAL_RULES.md' : 'workspace/BEHAVIORAL_RULES.md'}
source: hermes-style-template
---

# 提案：${role} 身份 Prompt/规则进化

## 证据（trace）

${bullets.join('\n')}

## 建议变更（待审）

### A. PROMPT.md 增量
- [ ] 在「必须」中增加：交付前列出 **证据路径/id**（对齐 Hermes Auditor）
- [ ] 在「禁止」中增加：同一失败模式连续 2 次必须换策略或熔断汇报
${role === 'leader' ? '- [ ] 强调：管理身份默认只读产品仓\n' : ''}${role === 'pm' ? '- [ ] 强调：升版标题 V{x}-YYYYMMDD + 飞书/本地双写一致\n' : ''}${role === 'ai' ? '- [ ] 强调：改 bridge 后 node --check + npm test；进化走 scripts/evolve\n' : ''}
### B. BEHAVIORAL_RULES 候选
- [ ] 若用户纠正可泛化：追加 Rxx/LRxx（Source=用户纠正，Trace=本周会话）
- [ ] 不晋升一次性笔误

### C. Skill（可选）
- [ ] 若同一流程 ≥2 次成功：用 skill-extract 生成 \`skills/\` 草案，经审核再启用

## 应用方式

\`\`\`bash
# 审阅后
node scripts/evolve/apply.mjs --file workspace/evolve/proposals/${title}.md --yes
\`\`\`

## 不做
- 不自动改生产 PROMPT（无 --yes）
- 不引入 GPU/DSPy 依赖（可选后续接 hermes-agent-self-evolution）
`
}

async function llmPropose(role, draft) {
  const bin = process.env.GROK_BIN || path.join(process.env.HOME || '', '.grok/bin/grok')
  const prompt = [
    '你是 Prompt/Skill 进化编辑器。根据下列草案，输出**完整**可应用的 PROMPT.md 增量段落（中文 Markdown）。',
    '只输出要追加/替换的章节，不要解释。保留身份边界。',
    '',
    draft.slice(0, 8000),
  ].join('\n')
  return new Promise((resolve) => {
    const child = spawn(
      bin,
      [
        '-p',
        prompt,
        '--permission-mode',
        'bypassPermissions',
        '--always-approve',
        '--max-turns',
        '4',
        '--output-format',
        'plain',
        '--cwd',
        ROOT,
        '--no-auto-update',
      ],
      { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let out = ''
    let err = ''
    const t = setTimeout(() => {
      try {
        child.kill('SIGTERM')
      } catch {
        /* */
      }
      resolve({ ok: false, text: '', err: 'timeout' })
    }, Number(process.env.EVOLVE_LLM_TIMEOUT_MS || 180000))
    child.stdout.on('data', (d) => {
      out += d.toString()
    })
    child.stderr.on('data', (d) => {
      err += d.toString()
    })
    child.on('close', (code) => {
      clearTimeout(t)
      resolve({ ok: code === 0 && out.trim(), text: out.trim(), err })
    })
  })
}

async function main() {
  const roleArg = arg('role', 'all')
  const roles =
    roleArg === 'all' ? ['leader', 'pm', 'ai'] : [roleArg]
  let mine = await loadMine()
  if (!mine) {
    // auto mine
    const { spawnSync } = await import('node:child_process')
    spawnSync(process.execPath, [path.join(__dirname, 'mine-friction.mjs'), '--days', arg('days', '7')], {
      cwd: ROOT,
      stdio: 'inherit',
    })
    mine = await loadMine()
  }
  const friction = await readFriction(ROOT, { days: Number(arg('days', '14')), limit: 500 })
  const propDir = path.join(evolveRoot(ROOT), 'proposals')
  await fs.mkdir(propDir, { recursive: true })
  const written = []
  for (const role of roles) {
    let body = templateProposal(role, mine, friction)
    if (has('llm')) {
      const cur = await currentPrompt(role)
      const llm = await llmPropose(
        role,
        `当前 PROMPT (${cur.path}):\n${cur.text.slice(0, 4000)}\n\n草案:\n${body}`,
      )
      if (llm.ok) {
        body += `\n\n## LLM 草案增量\n\n${llm.text.slice(0, 6000)}\n`
      } else {
        body += `\n\n## LLM 草案\n\n_跳过：${llm.err || 'failed'}_\n`
      }
    }
    const id = `${role}-evolve-${new Date().toISOString().slice(0, 10)}`
    const fp = path.join(propDir, `${id}.md`)
    // avoid overwrite: add time if exists
    let final = fp
    try {
      await fs.access(fp)
      final = path.join(propDir, `${id}-${Date.now()}.md`)
    } catch {
      /* ok */
    }
    await fs.writeFile(final, body, 'utf8')
    written.push(final)
  }
  console.log(JSON.stringify({ ok: true, written }, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
