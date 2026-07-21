#!/usr/bin/env node
/**
 * One-shot orchestrator: mine → propose → (optional apply)
 * Feishu: AI：跑一次自迭代
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

function run(script, args) {
  const r = spawnSync(process.execPath, [path.join(__dirname, script), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: process.env,
  })
  if (r.stdout) process.stdout.write(r.stdout)
  if (r.stderr) process.stderr.write(r.stderr)
  if (r.status !== 0) {
    console.error(`fail ${script} status=${r.status}`)
    process.exit(r.status || 1)
  }
}

const role = arg('role', 'all')
const days = arg('days', '7')
run('mine-friction.mjs', ['--days', days, '--role', role === 'all' ? 'all' : role])
const proposeArgs = ['--role', role, '--days', days]
if (has('llm')) proposeArgs.push('--llm')
run('propose.mjs', proposeArgs)

if (has('extract-skill')) {
  const er = role === 'all' ? 'pm' : role
  run('skill-extract.mjs', ['--role', er])
}

if (has('apply-latest') && has('yes')) {
  // apply newest proposal for role — dangerous; only with --yes
  console.log('apply-latest: use apply.mjs --file <path> --yes explicitly for safety')
}

// never auto-apply; optional advisor package
run('advisor.mjs', ['--days', days, ...(has('notify') ? ['--notify'] : [])])

console.log(
  JSON.stringify(
    {
      ok: true,
      next: 'suggest-only：审阅 proposals 后 apply.mjs --yes；或飞书回复「应用提案」',
      dryRun: true,
      autoApply: false,
    },
    null,
    2,
  ),
)
