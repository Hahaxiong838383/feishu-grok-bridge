#!/usr/bin/env node
/**
 * H-P3.4 验收：记忆自动捕获是否真的产生记忆。
 * 与 runner 同一代码路径（resolveSandboxSpec + buildBwrapArgs），沙箱内跑真 grok。
 * 只输出判定与关键证据。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import { userCtx } from '../lib/app-registry.mjs'
import { buildBwrapArgs, buildSandboxEnv, resolveSandboxSpec } from '../lib/sandbox.mjs'
import { createControlClient } from '../lib/control-client.mjs'

// 与 runner 同款：跑前从控制面拉最新 access，作为 XAI_API_KEY 注入
// （grok 不认 auth.json，必须走 XAI_API_KEY —— 见项目记忆）
async function loadEnvFile(f) {
  try {
    for (const l of (await fs.readFile(f, 'utf8')).split('\n')) {
      const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/.exec(l.trim())
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
    }
  } catch {}
}

const uid = process.argv[2] || 'rayman.chen'
const MEM_WIKI = `/srv/h-platform/memory/${uid}/wiki`

async function contentFiles() {
  const out = []
  async function walk(d) {
    let es
    try { es = await fs.readdir(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const f = `${d}/${e.name}`
      if (e.isDirectory()) await walk(f)
      else if (e.name.endsWith('.md') && e.name !== '_meta.md') out.push(f)
    }
  }
  await walk(MEM_WIKI)
  return out
}

const before = await contentFiles()
console.log(`跑之前：非 _meta 内容文件 ${before.length} 个`)

const ctx = userCtx({ uid, name: uid, feishuOpenId: '', appId: 'accept', engine: 'grok' })
const spec = await resolveSandboxSpec(ctx)
const env = buildSandboxEnv(spec)

await loadEnvFile(`${process.env.HOME}/feishu-grok-bridge/.env`)
const cc = createControlClient({
  baseUrl: process.env.H_CONTROL_URL || '',
  token: process.env.H_CONTROL_TOKEN || '',
})
let XAI_KEY = ''
try {
  const d = await cc.fetchCreds(uid)
  XAI_KEY = d?.xai?.access || ''
} catch (e) {
  console.log('  拉凭据失败:', String(e.message || e).slice(0, 120))
}
console.log(`  凭据: ${XAI_KEY ? '已取到 access（长度 ' + XAI_KEY.length + '）' : '未取到 —— A3 无法验证'}`)

function runInSandbox(argv, ms = 180000) {
  return new Promise((resolve) => {
    const credSetenv = XAI_KEY ? ['--setenv', 'XAI_API_KEY', XAI_KEY] : []
    const child = spawn(spec.bwrapBin, [...buildBwrapArgs(spec), ...credSetenv, ...argv], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    const t = setTimeout(() => child.kill('SIGKILL'), ms)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('close', (code) => { clearTimeout(t); resolve({ code, out: out.trim(), err: err.trim() }) })
  })
}

// 一轮真实对话：内容值得记住，且明确要求沉淀
const PROMPT =
  '记住一条长期事实：本平台的部门层 skills 采用 bwrap --ro-bind 只读挂载，' +
  '用户 agent 无法写入。请把这条写进长期记忆，然后用一句中文确认你写了。'

console.log('\n沙箱内跑一轮真实对话（会消耗 xAI 额度）…')
const r = await runInSandbox([
  spec.grokBin, '-p', PROMPT,
  '--permission-mode', 'bypassPermissions', '--always-approve',
  '--max-turns', '14', '--output-format', 'plain', '--no-auto-update',
])
console.log(`  退出码=${r.code}`)
console.log(`  回复：${r.out.slice(0, 300) || '(空)'}`)
if (r.err) console.log(`  stderr：${r.err.slice(0, 300)}`)

// 给异步落盘一点时间
await new Promise((s) => setTimeout(s, 4000))
const after = await contentFiles()
console.log(`\n跑之后：非 _meta 内容文件 ${after.length} 个`)
const added = after.filter((f) => !before.includes(f))
for (const f of added.slice(0, 6)) {
  const body = await fs.readFile(f, 'utf8').catch(() => '')
  console.log(`  + ${f.replace(MEM_WIKI, '')}  (${body.length}B)`)
  console.log(`      ${body.split('\n').slice(0, 6).join('\n      ').slice(0, 400)}`)
}
console.log(`\n【A3 判定】${added.length > 0 ? '✅ 通过：产生了真实记忆内容' : '❌ 未通过：库里仍只有脚手架'}`)
process.exit(added.length > 0 ? 0 : 1)
