#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  appendFriction,
  readFriction,
  promptCandidates,
  loadRolePrompt,
} from '../lib/evolve-log.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
let n = 0
function ok(m) {
  n++
  console.log('  ✓', m)
}

async function main() {
  console.log('evolve-log')
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ev-'))
  process.env.EVOLVE_ROOT = path.join(tmp, 'evolve')
  await appendFriction(ROOT, {
    role: 'leader',
    kind: 'user_correction',
    summary: '走错身份了，按管理重做',
    ok: false,
  })
  await appendFriction(ROOT, {
    role: 'pm',
    kind: 'success',
    summary: '工艺更新 ok',
    ok: true,
    sec: 120,
  })
  const rows = await readFriction(ROOT, { days: 1 })
  assert.equal(rows.length, 2)
  assert.equal(rows[0].role, 'leader')
  ok('append/read friction')

  const c = promptCandidates({
    role: 'leader',
    cwd: path.join(ROOT, 'workspace', 'leader'),
    bridgeRoot: ROOT,
  })
  assert.ok(c.some((p) => p.includes('PROMPT.md')))
  ok('prompt candidates')

  // seed prompt should exist after deploy; here test load from tmp write
  const leaderPrompt = path.join(tmp, 'PROMPT.md')
  await fs.writeFile(leaderPrompt, '# t\nhello', 'utf8')
  const loaded = await loadRolePrompt({
    role: 'leader',
    cwd: tmp,
    bridgeRoot: ROOT,
  })
  assert.ok(loaded?.text.includes('hello'))
  ok('loadRolePrompt')

  console.log(`\nevolve: ${n} passed`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
