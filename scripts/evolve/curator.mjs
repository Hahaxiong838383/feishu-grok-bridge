#!/usr/bin/env node
/**
 * P1: Hermes-style curator — archive stale *draft* skills, never silent-delete.
 * Default: draft / status:draft skills untouched for STALE_DAYS (30) → evolve/archive/
 */
import fs from 'node:fs/promises'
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

const STALE_DAYS = Number(arg('days', process.env.EVOLVE_CURATOR_STALE_DAYS || '30'))
const STALE_MS = STALE_DAYS * 86400_000

async function walkSkillDirs() {
  const roots = [
    path.join(ROOT, 'workspace/leader/skills'),
    path.join(ROOT, 'workspace/.grok/skills'),
    path.join(ROOT, 'skills'),
    path.join(ROOT, 'workspace/evolve/proposals'),
  ]
  const found = []
  for (const root of roots) {
    let entries = []
    try {
      entries = await fs.readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        const skillMd = path.join(root, e.name, 'SKILL.md')
        try {
          await fs.access(skillMd)
          found.push(skillMd)
        } catch {
          /* */
        }
      } else if (e.isFile() && e.name.startsWith('skill-draft-') && e.name.endsWith('.md')) {
        found.push(path.join(root, e.name))
      }
    }
  }
  return found
}

async function isDraft(filePath, text) {
  if (/skill-draft-/i.test(filePath)) return true
  if (/status:\s*draft/i.test(text)) return true
  if (/0\.1\.0-draft|草案|draft/i.test(text) && /metadata:[\s\S]*status:\s*draft/i.test(text)) {
    return true
  }
  // agent-created drafts often say 草案 in first 500 chars
  if (filePath.includes('/proposals/') && /草案|draft/i.test(text.slice(0, 800))) return true
  return false
}

async function main() {
  const dry = has('dry-run') || !has('yes')
  const now = Date.now()
  const archiveRoot = path.join(evolveRoot(ROOT), 'archive', 'skills')
  await fs.mkdir(archiveRoot, { recursive: true })
  const files = await walkSkillDirs()
  const actions = []

  for (const f of files) {
    // never touch core production skills
    if (/prompt-skill-evolve|agent-self-improve|lark-|feishu-channel|check-work|help\//i.test(f)) {
      continue
    }
    let text = ''
    let st
    try {
      st = await fs.stat(f)
      text = await fs.readFile(f, 'utf8')
    } catch {
      continue
    }
    if (!(await isDraft(f, text))) continue
    const age = now - st.mtimeMs
    if (age < STALE_MS) {
      actions.push({ file: f, action: 'keep', ageDays: Math.round(age / 86400_000) })
      continue
    }
    const base = path.basename(path.dirname(f) === 'proposals' ? f : path.dirname(f))
    const destDir = path.join(archiveRoot, `${base}-${st.mtimeMs}`)
    if (dry) {
      actions.push({
        file: f,
        action: 'would_archive',
        ageDays: Math.round(age / 86400_000),
        dest: destDir,
      })
      continue
    }
    await fs.mkdir(destDir, { recursive: true })
    const dest = path.join(destDir, path.basename(f))
    await fs.rename(f, dest)
    // if skill dir empty-ish, leave; move whole dir if SKILL.md
    if (path.basename(f) === 'SKILL.md') {
      const dir = path.dirname(f)
      try {
        const left = await fs.readdir(dir)
        for (const name of left) {
          await fs.rename(path.join(dir, name), path.join(destDir, name))
        }
        await fs.rmdir(dir).catch(() => {})
      } catch {
        /* */
      }
    }
    await fs.writeFile(
      path.join(destDir, 'ARCHIVED.md'),
      `# Archived by curator\n\n- at: ${new Date().toISOString()}\n- from: ${f}\n- reason: draft stale > ${STALE_DAYS}d\n- recoverable: move back from evolve/archive/skills/\n`,
      'utf8',
    )
    actions.push({ file: f, action: 'archived', dest: destDir })
  }

  const report = {
    at: new Date().toISOString(),
    dryRun: dry,
    staleDays: STALE_DAYS,
    actions,
  }
  await fs.writeFile(
    path.join(evolveRoot(ROOT), 'curator-latest.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  )
  console.log(JSON.stringify(report, null, 2))
  if (dry) {
    console.error('hint: re-run with --yes to archive (default is dry-run)')
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
