#!/usr/bin/env node
/**
 * Apply a pending proposal with lineage backup (Hermes: never silent overwrite).
 *
 * Modes:
 *   --file proposals/xxx.md --yes
 *   --append-rule --role leader --text "..."   quick rule append
 *   --bump-prompt --role pm --section file.md  append section to PROMPT
 */
import fs from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { evolveRoot } from '../../lib/evolve-log.mjs'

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

function promptPath(role) {
  if (role === 'leader') return path.join(ROOT, 'workspace', 'leader', 'PROMPT.md')
  if (role === 'pm') return path.join(ROOT, 'workspace', 'PROMPT.md')
  return path.join(ROOT, 'prompts', 'ai', 'PROMPT.md')
}

function rulesPath(role) {
  if (role === 'leader') {
    return path.join(ROOT, 'workspace', 'leader', 'BEHAVIORAL_RULES.md')
  }
  return path.join(ROOT, 'workspace', 'BEHAVIORAL_RULES.md')
}

async function backup(filePath) {
  const lineage = path.join(evolveRoot(ROOT), 'lineage')
  await fs.mkdir(lineage, { recursive: true })
  let text = ''
  try {
    text = await fs.readFile(filePath, 'utf8')
  } catch {
    text = ''
  }
  const base = path.basename(filePath).replace(/[^\w.-]+/g, '_')
  const dest = path.join(lineage, `${base}.${Date.now()}.bak`)
  await fs.writeFile(dest, text, 'utf8')
  return dest
}

async function appendFile(filePath, block) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  let prev = ''
  try {
    prev = await fs.readFile(filePath, 'utf8')
  } catch {
    prev = ''
  }
  const bak = await backup(filePath)
  const next = `${prev.trimEnd()}\n\n${block.trim()}\n`
  await fs.writeFile(filePath, next, 'utf8')
  return { bak, filePath }
}

async function applyProposalFile(file, yes) {
  if (!yes) {
    console.log(JSON.stringify({ ok: false, error: 'need --yes to apply', file }))
    process.exit(2)
  }
  const text = await fs.readFile(file, 'utf8')
  const roleM = text.match(/^role:\s*(\w+)/m)
  const role = roleM?.[1] || arg('role', 'leader')
  // Extract LLM section if present, else append a dated "applied checklist" note to PROMPT
  let addition = ''
  const llm = text.split('## LLM 草案增量')[1]
  if (llm) {
    addition = llm.split('## ')[0].trim()
  }
  if (!addition || addition.includes('_跳过')) {
    addition = [
      `## 进化补丁 ${new Date().toISOString().slice(0, 10)}`,
      '',
      '- 交付前列出证据路径/id',
      '- 同一失败连续 2 次必须换策略或熔断',
      `- 来源提案：\`${path.relative(ROOT, file)}\``,
    ].join('\n')
  }
  const pPath = promptPath(role)
  const r1 = await appendFile(pPath, addition)
  // mirror seed prompts/
  const seed = path.join(ROOT, 'prompts', role, 'PROMPT.md')
  try {
    await fs.access(seed)
    await appendFile(seed, addition)
  } catch {
    /* optional */
  }
  const appliedDir = path.join(evolveRoot(ROOT), 'applied')
  await fs.mkdir(appliedDir, { recursive: true })
  const stamp = `${path.basename(file)}.applied.${Date.now()}.md`
  await fs.writeFile(
    path.join(appliedDir, stamp),
    `# Applied\n\n- at: ${new Date().toISOString()}\n- role: ${role}\n- prompt: ${r1.filePath}\n- bak: ${r1.bak}\n\n---\n\n${text}`,
    'utf8',
  )
  // mark proposal
  await fs.writeFile(
    file,
    text.replace(/status:\s*pending/, 'status: applied'),
    'utf8',
  )
  // P0: regression eval after apply (fail soft unless --strict-eval)
  const ev = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts/evolve/eval-skills.mjs')],
    { cwd: ROOT, encoding: 'utf8' },
  )
  let evalReport = null
  try {
    evalReport = JSON.parse(ev.stdout || '{}')
  } catch {
    evalReport = { raw: (ev.stdout || '').slice(0, 500), status: ev.status }
  }
  if (ev.status !== 0) {
    console.error('eval-skills FAILED after apply — consider lineage rollback', r1.bak)
    if (process.argv.includes('--strict-eval')) process.exit(1)
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        role,
        prompt: r1.filePath,
        bak: r1.bak,
        applied: stamp,
        eval: {
          status: ev.status,
          passed: evalReport.passed,
          total: evalReport.total,
          failedRequired: evalReport.failedRequired,
        },
      },
      null,
      2,
    ),
  )
}

async function quickRule() {
  const role = arg('role', 'leader')
  const text = arg('text', '')
  if (!text) {
    console.error('need --text')
    process.exit(1)
  }
  const id = arg('id', `R${Date.now().toString().slice(-4)}`)
  const block = [
    `### ${id} — ${text.slice(0, 60)}`,
    `- **Added:** ${new Date().toISOString().slice(0, 10)}`,
    `- **Source:** evolve-apply`,
    `- **Scope:** ${role}`,
    `- **Constraint:** ${text}`,
    `- **Checklist:** auto`,
  ].join('\n')
  if (!has('yes')) {
    console.log(JSON.stringify({ ok: false, error: 'need --yes', preview: block }))
    process.exit(2)
  }
  const r = await appendFile(rulesPath(role), block)
  console.log(JSON.stringify({ ok: true, ...r }, null, 2))
}

async function main() {
  if (has('append-rule')) return quickRule()
  const file = arg('file', '')
  if (!file) {
    console.error('Usage: apply.mjs --file workspace/evolve/proposals/xxx.md --yes')
    process.exit(1)
  }
  const abs = path.isAbsolute(file) ? file : path.join(ROOT, file)
  await applyProposalFile(abs, has('yes'))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
