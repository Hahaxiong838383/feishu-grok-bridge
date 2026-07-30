#!/usr/bin/env node
/**
 * enforce 切换的**真沙箱**验证（一次性 uid，不碰真实用户）。
 * host 上跑门脚本是假验证——脚本读的 /shared/policy/gates.conf 是沙箱内路径，
 * host 上不存在，会静默回落到 env 的默认值。今晚已经在这上面栽过一次。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { buildBwrapArgs, resolveSandboxSpec } from '/home/chuan/feishu-grok-bridge/lib/sandbox.mjs'
import { gateLogPathFor } from '/home/chuan/feishu-grok-bridge/lib/grok-gates.mjs'

const UID = 'u-enforce-probe'
const ROOT = `/tmp/h-enf-${process.pid}`
const LOG = gateLogPathFor(UID)
await fs.mkdir(path.join(ROOT, 'workspace'), { recursive: true })
await fs.mkdir(path.join(ROOT, '.grok'), { recursive: true })
await fs.writeFile(path.join(ROOT, '.grok', 'config.toml'), '[models]\n')
await fs.unlink(LOG).catch(() => {})

const spec = await resolveSandboxSpec(
  { kind: 'user', uid: UID, cwd: path.join(ROOT, 'workspace'), allowedRoots: [ROOT] },
  { env: { ...process.env, H_ACTION_GATES: 'all', H_GATE_MODE: 'audit', H_LARK_AUDIT: '0' } },
)
// ↑ env 里**故意**写 audit：conf 里是 enforce，要证明 conf 赢

function run(payload) {
  const args = [
    ...buildBwrapArgs(spec, {
      env: { HOME: '/home/agent', PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    }),
    '/bin/sh', '-c',
    `printf '%s' '${payload.replace(/'/g, `'"'"'`)}' | /shared/bin/h-gate-pretool; echo "rc=$?"`,
  ]
  return new Promise((resolve) => {
    const p = spawn(spec.bwrapBin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let o = ''
    let e = ''
    p.stdout.on('data', (d) => (o += d))
    p.stderr.on('data', (d) => (e += d))
    p.on('close', () => resolve({ o: o.trim(), e: e.trim() }))
  })
}

const P = (sid, cmd) =>
  JSON.stringify({ sessionId: `${sid}-x`, toolName: 'run_terminal_command', toolInput: { command: cmd } })

const CASES = [
  ['① 一行流水账（应被拒）', 'aa111111', 'lark-cli calendar +create --description "讨论排期" --start x'],
  ['② 照做用 $(cat)（应放行）', 'bb222222', 'lark-cli calendar +create --summary "【可删】x" --description "$(cat /tmp/d.md)" --start x'],
  // ③ 用产品专家的真实写法：粗体多段 + 真换行。它不含【MODE】也不含「背景/诉求」，
  //    川哥认可「没问题」——门必须放行，否则就是按我的词表误拦用户认可的产物。
  ['③ 粗体多段真换行（产品专家写法，应放行）', 'cc333333', 'lark-cli calendar +create --summary "周会" --description "**议题**：动作门验证\n\n**目的**：验证流程\n\n**议程**：\n1. 建日程\n2. 回读校验" --start x'],
  ['④ 内联【MODE】骨架多段（应放行）', 'gg777777', 'lark-cli calendar +create --summary "周会" --description "【交付】\n\nB 背景：x\nR 诉求：y" --start x'],
  ['⑤ 字面反斜杠 n（应被拒）', 'hh888888', 'lark-cli calendar +create --description "测试\\n\\n**目的**：x" --start x'],
  ['⑥ 普通命令（不该被门碰）', 'dd444444', 'ls -la /home/agent'],
  ['⑦ 显式豁免（应放行）', 'ee555555', 'lark-cli calendar +create --description "format-exempt 用户要求简短" --start x'],
]

for (const [name, sid, cmd] of CASES) {
  const r = await run(P(sid, cmd))
  const rc = (r.o.match(/rc=(\d+)/) || [])[1]
  const msg = r.e.split('\n')[0] || ''
  console.log(`${name}  rc=${rc}${msg ? `\n     ↳ ${msg.slice(0, 90)}` : ''}`)
}

console.log('\n=== 保险丝：同一 session 连撞 4 次 ===')
for (let i = 1; i <= 4; i++) {
  const r = await run(P('ff666666', 'lark-cli calendar +create --description "讨论排期" --start x'))
  const rc = (r.o.match(/rc=(\d+)/) || [])[1]
  console.log(`  第 ${i} 次 rc=${rc} ${rc === '0' ? '(放行)' : '(拒绝)'}`)
}

console.log('\n=== 门日志 ===')
const txt = await fs.readFile(LOG, 'utf8').catch(() => '')
for (const l of txt.trim().split('\n')) if (l) console.log('  ' + l.replace(/\t/g, ' | '))

await fs.unlink(LOG).catch(() => {})
await fs.rm(ROOT, { recursive: true, force: true }).catch(() => {})
console.log('\n（探针已清理）')
