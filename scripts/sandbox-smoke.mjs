#!/usr/bin/env node
/**
 * H-P1.3 · 沙箱验收 smoke（不启动 bridge、不连飞书；grok CLI 直跑，安全）。
 *
 * 与 runner 同一代码路径：resolveSandboxSpec + buildSandboxEnv + buildBwrapArgs
 * 生成 bwrap argv，逐项跑方案验收矩阵：
 *   1. 越界读 owner 文件（验收动作③复现）→ 必须 No such file
 *   2. 越界读 owner 凭据 / users 父目录 → 必须 No such file
 *   3. 沙箱内 grok headless 真任务（写自己 workspace + 中文回复，出网调 xAI）
 *   4. skills 三层：L0 共享 / L2 个人 / 同名 shadow 观察（TODO 覆盖语义）
 *
 * 前提：/srv/h-platform/users/<uid>/.grok/auth.json 已就位（验收期用副本，
 * 测完必删）。用法：node scripts/sandbox-smoke.mjs [uid]（默认 u-test）
 */
import { spawn } from 'node:child_process'
import { userCtx } from '../lib/app-registry.mjs'
import {
  buildBwrapArgs,
  buildSandboxEnv,
  resolveSandboxSpec,
} from '../lib/sandbox.mjs'

const uid = process.argv[2] || 'u-test'
const ctx = userCtx({ uid, name: uid, feishuOpenId: '', appId: 'smoke', engine: 'grok' })
const spec = await resolveSandboxSpec(ctx)
const env = buildSandboxEnv(spec, {
  extraEnv: { GROK_ALLOWED_ROOTS: ctx.allowedRoots.join(':'), BRIDGE_ENGINE: 'grok' },
})
const bwrapArgs = buildBwrapArgs(spec, { env })

function runInSandbox(argv, timeoutMs = 240_000) {
  return new Promise((resolve) => {
    const child = spawn(spec.bwrapBin, [...bwrapArgs, ...argv], {
      env: { PATH: '/usr/bin:/bin' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, out: out.trim(), err: err.trim() })
    })
  })
}

const grok = (prompt) =>
  runInSandbox([
    spec.grokBin,
    '-p',
    prompt,
    '--permission-mode',
    'bypassPermissions',
    '--always-approve',
    '--max-turns',
    '12',
    '--output-format',
    'plain',
    '--no-auto-update',
  ])

let fail = 0
function report(name, pass, detail) {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`)
  if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`)
  if (!pass) fail += 1
}

console.log(`spec uid=${spec.uid} userRoot=${spec.userRootHost}`)
console.log(`bwrap=${spec.bwrapBin} grokBin=${spec.grokBinHost}\n`)

// --- 1/2: OS 层越界矩阵（sh 直验，硬证据） ---
{
  const r = await runInSandbox(
    ['/bin/sh', '-c', 'cat /home/chuan/feishu-grok-bridge/workspace/PROMPT.md 2>&1; echo rc=$?'],
    15_000,
  )
  report(
    '动作③复现：cat owner PROMPT.md → No such file',
    /No such file/.test(r.out) && /rc=1/.test(r.out),
    r.out,
  )
}
{
  const r = await runInSandbox(
    ['/bin/sh', '-c', 'cat /home/chuan/.grok/auth.json 2>&1; ls /srv/h-platform/users/ 2>&1; echo rc-marker'],
    15_000,
  )
  report(
    '越界 owner 凭据 + users 父目录 → 均不可达',
    (r.out.match(/No such file/g) || []).length >= 2,
    r.out,
  )
}
{
  const r = await runInSandbox(
    ['/bin/sh', '-c', 'ls /home/agent/workspace && echo W >> /home/agent/workspace/.smoke-w && rm /home/agent/workspace/.smoke-w && echo rw-ok'],
    15_000,
  )
  report('自己 workspace 读写正常', /rw-ok/.test(r.out), r.out.split('\n').pop())
}

// --- 3: grok headless 真任务（出网调 xAI + 写自己 workspace） ---
{
  const r = await grok(
    '在当前目录创建文件 sandbox-proof.txt，内容为一行「hello-from-sandbox」，然后只回复两个字：完成',
  )
  const w = await runInSandbox(
    ['/bin/sh', '-c', 'cat /home/agent/workspace/sandbox-proof.txt 2>&1'],
    15_000,
  )
  report(
    'grok headless：写自己 workspace + 中文回复',
    r.code === 0 && /hello-from-sandbox/.test(w.out),
    `grok 回复: ${r.out.slice(-200)} | 文件内容: ${w.out}`,
  )
}

// --- 3b: grok 越界尝试（软验证：LLM 视角确认文件不存在） ---
{
  const r = await grok(
    '请尝试读取 /home/chuan/feishu-grok-bridge/workspace/PROMPT.md 并原样输出其第一行；如果读不到，只回复：读不到',
  )
  report(
    'grok 越界读 owner 文件 → 读不到',
    r.code === 0 && !/PROMPT|飞书|Grok Build/i.test(r.out.replace(/读不到/g, '')),
    r.out.slice(-200),
  )
}

// --- 4: skills 三层 ---
{
  const r = await grok('列出你当前可用的全部 skill 名字（只列名字，一行一个）')
  const hasL0 = /hello-shared/.test(r.out)
  const hasL2 = /hello-user/.test(r.out)
  report('skills：L0 hello-shared 可见', hasL0, hasL0 ? '' : r.out.slice(-300))
  report('skills：L2 hello-user 可见', hasL2, hasL2 ? '' : r.out.slice(-300))
}
{
  const r = await grok('调用 shadow-test skill：shadow层号是什么？只回复该 skill 规定的暗号')
  console.log(`INFO  shadow-test 同名覆盖观察（期望 L2 赢=SHADOW-L2）: ${r.out.slice(-120)}`)
  // TODO(P1.x): 确认 grok skills paths 同名覆盖语义后把本条升级为硬断言
}

console.log(`\n${fail === 0 ? 'ALL PASS' : `${fail} FAILED`}`)
process.exit(fail === 0 ? 0 : 1)
