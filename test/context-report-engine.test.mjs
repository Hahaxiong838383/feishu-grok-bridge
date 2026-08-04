/**
 * 上下文装配实况的引擎适配测试（2026-07-27 尉鸿轩事故后加）。
 *
 * 锁三件事：
 *  ① **kimi 用户不再被 grok 尺子量**——报告按 engine 分支，engine.name 如实，
 *     未接入的能力标 wired:false 而不是「不存在」。
 *  ② **trace-layer 白名单**——F1 轨迹文件含 prompt/reply 全文（隐私域），
 *     报告发公网控制面，正文一个字都不许带出去。
 *  ③ **grok 缺省形状不回归**——老调用方不传 engine，输出必须还是 grok 面。
 *
 * 跑：node --test test/context-report-engine.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// 模块级常量在 import 时读 env —— 必须先设再动态 import
const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'ctx-report-'))
process.env.H_USERS_ROOT = path.join(TMP, 'users')
process.env.H_MEMORY_ROOT = path.join(TMP, 'memory')
process.env.H_SHARED_ROOT = path.join(TMP, 'shared')
const { buildContextReport, runtimeEngineInfo } = await import('../lib/context-report.mjs')

// 隐私锁的暗号：出现在轨迹正文里，绝不允许出现在报告 JSON 里
const SECRET_PROMPT = '暗号XYZZY这是用户对话正文绝不能出境'
const SECRET_REPLY = '回复正文QUUX同样不能出境'

async function seedUser(uid, { engine } = {}) {
  const root = path.join(process.env.H_USERS_ROOT, uid)
  await fs.mkdir(path.join(root, 'workspace'), { recursive: true })
  await fs.writeFile(path.join(root, 'workspace', 'AGENTS.md'), '# 工作区约定\n- 中文简短汇报。\n')
  const day = path.join(root, 'traces', '2026-07-27')
  await fs.mkdir(day, { recursive: true })
  const lines = [
    JSON.stringify({
      ts: '2026-07-27T05:06:32.049Z', type: 'task_begin', taskId: 't-aaa',
      engine, uid, prompt: SECRET_PROMPT, promptChars: SECRET_PROMPT.length,
      historyText: null, historyChars: 0,
    }),
    JSON.stringify({
      ts: '2026-07-27T05:06:36.706Z', type: 'task_end', taskId: 't-aaa',
      ok: true, exitCode: 0, durationMs: 4656, reply: SECRET_REPLY,
      replyChars: SECRET_REPLY.length, error: null, usage: null,
    }),
    JSON.stringify({
      ts: '2026-07-27T06:00:00.000Z', type: 'task_begin', taskId: 't-bbb',
      engine, uid, prompt: SECRET_PROMPT, promptChars: 2,
    }),
    JSON.stringify({
      ts: '2026-07-27T06:01:00.000Z', type: 'task_end', taskId: 't-bbb',
      ok: false, exitCode: 1, durationMs: 60000, reply: '',
      replyChars: 0, error: 'kimi exit 1: something sk-abc123def456ghi789jkl leaked',
    }),
  ]
  await fs.writeFile(path.join(day, 'oc_test.jsonl'), lines.join('\n') + '\n')
  return root
}

test('kimi：按 kimi 装配面出报告（② 后：SOUL 经托管块、记忆走 MCP 探针）', async () => {
  const root = await seedUser('u-kimi1', { engine: 'kimi' })
  const r = await buildContextReport('u-kimi1', { engine: 'kimi' })
  assert.equal(r.engine.name, 'kimi')
  assert.equal(r.engine.bin, '/opt/kimi/kimi', 'bwrap 报告必须展示租户内 kimi 入口，不是宿主路径')
  assert.equal(r.systemPrompt.wired, true, '② 起 SOUL 经 workspace/AGENTS.md 托管块注入')
  assert.match(r.systemPrompt.via, /AGENTS\.md/)
  assert.equal(r.memory.mcpConfigured, null, '无 mcp.json → null（读不到），不是 false')
  assert.ok(r.memory.nativeNa, 'kimi 无引擎原生记忆概念，要标不适用')
  // 托管块落在 workspace/AGENTS.md → splitManaged 形状
  assert.equal(typeof r.conversationHead.agentsWorkspace.managedChars, 'number')
  assert.equal(r.conversationHead.agentsWorkspace.blocks['h-soul'], false)
  assert.ok(!('h-identity' in r.conversationHead.agentsWorkspace.blocks), 'Kimi 不得被 Grok 专属块误判')
  assert.ok(r.conversationHead.agentsGlobalNa, '托管全局块要标不适用，不是「不存在」')
  assert.match(r.conversationHead.managedBlockNote, /Kimi workspace/)
  assert.match(r.conversationHead.profileSources.global.via, /workspace\/AGENTS\.md/)
  assert.match(r.skills.via, /--skills-dir/)
  assert.match(r.scopeNote, /kimi/, 'scopeNote 不能再写死 grok')

  // 写入 mcp.json 后探针翻真
  await fs.mkdir(path.join(root, '.kimi-code'), { recursive: true })
  await fs.writeFile(
    path.join(root, '.kimi-code', 'mcp.json'),
    JSON.stringify({ mcpServers: { 'ai-memory': { url: 'http://127.0.0.1:1/mcp' } } }),
  )
  const r2 = await buildContextReport('u-kimi1', { engine: 'kimi' })
  assert.equal(r2.memory.mcpConfigured, true, 'mcp.json 有 ai-memory → 探针必须翻真')
})

test('引擎运行信息只展示租户可见入口，native 不泄露管理员 HOME', async () => {
  const bwrap = runtimeEngineInfo('grok', { mode: 'bwrap', executionSite: 'dev198' })
  assert.deepEqual(bwrap, {
    mode: 'bwrap',
    executionSite: 'dev198',
    entry: '/opt/grok/grok',
  })
  const native = runtimeEngineInfo('grok', {
    mode: 'native',
    executionSite: 'mini',
    entry: '/Users/rayman.chen/.grok/bin/grok',
  })
  assert.deepEqual(native, {
    mode: 'native',
    executionSite: 'mini',
    entry: '站点共享 H 引擎（native）',
  })
  const r = await buildContextReport('u-native1', {
    engine: 'grok',
    runtime: { mode: 'native', executionSite: 'mini' },
  })
  const json = JSON.stringify(r.engine)
  assert.equal(r.engine.runtime, 'native')
  assert.equal(r.engine.executionSite, 'mini')
  assert.ok(!json.includes('/home/chuan'))
  assert.ok(!json.includes('/Users/'))
})

test('trace-layer：任务解析正确，且正文一个字不出境（隐私锁）', async () => {
  await seedUser('u-kimi2', { engine: 'kimi' })
  const r = await buildContextReport('u-kimi2', { engine: 'kimi' })
  assert.equal(r.trace.source, 'trace-layer')
  assert.equal(r.trace.ok, true)
  assert.equal(r.trace.tasks.length, 2)
  // 新的在前
  assert.equal(r.trace.tasks[0].ok, false)
  assert.equal(r.trace.tasks[0].exitCode, 1)
  assert.equal(r.trace.tasks[1].ok, true)
  assert.equal(r.trace.tasks[1].durationMs, 4656)
  assert.equal(r.trace.tasks[1].promptChars, SECRET_PROMPT.length)
  const json = JSON.stringify(r)
  assert.ok(!json.includes('XYZZY'), 'prompt 正文泄漏进了报告——这是发公网的！')
  assert.ok(!json.includes('QUUX'), 'reply 正文泄漏进了报告——这是发公网的！')
  assert.ok(!json.includes('sk-abc123def456ghi789jkl'), '错误文本必须过 scrubSecrets 再出境')
  assert.ok(json.includes('[已脱敏]'), '错误文本本身要保留（排障靠它），只洗 secret')
})

test('grok 缺省：老调用方不传 engine，形状不回归', async () => {
  const uid = 'u-grok1'
  const root = await seedUser(uid, { engine: 'grok' })
  await fs.mkdir(path.join(root, '.grok'), { recursive: true })
  await fs.writeFile(
    path.join(root, '.grok', 'config.toml'),
    '[mcp_servers.ai-memory]\nurl = "http://127.0.0.1:1"\n[memory]\nenabled = true\n',
  )
  await fs.writeFile(
    path.join(root, '.grok', 'AGENTS.md'),
    [
      '# 全局约定',
      '<!-- h-mem-scope:start -->',
      'scope contract',
      '<!-- h-mem-scope:end -->',
    ].join('\n'),
  )
  const r = await buildContextReport(uid) // 不传 engine
  assert.equal(r.engine.name, 'grok')
  assert.match(r.systemPrompt.via, /--rules 四源配置/)
  assert.equal(r.systemPrompt.wired, true)
  assert.equal(r.memory.wired, true)
  assert.equal(r.memory.mcpConfigured, true, 'grok 记忆探针必须还在探 .grok/config.toml')
  assert.equal(r.memory.memoryEnabled, true)
  assert.deepEqual(
    Object.keys(r.conversationHead.agentsGlobal.blocks).sort(),
    ['ai-memory', 'h-identity', 'h-mem-scope', 'h-method', 'h-profile-index'].sort(),
    'Grok 只检查自己真正要求的托管块',
  )
  assert.equal(r.conversationHead.agentsGlobal.blocks['h-mem-scope'], true)
  assert.equal(r.conversationHead.agentsGlobal.blocks['h-method'], false, 'Grok 真缺的必备块仍必须报缺')
  assert.ok(!('h-soul' in r.conversationHead.agentsGlobal.blocks), 'h-soul 走 --rules，不得误报成 Grok 缺块')
  assert.match(r.conversationHead.managedBlockNote, /--rules 四源配置/)
  assert.equal(r.conversationHead.profileSources.global.exists, true)
  assert.ok(r.conversationHead.profileSources.global.chars > 0)
  // grok 的最近任务仍走引擎日志（细粒度），不是 trace-layer
  assert.notEqual(r.trace?.source, 'trace-layer')
})

test('omp(minimax)：SOUL 经 AGENTS.md 托管块，记忆探 .omp/agent/mcp.json', async () => {
  const root = await seedUser('u-omp1', { engine: 'minimax' })
  const r = await buildContextReport('u-omp1', { engine: 'minimax' })
  assert.equal(r.engine.name, 'minimax')
  assert.equal(r.systemPrompt.wired, true, 'omp 的人设是接了的（ensureAgentsBlocks），别谎报没接')
  assert.match(r.systemPrompt.via, /append-system-prompt/)
  assert.equal(r.memory.mcpConfigured, null, '无 mcp.json → null')
  assert.ok(r.memory.nativeNa)
  // omp 的托管块落在 workspace/AGENTS.md → 必须给 splitManaged 拆分形状
  assert.equal(typeof r.conversationHead.agentsWorkspace.managedChars, 'number')
  assert.equal(r.conversationHead.agentsWorkspace.blocks['h-soul'], false)
  assert.ok(!('h-identity' in r.conversationHead.agentsWorkspace.blocks), 'OMP 不得被 Grok 专属块误判')
  assert.match(r.skills.via, /overlay/)
  assert.equal(r.trace.source, 'trace-layer')

  await fs.mkdir(path.join(root, '.omp', 'agent'), { recursive: true })
  await fs.writeFile(
    path.join(root, '.omp', 'agent', 'mcp.json'),
    JSON.stringify({ mcpServers: { 'ai-memory': { url: 'http://127.0.0.1:1/mcp' } } }),
  )
  const r2 = await buildContextReport('u-omp1', { engine: 'minimax' })
  assert.equal(r2.memory.mcpConfigured, true, 'omp 探针必须探 .omp/agent/mcp.json')
})

test('托管块计入 splitManaged：h-soul 块存在时 managedChars > 0 且标 [有]', async () => {
  const root = await seedUser('u-kimi3', { engine: 'kimi' })
  const soulBlock = [
    '<!-- h-soul:begin -->',
    '## 助手人格与固定信息（用户在平台后台配置，以此为准）',
    '叫我测试员。',
    '<!-- h-soul:end -->',
  ].join('\n')
  await fs.appendFile(path.join(root, 'workspace', 'AGENTS.md'), `\n${soulBlock}\n`)
  const r = await buildContextReport('u-kimi3', { engine: 'kimi' })
  const aw = r.conversationHead.agentsWorkspace
  assert.ok(aw.managedChars > 0, 'h-soul 托管块必须计入 managedChars——恒 0 就是 ① 的标记清单漏了')
  assert.equal(aw.blocks['h-soul'], true)
})

test('未知 engine 值走 sanitizeEngine 兜底成 grok（不炸不猜）', async () => {
  await seedUser('u-weird1', { engine: 'grok' })
  const r = await buildContextReport('u-weird1', { engine: 'made-up-engine' })
  assert.equal(r.engine.name, 'grok')
})
