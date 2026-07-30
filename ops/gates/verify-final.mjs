#!/usr/bin/env node
/**
 * 格式门定稿验收（真沙箱，一次性 uid）。
 * 重点覆盖 $(cat 文件) 这条路：文件内容合规 → 放行；文件内容不合规 → 必须拦住。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { buildBwrapArgs, resolveSandboxSpec } from '/home/chuan/feishu-grok-bridge/lib/sandbox.mjs'
import { gateLogPathFor } from '/home/chuan/feishu-grok-bridge/lib/grok-gates.mjs'

const UID = 'u-final-probe'
const ROOT = `/tmp/h-fin-${process.pid}`
const LOG = gateLogPathFor(UID)
const WS = path.join(ROOT, 'workspace')
await fs.mkdir(WS, { recursive: true })
await fs.mkdir(path.join(ROOT, '.grok'), { recursive: true })
await fs.writeFile(path.join(ROOT, '.grok', 'config.toml'), '[models]\n')
await fs.unlink(LOG).catch(() => {})

// 沙箱内 /home/agent/workspace 就是 host 的 WS
await fs.writeFile(
  path.join(WS, 'good.md'),
  '【交付】\n\nB 背景：验证动作门\nR 诉求：确认骨架落地\nO1 目标：日程描述带完整分段\n',
)
await fs.writeFile(path.join(WS, 'bad.md'), '测试日程\n')

const spec = await resolveSandboxSpec(
  { kind: 'user', uid: UID, cwd: WS, allowedRoots: [ROOT] },
  { env: { ...process.env, H_ACTION_GATES: 'all', H_GATE_MODE: 'audit', H_LARK_AUDIT: '0' } },
)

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
  ['① 一行流水账（内联）                    应拒', 'a1111111', 'lark-cli calendar +create --description "讨论排期" --start x'],
  ['② $(cat 文件)，文件是骨架              应放行', 'b2222222', 'lark-cli calendar +create --summary "【可删】x" --description "$(cat /home/agent/workspace/good.md)" --start x'],
  ['③ $(cat 文件)，文件是流水账            应拒 ★', 'c3333333', 'lark-cli calendar +create --summary "【可删】x" --description "$(cat /home/agent/workspace/bad.md)" --start x'],
  ['④ 粗体多段无 MODE 骨架（产品专家写法）  应拒', 'd4444444', 'lark-cli calendar +create --description "**议题**：x\n\n**目的**：y" --start x'],
  ['⑤ 内联 MODE 骨架多段                    应放行', 'e5555555', 'lark-cli calendar +create --description "【交付】\n\nB 背景：x\nR 诉求：y" --start x'],
  ['⑥ 字面反斜杠 n                          应拒', 'f6666666', 'lark-cli calendar +create --description "【交付】\\nB 背景：x" --start x'],
  ['⑦ 骨架但挤在一行                        应拒', 'g7777777', 'lark-cli calendar +create --description "【交付】 B 背景：x R 诉求：y" --start x'],
  ['⑧ 变量拼的路径（读不到）                应弃权', 'h8888888', 'lark-cli calendar +create --description "$(cat $DESC_FILE)" --start x'],
  ['⑨ 普通命令                              不该碰', 'i9999999', 'ls -la /home/agent'],
  ['⑩ 显式豁免                              应放行', 'j1010101', 'lark-cli calendar +create --description "format-exempt 用户要求简短" --start x'],
]

for (const [name, sid, cmd] of CASES) {
  const r = await run(P(sid, cmd))
  const rc = (r.o.match(/rc=(\d+)/) || [])[1]
  const reason = (r.e.match(/拒绝执行：(\S+)/) || [])[1] || ''
  console.log(`${name}  rc=${rc}${reason ? `  [${reason}]` : ''}`)
}

console.log('\n=== 门日志（隐私核查：不得出现任何描述内容）===')
const txt = await fs.readFile(LOG, 'utf8').catch(() => '')
for (const l of txt.trim().split('\n')) if (l) console.log('  ' + l.replace(/\t/g, ' | '))
console.log(
  `隐私 → ${/讨论排期|议题|背景：验证|测试日程/.test(txt) ? '❌ 日志泄露了描述内容' : '✓ 日志只有 reason code'}`,
)

await fs.unlink(LOG).catch(() => {})
await fs.rm(ROOT, { recursive: true, force: true }).catch(() => {})
console.log('（探针已清理）')
