#!/usr/bin/env node
/**
 * 第 0 层「生产覆盖」反证 —— 回答的是 verify-audit-coverage.mjs **回答不了**的问题。
 *
 * 那个脚本自己传了 `{ env: { ...process.env, H_LARK_AUDIT: 'all' } }`，
 * 所以它证明的是「开关打开时机制能工作」，**不是「开关真的开着」**——
 * 探针把答案写进了自己的输入，跟验收 prompt 自带答案是同一个毛病。
 *
 * 本脚本只用**生产真值**：
 *   ① .env 里 H_LARK_AUDIT 的实际值（按 bridge.mjs:188 的语义：已存在的 process.env 优先）
 *   ② 两个 daemon 的 /proc/<pid>/environ 里没有 H_LARK_AUDIT 把 .env 盖掉
 *   ③ users.json 里登记的每一个 uid，逐个过 larkAuditEnabledFor()
 *   ④ 每个 uid 的审计日志现状（缺 = 下次跑任务时由 89862ec 自动补建）
 *
 * 有任何一个已登记租户没被覆盖 → exit 1。
 *
 * 可选：`--live <uid>` 再做一次端到端抽验 —— 用该真实 uid + 生产真值跑一次
 * 沙箱内 lark-cli --version，断言它自己的审计日志真的增长。会在该租户日志里
 * 留下一行 cmd=--version（只读、可辨识），别对同事的 Bot 随手跑。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { larkAuditEnabledFor } from '/home/chuan/feishu-grok-bridge/lib/sandbox.mjs'
import { loadUserRegistry } from '/home/chuan/feishu-grok-bridge/lib/app-registry.mjs'

const ROOT = '/home/chuan/feishu-grok-bridge'
const AUDIT_DIR = '/srv/h-platform/audit/lark-cli'
const UNITS = ['feishu-grok-bridge', 'feishu-grok-runner-worker']

let bad = 0

// ── ① .env 真值 ────────────────────────────────────────────────
const envText = await fs.readFile(path.join(ROOT, '.env'), 'utf8')
const m = envText.match(/^H_LARK_AUDIT=(.*)$/m)
const envValue = m ? m[1].trim() : ''
console.log(`① .env 里 H_LARK_AUDIT = ${envValue ? `"${envValue}"` : '(未设置)'}`)
if (!envValue) { console.log('   ❌ 未设置 = 审计全关'); bad++ }

// ── ② daemon 进程环境有没有把它盖掉 ────────────────────────────
console.log('② daemon 进程环境是否覆盖 .env：')
for (const unit of UNITS) {
  const pidRaw = await fs.readFile(`/proc/self/stat`).catch(() => null) // 占位，真取用下面
  void pidRaw
  let pid = ''
  try {
    const { execSync } = await import('node:child_process')
    pid = execSync(`systemctl --user show -p MainPID --value ${unit}`).toString().trim()
  } catch { /* ignore */ }
  if (!pid || pid === '0') { console.log(`   ${unit}: ❌ 取不到 pid（服务没跑？）`); bad++; continue }
  let environ = ''
  try { environ = await fs.readFile(`/proc/${pid}/environ`, 'utf8') } catch {
    console.log(`   ${unit}: ⚠️ 读不到 environ（权限），跳过此项`); continue
  }
  const has = environ.split('\0').some((kv) => kv.startsWith('H_LARK_AUDIT='))
  console.log(`   ${unit} (pid=${pid}): ${has ? '❌ 环境里有 H_LARK_AUDIT，会盖过 .env' : '✓ 无覆盖，.env 说了算'}`)
  if (has) bad++
}

