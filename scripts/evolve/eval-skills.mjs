#!/usr/bin/env node
/**
 * P0: skill/prompt regression eval (Ingot/OpenClaw health inspired).
 * Static + structural checks — no network. Exit 0 only if all required pass.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')

function has(flag) {
  return process.argv.includes(`--${flag}`)
}

/** @type {Array<{ id: string, required?: boolean, run: () => Promise<{ok:boolean, detail:string}> }>} */
const cases = []

function add(id, required, run) {
  cases.push({ id, required: required !== false, run })
}

async function read(p) {
  return fs.readFile(p, 'utf8')
}

async function exists(p) {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

add('prompt.leader.exists', true, async () => {
  const p = path.join(ROOT, 'workspace/leader/PROMPT.md')
  const ok = await exists(p)
  if (!ok) return { ok: false, detail: 'missing' }
  const t = await read(p)
  const need = ['身份', '必须', '禁止']
  const miss = need.filter((k) => !t.includes(k))
  return { ok: miss.length === 0 && t.length > 100, detail: miss.length ? `缺:${miss}` : `len=${t.length}` }
})

add('prompt.pm.exists', true, async () => {
  const p = path.join(ROOT, 'workspace/PROMPT.md')
  const t = await read(p)
  return { ok: t.includes('产品') && t.length > 80, detail: `len=${t.length}` }
})

add('prompt.ai.exists', true, async () => {
  const p = path.join(ROOT, 'prompts/ai/PROMPT.md')
  const t = await read(p)
  return { ok: t.includes('AI') && t.length > 80, detail: `len=${t.length}` }
})

add('skill.prompt-skill-evolve', true, async () => {
  const p = path.join(ROOT, 'skills/prompt-skill-evolve/SKILL.md')
  const t = await read(p)
  const ok =
    /name:\s*prompt-skill-evolve/.test(t) &&
    t.includes('friction') &&
    t.includes('门控')
  return { ok, detail: ok ? 'ok' : 'structure' }
})

add('skill.agent-self-improve', true, async () => {
  const p = path.join(ROOT, 'workspace/.grok/skills/agent-self-improve/SKILL.md')
  const alt = path.join(ROOT, 'workspace/.agents/skills/agent-self-improve/SKILL.md')
  let t = ''
  try {
    t = await read(p)
  } catch {
    t = await read(alt)
  }
  return {
    ok: t.includes('Review') || t.includes('BEHAVIORAL_RULES'),
    detail: `len=${t.length}`,
  }
})

add('no.secrets.in.prompts', true, async () => {
  const files = [
    'workspace/leader/PROMPT.md',
    'workspace/PROMPT.md',
    'prompts/ai/PROMPT.md',
    'skills/prompt-skill-evolve/SKILL.md',
  ]
  const bad = []
  for (const f of files) {
    try {
      const t = await read(path.join(ROOT, f))
      if (/App Secret|sk-[a-zA-Z0-9]{20,}|-----BEGIN .*PRIVATE KEY-----/i.test(t)) {
        bad.push(f)
      }
    } catch {
      /* */
    }
  }
  return { ok: bad.length === 0, detail: bad.join(',') || 'clean' }
})

add('evolve.scripts.present', true, async () => {
  const need = ['mine-friction.mjs', 'propose.mjs', 'apply.mjs', 'advisor.mjs', 'curator.mjs', 'eval-skills.mjs']
  const miss = []
  for (const n of need) {
    if (!(await exists(path.join(ROOT, 'scripts/evolve', n)))) miss.push(n)
  }
  return { ok: miss.length === 0, detail: miss.join(',') || 'all' }
})

add('suggest_only.apply.guard', true, async () => {
  const t = await read(path.join(ROOT, 'scripts/evolve/apply.mjs'))
  return {
    ok: t.includes('--yes') && t.includes('need --yes'),
    detail: 'apply requires --yes',
  }
})

async function main() {
  const results = []
  for (const c of cases) {
    try {
      const r = await c.run()
      results.push({ id: c.id, required: c.required, ...r })
    } catch (e) {
      results.push({
        id: c.id,
        required: c.required,
        ok: false,
        detail: String(e.message || e).slice(0, 120),
      })
    }
  }
  const failedReq = results.filter((r) => r.required && !r.ok)
  const report = {
    at: new Date().toISOString(),
    passed: results.filter((r) => r.ok).length,
    total: results.length,
    failedRequired: failedReq.map((r) => r.id),
    results,
  }
  const outDir = path.join(ROOT, 'workspace/evolve')
  await fs.mkdir(outDir, { recursive: true })
  await fs.writeFile(
    path.join(outDir, 'eval-latest.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  )
  console.log(JSON.stringify(report, null, 2))
  if (failedReq.length && !has('soft')) process.exit(1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
