#!/usr/bin/env node
/**
 * 动作门真机验收（一次性 uid + 真 bwrap 沙箱，不碰任何真实用户目录）。
 * 证四件事：
 *  ① 沙箱内 config.toml 只读 —— agent 删不掉 hooks 声明
 *  ② 门脚本在沙箱内跑得起来，且事件能写回 host 的门日志
 *  ③ audit 模式下**一律 exit 0**（不改变任何 Bot 行为）
 *  ④ 全平台真实用户的 config.toml 都已带上 hooks 托管块
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { buildBwrapArgs, resolveSandboxSpec } from '/home/chuan/feishu-grok-bridge/lib/sandbox.mjs'
import { gateLogPathFor } from '/home/chuan/feishu-grok-bridge/lib/grok-gates.mjs'

const UID = 'u-gate-probe'
const ROOT = `/tmp/h-gate-probe-${process.pid}`
const LOG = gateLogPathFor(UID)
await fs.mkdir(path.join(ROOT, '.grok'), { recursive: true })
await fs.mkdir(path.join(ROOT, 'workspace'), { recursive: true })
await fs.writeFile(path.join(ROOT, '.grok', 'config.toml'), '[models]\ndefault = "grok-code-fast-1"\n')
await fs.unlink(LOG).catch(() => {})

const spec = await resolveSandboxSpec(
  { kind: 'user', uid: UID, cwd: path.join(ROOT, 'workspace'), allowedRoots: [ROOT] },
  { env: { ...process.env, H_ACTION_GATES: 'all', H_GATE_MODE: 'audit', H_LARK_AUDIT: 'all' } },
)
console.log(`spec.gates = ${spec.gates} ${spec.gateSkipReason || ''}`)
if (!spec.gates) process.exit(2)

function run(cmd) {
  const args = [
    ...buildBwrapArgs(spec, {
      env: { HOME: '/home/agent', PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    }),
    '/bin/sh', '-c', cmd,
  ]
  return new Promise((resolve) => {
    const p = spawn(spec.bwrapBin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let o = ''
    let e = ''
    p.stdout.on('data', (d) => (o += d))
    p.stderr.on('data', (d) => (e += d))
    p.on('close', (code) => resolve({ code, o: o.trim(), e: e.trim() }))
  })
}

// ① config.toml 在沙箱内只读
const w = await run('echo TAMPER >> /home/agent/.grok/config.toml 2>&1; echo rc=$?')
console.log(`① 沙箱内改 config.toml → ${w.o.replace(/\n/g, ' | ')}`)
const polluted = (await fs.readFile(path.join(ROOT, '.grok', 'config.toml'), 'utf8')).includes('TAMPER')
console.log(`   host 文件被污染 → ${polluted ? '是 ❌' : '否 ✓'}`)

// ② 门脚本在沙箱内跑，事件写回 host
const before = (await fs.stat(LOG).catch(() => ({ size: 0 }))).size
const PAYLOAD =
  '{"sessionId":"probe1234-x","toolName":"run_terminal_command","toolInput":{"command":"lark-cli calendar +create --description \\"讨论排期\\""}}'
const r = await run(`printf '%s' '${PAYLOAD}' | /shared/bin/h-gate-pretool; echo rc=$?`)
console.log(`② 沙箱内跑门脚本 → ${r.o.replace(/\n/g, ' | ')}${r.e ? ` | stderr=${r.e.slice(0, 80)}` : ''}`)
const after = (await fs.stat(LOG).catch(() => ({ size: 0 }))).size
console.log(`   host 门日志 ${before} → ${after} 字节 ${after > before ? '✓' : '❌'}`)
if (after > before) {
  const txt = await fs.readFile(LOG, 'utf8')
  for (const l of txt.trim().split('\n').slice(-2)) console.log(`   ${l}`)
  console.log(`   隐私：日志含业务内容吗 → ${/讨论排期/.test(txt) ? '含 ❌' : '不含 ✓'}`)
}
console.log(`③ audit 模式退出码 → ${/rc=0/.test(r.o) ? '0 ✓（不改变 Bot 行为）' : '非 0 ❌'}`)

// ④ 真实用户的 config.toml 是否都带上了托管块
const users = await fs.readdir('/srv/h-platform/users')
let have = 0
let miss = []
for (const u of users) {
  const c = `/srv/h-platform/users/${u}/.grok/config.toml`
  const txt = await fs.readFile(c, 'utf8').catch(() => null)
  if (txt === null) continue
  if (txt.includes('h-platform action gates')) have++
  else miss.push(u)
}
console.log(`④ 真实用户 config.toml 带 hooks 托管块：${have} 个${miss.length ? `，缺 ${miss.join(',')}` : '，无遗漏 ✓'}`)

await fs.unlink(LOG).catch(() => {})
await fs.rm(ROOT, { recursive: true, force: true }).catch(() => {})
console.log('（探针日志与临时目录已清理）')
