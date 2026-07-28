/**
 * ② kimi 记忆+人设接线测试（2026-07-27）。
 *
 * 锁四件事：
 *  ① ensureKimiMemoryMcp 写 `$KIMI_CODE_HOME/mcp.json`（kimi 官方用户级标准位），
 *     **合并写**保留用户自配 server、0600、幂等。
 *  ② 条目字段只有 url/headers —— 不带 omp 版的 `enabled`（kimi schema 未列，
 *     未知字段有被整体拒收的风险）。
 *  ③ ensureAgentsBlocks 的 h-mem 块认 kimi 的 mcp.json 位（hasAnyMemoryMcp）。
 *  ④ SOUL/全局/积累规则进入 workspace/AGENTS.md 运行镜像，用户正文保留。
 *
 * 跑：node --test test/kimi-harness.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { ensureKimiMemoryMcp, ensureAgentsBlocks } from '../lib/omp-harness.mjs'

async function tmpUserRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kimi-harness-'))
  await fs.mkdir(path.join(root, 'workspace'), { recursive: true })
  return root
}

test('ensureKimiMemoryMcp：新建 mcp.json，0600，字段只有 url/headers', async () => {
  const root = await tmpUserRoot()
  const spec = { uid: 'u-test', userRootHost: root }
  const changed = await ensureKimiMemoryMcp(spec, { port: 18299, token: 'tok-abc' })
  assert.equal(changed, true)
  const file = path.join(root, '.kimi-code', 'mcp.json')
  const st = await fs.stat(file)
  assert.equal(st.mode & 0o777, 0o600, 'token 落盘必须 0600')
  const cfg = JSON.parse(await fs.readFile(file, 'utf8'))
  const entry = cfg.mcpServers['ai-memory']
  assert.equal(entry.url, 'http://127.0.0.1:18299/mcp')
  assert.equal(entry.headers.Authorization, 'Bearer tok-abc')
  assert.deepEqual(
    Object.keys(entry).sort(),
    ['enabledTools', 'headers', 'url'],
    '字段固定三件：url/headers/enabledTools',
  )
  // Moonshot 严格 schema 事故锁（2026-07-27）：白名单必须排除 memory_read_page
  //（root 层 anyOf+type 同级，一个工具 400 拒掉整包 tools）
  assert.ok(!entry.enabledTools.includes('memory_read_page'), 'memory_read_page 会毒死整包 tools')
  assert.ok(entry.enabledTools.includes('memory_query'), '检索主力工具必须在白名单')
  assert.ok(entry.enabledTools.includes('memory_write_page'), '写入工具必须在白名单')
  // 幂等：同参重跑不写盘
  assert.equal(await ensureKimiMemoryMcp(spec, { port: 18299, token: 'tok-abc' }), false)
})

test('ensureKimiMemoryMcp：合并写保留用户自配 server；换 port 更新条目', async () => {
  const root = await tmpUserRoot()
  const dir = path.join(root, '.kimi-code')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(
    path.join(dir, 'mcp.json'),
    JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app/mcp' } } }),
  )
  const spec = { uid: 'u-test', userRootHost: root }
  await ensureKimiMemoryMcp(spec, { port: 18300, token: 't1' })
  let cfg = JSON.parse(await fs.readFile(path.join(dir, 'mcp.json'), 'utf8'))
  assert.equal(cfg.mcpServers.linear.url, 'https://mcp.linear.app/mcp', '用户自配 server 被吞了')
  assert.equal(cfg.mcpServers['ai-memory'].url, 'http://127.0.0.1:18300/mcp')

  await ensureKimiMemoryMcp(spec, { port: 18301, token: 't2' })
  cfg = JSON.parse(await fs.readFile(path.join(dir, 'mcp.json'), 'utf8'))
  assert.equal(cfg.mcpServers['ai-memory'].url, 'http://127.0.0.1:18301/mcp', '换 port 要更新')

  // 缺参不动盘
  assert.equal(await ensureKimiMemoryMcp(spec, { port: 0, token: '' }), false)
})

test('ensureAgentsBlocks：Kimi 获得四源运行镜像；h-mem 认 kimi mcp.json；用户内容保留', async () => {
  const root = await tmpUserRoot()
  const agents = path.join(root, 'workspace', 'AGENTS.md')
  await fs.writeFile(agents, '# 我的约定\n- 用户自己写的规矩，一个字不能丢。\n')
  await fs.writeFile(path.join(root, 'SOUL.md'), '叫我暗号手，说话简短。\n')
  await fs.mkdir(path.join(root, '.grok'), { recursive: true })
  await fs.writeFile(path.join(root, '.grok', 'AGENTS.md'), '所有任务都先验收。\n')
  await fs.writeFile(path.join(root, 'workspace', 'BEHAVIORAL_RULES.md'), '被纠正后不要再犯。\n')
  const spec = { uid: 'u-test', userRootHost: root }

  // 没有任何 mcp.json → 不该有 h-mem 块
  await ensureAgentsBlocks(spec, {})
  let text = await fs.readFile(agents, 'utf8')
  assert.ok(text.includes('用户自己写的规矩，一个字不能丢'), '用户内容必须保留')
  assert.ok(text.includes('<!-- h-soul:begin -->'), 'SOUL 块要注入')
  assert.ok(text.includes('<!-- h-global:begin -->'), '全局约定镜像要注入')
  assert.ok(text.includes('<!-- h-rules:begin -->'), '积累规则镜像要注入')
  assert.ok(text.includes('叫我暗号手'), 'SOUL 正文要在')
  assert.ok(text.includes('所有任务都先验收'), '全局约定正文要在')
  assert.ok(text.includes('被纠正后不要再犯'), '积累规则正文要在')
  assert.ok(text.includes('h-profile-index:start'), '工作区必须有配置索引')
  assert.ok(!text.includes('<!-- h-mem:begin -->'), '无 MCP 时不该教模型用记忆工具')

  // 写 kimi 位 mcp.json → h-mem 块出现（③ 的关键：不能只认 omp 位）
  await ensureKimiMemoryMcp(spec, { port: 18302, token: 't' })
  await ensureAgentsBlocks(spec, {})
  text = await fs.readFile(agents, 'utf8')
  assert.ok(text.includes('<!-- h-mem:begin -->'), 'h-mem 块必须认 .kimi-code/mcp.json')
  assert.ok(text.includes('memory_query'), '记忆检索指引要在')

  // 幂等：重跑不重复追加
  await ensureAgentsBlocks(spec, {})
  const text2 = await fs.readFile(agents, 'utf8')
  assert.equal(text, text2, '幂等：重跑不该再改')
  assert.equal(
    (text2.match(/<!-- h-soul:begin -->/g) || []).length,
    1,
    'h-soul 块不许重复',
  )

  // 摘除后（文件在但 mcpServers 空）→ h-mem 块必须撤下，不许教不存在的工具
  //（2026-07-27 止血实况：只看文件存在会留下幽灵指引）
  await fs.writeFile(path.join(root, '.kimi-code', 'mcp.json'), '{"mcpServers":{}}')
  await ensureAgentsBlocks(spec, {})
  const text3 = await fs.readFile(agents, 'utf8')
  assert.ok(!text3.includes('<!-- h-mem:begin -->'), '空 mcpServers 时 h-mem 块要撤下')
  assert.ok(text3.includes('叫我暗号手'), 'SOUL 块不受影响')
})

test('ensureMemoryScaffold：经 MCP 建两页骨架；已有布局或缺参不动', async () => {
  // scaffold 走 findMemoryFiles（读 H_MEMORY_ROOT）——先指到临时目录再动态 import
  const memRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'scaffold-mem-'))
  process.env.H_MEMORY_ROOT = memRoot
  const { ensureMemoryScaffold } = await import('../lib/memory-seed.mjs')

  // stub MCP server：记录 tools/call，回 jsonrpc result
  const calls = []
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      const j = JSON.parse(body)
      calls.push({ auth: req.headers.authorization, tool: j.params?.name, args: j.params?.arguments })
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { content: [] } }))
    })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port

  try {
    const uid = 'u-scaffold1'
    const ok = await ensureMemoryScaffold(uid, { port, token: 'tk' }, { name: '测试员', org: '总办' })
    assert.equal(ok, true)
    assert.equal(calls.length, 2, '应写全局+项目两页')
    assert.equal(calls[0].auth, 'Bearer tk')
    assert.deepEqual(
      calls.map((c) => c.args.path).sort(),
      ['grok/MEMORY.md', 'grok/workspace-main/MEMORY.md'],
      '路径必须匹配 findMemoryFiles 的两条正则，否则捕获仍然 no-target',
    )
    for (const c of calls) {
      assert.equal(c.tool, 'memory_write_page')
      assert.equal(c.args.workspace, 'default')
      assert.equal(c.args.project, 'main')
      // 服务端会加自己的 frontmatter——body 不许再带一层（双 frontmatter 真机实锤）
      assert.ok(!c.args.body.startsWith('---'), 'body 不许自带 frontmatter')
      assert.match(c.args.body, /^# /, '剥掉 frontmatter 后应直接从标题开始')
    }
    assert.match(calls[0].args.body, /测试员/, '用户称呼要进全局骨架')

    // 已有布局（wiki 里出现 MEMORY.md）→ 不再写
    const wiki = path.join(memRoot, uid, 'wiki', 'p1', 'n1', 'grok')
    await fs.mkdir(wiki, { recursive: true })
    await fs.writeFile(path.join(wiki, 'MEMORY.md'), '# 全局记忆\n真实内容')
    calls.length = 0
    assert.equal(await ensureMemoryScaffold(uid, { port, token: 'tk' }, {}), false)
    assert.equal(calls.length, 0, '已有布局不许重建')

    // 缺参不动
    assert.equal(await ensureMemoryScaffold(uid, null, {}), false)
    assert.equal(await ensureMemoryScaffold(uid, { port: 0, token: '' }, {}), false)
  } finally {
    srv.close()
  }
})
