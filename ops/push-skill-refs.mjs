#!/usr/bin/env node
/**
 * E3 · 附件种子：把执行面 L0 目录里现存的（已人工审计/脱敏过的）skill 附件
 * 推给控制面 /internal/skill-refs-put，让控制面成为附件 source of truth。
 *
 * 之后执行面 skills-sync 按 refsSha 差异自动同步 + 自愈，本脚本只在
 * 「新增/修订附件」时再跑（等价于发版动作）。
 *
 * 用法（dev198，bridge 仓根目录）：
 *   set -a; . ./.env; set +a
 *   node ops/push-skill-refs.mjs [--apply] [--only skill1,skill2]
 */
import fs from 'node:fs'
import path from 'node:path'

const SHARED = process.env.H_SHARED_ROOT || '/srv/h-platform/shared'
const BASE = process.env.H_CONTROL_URL
const TOKEN = process.env.H_CONTROL_TOKEN
if (!BASE || !TOKEN) {
  console.error('缺 H_CONTROL_URL / H_CONTROL_TOKEN（先 source .env）')
  process.exit(2)
}
const APPLY = process.argv.includes('--apply')
const onlyArg = process.argv.find((a) => a.startsWith('--only'))
const only = onlyArg ? new Set((process.argv[process.argv.indexOf(onlyArg) + 1] || onlyArg.split('=')[1] || '').split(',').filter(Boolean)) : null

async function call(method, pathname, body) {
  const res = await fetch(`${BASE.replace(/\/$/, '')}${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`)
  return data
}

function walk(dir, rel = '') {
  const out = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name
    const full = path.join(dir, e.name)
    if (e.isSymbolicLink()) continue
    if (e.isDirectory()) out.push(...walk(full, r))
    else if (e.isFile() && r !== 'SKILL.md' && !r.endsWith('.tmp')) out.push({ rel: r, full })
  }
  return out
}

const skillsRoot = path.join(SHARED, 'skills')
const names = fs
  .readdirSync(skillsRoot, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .filter((n) => (only ? only.has(n) : true))

let pushed = 0
let skipped = 0
for (const name of names) {
  const files = walk(path.join(skillsRoot, name))
  if (!files.length) {
    skipped += 1
    continue
  }
  const payload = {
    key: name,
    files: files.map((f) => ({ path: f.rel, contentBase64: fs.readFileSync(f.full).toString('base64') })),
  }
  const bytes = payload.files.reduce((a, f) => a + Buffer.from(f.contentBase64, 'base64').length, 0)
  console.log(`${APPLY ? '→' : '（dry）'} ${name}: ${files.length} 个附件, ${(bytes / 1024).toFixed(1)}KB`)
  if (!APPLY) continue
  try {
    const r = await call('POST', '/internal/skill-refs-put', payload)
    console.log(`   ✓ refsSha=${String(r.refsSha).slice(0, 12)} files=${r.count}`)
    pushed += 1
  } catch (e) {
    console.error(`   !! ${name} 推送失败: ${String(e.message || e).slice(0, 160)}`)
    process.exitCode = 1
  }
}
console.log(`== ${APPLY ? '已推送' : 'dry-run'} pushed=${pushed} 无附件跳过=${skipped}`)
