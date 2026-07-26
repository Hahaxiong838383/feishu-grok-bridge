#!/usr/bin/env node
/**
 * H-F1 · 统一轨迹层 E2E 冒烟（生产同源装配：userCtx + resolveSandboxSpec +
 * makeCredentialSync + 真 runner 真凭据真沙箱；不启动 bridge、不碰飞书）。
 *
 * 验收断言（Gate1 判别性验收）：跑一条最小真任务后，只读 trace 文件回答
 * 「谁在跑 / 注了什么 / 回复完整吗 / 花了多少 token」四问：
 *   1. traces/<today>/<chat>.jsonl 出现 task_begin + task_end 两行且 taskId 关联
 *   2. begin 含 engine/model/prompt（grok 的 model 允许 null=CLI 自管）
 *   3. end.ok=true 且 reply 非空
 *   4. end.usage 三桶非空（grok 走 unified.jsonl 增量；omp 走会话落盘）
 *
 * 用法：node scripts/f1-trace-smoke.mjs [uid] [engine]（默认 rayman.chen grok）
 * ⚠️ 消耗该用户订阅一条最小请求（与既往冒烟同级）。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { userCtx } from '../lib/app-registry.mjs'
import { resolveSandboxSpec, isOmpEngine } from '../lib/sandbox.mjs'
import { createControlClient, makeCredentialSync } from '../lib/control-client.mjs'
import { createGrokRunner } from '../lib/grok-runner.mjs'
import { createOmpRunner } from '../lib/omp-runner.mjs'
import { SessionMapStore } from '../lib/session-map.mjs'
import { readTraceLines } from '../lib/trace.mjs'

// bridge 同款 .env 加载（只补缺，不覆盖已有）
try {
  const raw = await fs.readFile(new URL('../.env', import.meta.url), 'utf8')
  for (const line of raw.split('\n')) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim())
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]
  }
} catch {
  /* .env 缺失时靠外部 env */
}

const uid = process.argv[2] || 'rayman.chen'
const engine = process.argv[3] || 'grok'
const log = (...a) => console.log('[smoke]', ...a)

const ctx = userCtx({ uid, name: uid, feishuOpenId: '', appId: 'f1smoke', engine })
const spec = await resolveSandboxSpec(ctx)
const controlClient = createControlClient({
  baseUrl: process.env.H_CONTROL_URL || '',
  token: process.env.H_CONTROL_TOKEN || '',
  log,
})
if (!controlClient.enabled) {
  console.error('FAIL: control client disabled（缺 H_CONTROL_URL/H_CONTROL_TOKEN）')
  process.exit(2)
}
const syncCredentials = makeCredentialSync({ client: controlClient, spec, engine, uid, log })

const chatId = `f1smoke_${engine}`
const sessionKey = `f1smoke:${engine}:${Date.now()}`
const prompt = '这是一次链路自检。请只回复两个字：收到'

let run
if (isOmpEngine(engine)) {
  run = createOmpRunner({ log, sandbox: spec, syncCredentials }).run
} else {
  const mapStore = new SessionMapStore(path.join(spec.userRootHost, '.f1-smoke-map.json'), { log })
  const runner = createGrokRunner({
    log,
    liveTracker: null,
    archiveSessionDir: async () => {},
    extraEnv: { GROK_ALLOWED_ROOTS: ctx.allowedRoots.join(':'), BRIDGE_ENGINE: engine },
    engine,
    sandbox: spec,
    syncCredentials,
  })
  run = (p, o) => runner.runGrok(p, { ...o, mapStore })
}

log('run start', `uid=${uid}`, `engine=${engine}`)
const t0 = Date.now()
const reply = await run(prompt, {
  sessionKey,
  chatId,
  cwd: ctx.cwd,
  historyText: '【冒烟历史占位】此前无实质对话。',
  sessionRuntime: null,
})
log('reply', JSON.stringify(String(reply).slice(0, 120)), `${Date.now() - t0}ms`)

// usage 采集是 fire-and-forget —— 给收尾链一点时间
await new Promise((r) => setTimeout(r, 3000))

const day = new Date()
const dateDir = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
const traceFile = path.join(spec.userRootHost, 'traces', dateDir, `${chatId}.jsonl`)
const lines = await readTraceLines(traceFile)
const begin = lines.find((l) => l.type === 'task_begin' && l.sessionKey === sessionKey)
const end = lines.find((l) => l.type === 'task_end' && l.taskId === begin?.taskId)

const checks = [
  ['begin 落盘', !!begin],
  ['end 落盘且 taskId 关联', !!end],
  ['engine 记录', begin?.engine === engine],
  ['prompt 全文', begin?.prompt === prompt],
  ['historyText 记录', (begin?.historyChars ?? 0) > 0],
  ['end.ok', end?.ok === true],
  ['reply 非空', (end?.replyChars ?? 0) > 0],
  ['usage 三桶', end?.usage != null && end.usage.input != null && end.usage.output != null],
]
let fails = 0
for (const [name, pass] of checks) {
  console.log(pass ? '  ✓' : '  ✗', name)
  if (!pass) fails += 1
}
if (end?.usage) {
  console.log(
    '  usage:',
    `input=${end.usage.input} output=${end.usage.output} cacheRead=${end.usage.cacheRead}`,
    `via=${end.usage.via}`,
  )
}
console.log(fails === 0 ? `PASS (${engine})` : `FAIL (${engine}): ${fails} checks`)
console.log('trace file:', traceFile)
process.exit(fails === 0 ? 0 : 1)
