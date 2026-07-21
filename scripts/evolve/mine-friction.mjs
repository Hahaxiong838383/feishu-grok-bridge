#!/usr/bin/env node
/**
 * Mine friction from evolve log + bridge log + session archive index.
 * Hermes alignment: build evaluation/trace sediment without GPU.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFriction, evolveRoot } from '../../lib/evolve-log.mjs'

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

async function mineBridgeLog(days) {
  const logFile =
    process.env.LOG_FILE || path.join(ROOT, 'logs', 'bridge.log')
  let text = ''
  try {
    text = await fs.readFile(logFile, 'utf8')
  } catch {
    return []
  }
  const since = Date.now() - days * 86400_000
  const out = []
  for (const line of text.split('\n')) {
    const tm = line.match(/^\[([^\]]+)\]/)
    if (!tm) continue
    const t = Date.parse(tm[1])
    if (t && t < since) continue
    if (/handle error|Max turns|resume fail|timeout/i.test(line)) {
      out.push({
        source: 'bridge.log',
        kind: 'error',
        summary: line.slice(0, 240),
      })
    }
    if (/role=pm|role=ai|role=leader/.test(line) && /inbound/.test(line)) {
      const rm = line.match(/role=(\w+)/)
      out.push({
        source: 'bridge.log',
        kind: 'inbound',
        role: rm?.[1],
        summary: line.slice(0, 200),
      })
    }
  }
  return out.slice(-200)
}

async function mineArchiveIndex() {
  const p = path.join(
    process.env.HOME || '',
    '.grok',
    'sessions-archive',
    'INDEX.md',
  )
  try {
    const t = await fs.readFile(p, 'utf8')
    return t
      .split('\n')
      .filter((l) => l.startsWith('- **'))
      .slice(-20)
      .map((l) => ({ source: 'archive', kind: 'session', summary: l.slice(0, 200) }))
  } catch {
    return []
  }
}

function cluster(rows) {
  const byRole = { leader: [], pm: [], ai: [], unknown: [] }
  for (const r of rows) {
    const role = r.role && byRole[r.role] ? r.role : 'unknown'
    byRole[role].push(r)
  }
  const themes = []
  const errKinds = rows.filter((r) =>
    /error|fail|max.?turns|timeout|纠正|重做|走错/i.test(
      `${r.kind} ${r.summary} ${r.detail || ''}`,
    ),
  )
  if (errKinds.length) {
    themes.push({
      theme: 'execution_failures',
      count: errKinds.length,
      samples: errKinds.slice(-5).map((r) => r.summary),
    })
  }
  const corrects = rows.filter((r) =>
    /correct|纠正|走错|重做|不对/i.test(`${r.kind} ${r.summary} ${r.detail || ''}`),
  )
  if (corrects.length) {
    themes.push({
      theme: 'user_corrections',
      count: corrects.length,
      samples: corrects.slice(-5).map((r) => r.summary),
    })
  }
  return { byRole, themes, total: rows.length }
}

async function main() {
  const days = Number(arg('days', '7'))
  const role = arg('role', 'all')
  const friction = await readFriction(ROOT, { days, role, limit: 800 })
  const bridge = await mineBridgeLog(days)
  const archive = await mineArchiveIndex()
  const merged = [
    ...friction,
    ...bridge.map((b) => ({
      ts: new Date().toISOString(),
      role: b.role || 'unknown',
      kind: b.kind,
      summary: b.summary,
      detail: '',
      tags: [b.source],
    })),
    ...archive.map((a) => ({
      ts: new Date().toISOString(),
      role: 'unknown',
      kind: a.kind,
      summary: a.summary,
      detail: '',
      tags: [a.source],
    })),
  ]
  const report = {
    minedAt: new Date().toISOString(),
    days,
    roleFilter: role,
    frictionCount: friction.length,
    bridgeSignals: bridge.length,
    archiveLines: archive.length,
    cluster: cluster(merged),
  }
  const outDir = evolveRoot(ROOT)
  await fs.mkdir(outDir, { recursive: true })
  const outFile = path.join(outDir, `mine-${Date.now()}.json`)
  await fs.writeFile(outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  const latest = path.join(outDir, 'mine-latest.json')
  await fs.writeFile(latest, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  console.log(JSON.stringify({ ok: true, outFile, latest, themes: report.cluster.themes }, null, 2))
  if (has('print')) console.log(JSON.stringify(report, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