// ── ③ 逐租户覆盖判定（用真值，不注入）────────────────────────────
const reg = await loadUserRegistry()
if (!reg) { console.log('③ ❌ users.json 读不到'); process.exit(1) }
const uids = reg.users.map((u) => u.uid || u.id).filter(Boolean)
console.log(`③ 已登记租户 ${uids.length} 个，逐个判定（env 只给 H_LARK_AUDIT 真值）：`)
const realEnv = { H_LARK_AUDIT: envValue }
const notCovered = []
for (const uid of uids.sort()) {
  const on = larkAuditEnabledFor(uid, realEnv)
  if (!on) notCovered.push(uid)
  let logState = '缺（下次跑任务时自动补建）'
  try {
    const st = await fs.stat(path.join(AUDIT_DIR, `${uid}.log`))
    logState = `${st.size} B`
  } catch { /* 缺 */ }
  console.log(`   ${on ? '✓' : '❌'} ${uid.padEnd(16)} 日志 ${logState}`)
}
if (notCovered.length) { console.log(`   ❌ 未覆盖 ${notCovered.length} 个：${notCovered.join(', ')}`); bad++ }

// ── ④ 判定 ────────────────────────────────────────────────────
console.log()
if (bad) {
  console.log(`判定：❌ ${bad} 项不通过 —— 审计并未真正覆盖全部租户`)
  process.exit(1)
}
console.log(`判定：✓ ${uids.length}/${uids.length} 已登记租户在生产真值下均被审计覆盖`)

// ── ⑤ 可选：端到端抽验（--live <uid>）────────────────────────────
const liveIdx = process.argv.indexOf('--live')
if (liveIdx > -1 && process.argv[liveIdx + 1]) {
  const uid = process.argv[liveIdx + 1]
  const { spawn } = await import('node:child_process')
  const { buildBwrapArgs, resolveSandboxSpec } = await import('/home/chuan/feishu-grok-bridge/lib/sandbox.mjs')
  const { auditLogPathFor } = await import('/home/chuan/feishu-grok-bridge/lib/lark-audit.mjs')

  // 生产 env：已存在的 process.env 优先，其余取 .env（bridge.mjs:188 语义）
  const prodEnv = { ...process.env }
  for (const line of envText.split('\n')) {
    const mm = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (mm && prodEnv[mm[1]] === undefined) prodEnv[mm[1]] = mm[2].trim()
  }

  const LOG = auditLogPathFor(uid)
  const sizeBefore = await fs.stat(LOG).then((s) => s.size).catch(() => 0)
  const tmpRoot = `/tmp/h-live-check-${process.pid}`
  await fs.mkdir(`${tmpRoot}/workspace`, { recursive: true })
  const spec = await resolveSandboxSpec(
    { kind: 'user', uid, cwd: `${tmpRoot}/workspace`, allowedRoots: [tmpRoot] },
    { env: prodEnv },
  )
  console.log(`\n⑤ 端到端抽验 ${uid}：spec.larkAudit=${spec.larkAudit}，日志 ${sizeBefore} B`)
  if (!spec.larkAudit) { console.log('   ❌ 该 uid 未启用审计'); process.exit(1) }
  const bwArgs = [
    ...buildBwrapArgs(spec, {
      env: { HOME: spec.home, PATH: '/opt/node/bin:/usr/bin:/usr/sbin:/bin:/sbin', LANG: 'C.UTF-8' },
    }),
    '/opt/node/bin/lark-cli',
    '--version',
  ]
  const rc = await new Promise((res) => {
    const proc = spawn(spec.bwrapBin, bwArgs, { stdio: ['ignore', 'pipe', 'pipe'] })
    let o = ''
    proc.stdout.on('data', (d) => (o += d))
    proc.on('close', (c) => { console.log(`   沙箱内 lark-cli --version → ${o.trim() || '(空)'} exit=${c}`); res(c) })
  })
  void rc
  const sizeAfter = await fs.stat(LOG).then((s) => s.size).catch(() => 0)
  await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
  console.log(`   审计日志 ${sizeBefore} → ${sizeAfter} B`)
  if (sizeAfter <= sizeBefore) { console.log('   ❌ 没记上'); process.exit(1) }
  console.log(`   ✓ 真实租户的调用被真实记录`)
}
