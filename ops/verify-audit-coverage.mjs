#!/usr/bin/env node
/**
 * 第 0 层真机验证（用一次性 uid，绝不碰任何真实用户目录）。
 * 同时证明三件事：
 *  ① 审计日志「本来不存在 → 被新代码自动补建」（这是第 0 层能对新租户生效的关键）
 *  ② wrapper 真的挂上了（沙箱内跑 lark-cli，日志出现记录）
 *  ③ lark-cli 透明性没被破坏（--version 正常返回）
 * 用只读命令，不产生任何外部副作用。跑完自清理。
 *
 * ⚠️ 诚实边界：本脚本自己传了 { env: { ...process.env, H_LARK_AUDIT: 'all' } }，
 * 所以它证明的是「开关打开时机制能工作」，**不能证明开关真的开着、真实租户真被覆盖**
 * —— 探针把答案写进了自己的输入。那个问题归 ops/verify-audit-tenants.mjs。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import { buildBwrapArgs, resolveSandboxSpec } from '/home/chuan/feishu-grok-bridge/lib/sandbox.mjs'
import { auditLogPathFor } from '/home/chuan/feishu-grok-bridge/lib/lark-audit.mjs'

const UID = 'u-audit-probe'
const ROOT = `/tmp/h-audit-probe-${process.pid}`
const LOG = auditLogPathFor(UID)

await fs.mkdir(`${ROOT}/workspace`, { recursive: true })

// 前置断言：日志必须**不存在**，否则这次验证证明不了「自动补建」
try {
  await fs.unlink(LOG)
  console.log('（清掉了上一轮遗留的探针日志）')
} catch {}
let existsBefore = true
try {
  await fs.stat(LOG)
} catch {
  existsBefore = false
}
console.log(`① 前置：审计日志存在吗 → ${existsBefore ? '存在（❌ 这轮证明不了补建）' : '不存在 ✓'}`)

const ctx = { kind: 'user', uid: UID, cwd: `${ROOT}/workspace`, allowedRoots: [ROOT] }
const spec = await resolveSandboxSpec(ctx, { env: { ...process.env, H_LARK_AUDIT: 'all' } })

console.log(`② spec.larkAudit = ${spec.larkAudit} ${spec.larkAuditSkipReason || ''}`)
console.log(`   logHost = ${spec.larkAuditLogHost}`)
if (!spec.larkAudit) {
  console.log('!! 未启用 —— 自动补建没起作用，或三个挂载源缺失')
  process.exit(2)
}

const createdNow = await fs
  .stat(LOG)
  .then((s) => ({ ok: true, size: s.size }))
  .catch(() => ({ ok: false }))
console.log(
  `③ resolveSandboxSpec 之后日志被建出来了吗 → ${createdNow.ok ? `是，size=${createdNow.size} ✓` : '否 ❌'}`,
)
const before = createdNow.size || 0

const args = [
  ...buildBwrapArgs(spec, {
    env: { HOME: spec.home, PATH: '/opt/node/bin:/usr/bin:/usr/sbin:/bin:/sbin', LANG: 'C.UTF-8' },
  }),
  '/opt/node/bin/lark-cli',
  '--version',
]
const rc = await new Promise((resolve) => {
  const p = spawn(spec.bwrapBin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  p.stdout.on('data', (d) => (out += d))
  p.stderr.on('data', (d) => (err += d))
  p.on('close', (code) => {
    console.log(`④ 沙箱内 lark-cli --version → stdout=${out.trim().slice(0, 80) || '(空)'}`)
    if (err.trim()) console.log(`   stderr=${err.trim().slice(0, 200)}`)
    resolve(code)
  })
})
console.log(`   exit=${rc} ${rc === 0 ? '(透明性 OK ✓)' : '(⚠️ 非 0)'}`)

const after = (await fs.stat(LOG).catch(() => ({ size: 0 }))).size
console.log(`⑤ 审计日志 ${before} → ${after} 字节`)
let verdict = 1
if (after > before) {
  const fh = await fs.open(LOG, 'r')
  const buf = Buffer.alloc(after - before)
  await fh.read(buf, 0, after - before, before)
  await fh.close()
  for (const l of buf.toString('utf8').trim().split('\n')) console.log(`   ${l}`)
  console.log('\n判定：日志自动补建 ✓ / wrapper 挂载生效 ✓ / lark-cli 正常 ' + (rc === 0 ? '✓' : '⚠️'))
  verdict = 0
} else {
  console.log('\n!! 日志没增长 —— wrapper 没被调用到')
  verdict = 4
}

// 自清理：删掉探针日志与临时根
await fs.unlink(LOG).catch(() => {})
await fs.rm(ROOT, { recursive: true, force: true }).catch(() => {})
console.log('（探针日志与临时目录已清理）')
process.exitCode = verdict
