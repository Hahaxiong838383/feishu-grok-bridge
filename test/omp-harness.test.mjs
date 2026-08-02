/**
 * omp 平台 harness 注入（SOUL/方法论/记忆 → workspace/AGENTS.md 托管块 +
 * ai-memory MCP → .omp/agent/mcp.json）。
 *
 * 锁：①托管块幂等且**用户自写内容永远保留**；②SOUL 编辑后下一次 ensure
 * 即更新；③mcp.json 合并写不覆盖用户自配 server；④无 SOUL/无 MCP 时对应
 * 块不出现（不注入空壳）。
 *
 * 跑：node --test test/omp-harness.test.mjs
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  OMP_SKILLS_OVERLAY,
  buildSystemAppend,
  ensureAgentsBlocks,
  ensureOmpMemoryMcp,
  ensureOmpSkillsConfig,
} from '../lib/omp-harness.mjs'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-ompharness-'))
after(() => fs.rm(tmp, { recursive: true, force: true }))

function mkSpec(name) {
  const root = path.join(tmp, name)
  return { uid: name, userRootHost: root }
}

test('首次注入：四源镜像+方法论块就位，用户内容保留；无 mcp.json 不出记忆块', async () => {
  const spec = mkSpec('u1')
  await fs.mkdir(path.join(spec.userRootHost, 'workspace'), { recursive: true })
  await fs.mkdir(path.join(spec.userRootHost, '.grok'), { recursive: true })
  await fs.writeFile(path.join(spec.userRootHost, 'SOUL.md'), '# 人格\n称呼：暗号手\n')
  await fs.writeFile(path.join(spec.userRootHost, '.grok', 'AGENTS.md'), '## 通用\n- 全局规则\n')
  await fs.writeFile(
    path.join(spec.userRootHost, 'workspace', 'AGENTS.md'),
    '# 约定\n- 用户自己写的规矩\n',
  )
  const changed = await ensureAgentsBlocks(spec)
  assert.equal(changed, true)
  const out = await fs.readFile(path.join(spec.userRootHost, 'workspace', 'AGENTS.md'), 'utf8')
  assert.ok(out.includes('- 用户自己写的规矩'), '用户内容被吃了')
  assert.ok(out.includes('称呼：暗号手'), 'SOUL 正文没进托管块')
  assert.ok(out.includes('全局规则'), '全局约定没进 h-global 镜像')
  assert.equal(out.match(/h-global:begin/g).length, 1, 'global 块重复注入')
  assert.ok(out.includes('平台默认工作方法'), '方法论块缺失')
  assert.ok(out.includes('用户自写规则优先'), '没讲清覆盖关系')
  assert.ok(!out.includes('ai-memory MCP'), '没有 mcp.json 却注入了记忆指引')
  // 幂等：立刻再跑无写入
  assert.equal(await ensureAgentsBlocks(spec), false)
})

test('SOUL 改动后下一次 ensure 即更新（块替换，不叠加）', async () => {
  const spec = mkSpec('u2')
  await fs.mkdir(path.join(spec.userRootHost, 'workspace'), { recursive: true })
  await fs.writeFile(path.join(spec.userRootHost, 'SOUL.md'), '旧人格 v1\n')
  await ensureAgentsBlocks(spec)
  await fs.writeFile(path.join(spec.userRootHost, 'SOUL.md'), '新人格 v2\n')
  assert.equal(await ensureAgentsBlocks(spec), true)
  const out = await fs.readFile(path.join(spec.userRootHost, 'workspace', 'AGENTS.md'), 'utf8')
  assert.ok(out.includes('新人格 v2'))
  assert.ok(!out.includes('旧人格 v1'), '旧块没被替换而是叠加了')
  assert.equal(out.match(/h-soul:begin/g).length, 1, 'soul 块重复注入')
})

test('行为规则改动后下一次 ensure 同步给 Kimi/OMP，用户内容不被覆盖', async () => {
  const spec = mkSpec('u-rules')
  await fs.mkdir(path.join(spec.userRootHost, 'workspace'), { recursive: true })
  await fs.writeFile(path.join(spec.userRootHost, 'workspace', 'AGENTS.md'), '# 用户约定\n- 保留我\n')
  const rulesPath = path.join(spec.userRootHost, 'workspace', 'BEHAVIORAL_RULES.md')
  await fs.writeFile(rulesPath, '# 规则 v1\n- 先回读\n')
  await ensureAgentsBlocks(spec)
  await fs.writeFile(rulesPath, '# 规则 v2\n- 先验收\n')
  assert.equal(await ensureAgentsBlocks(spec), true)
  const out = await fs.readFile(path.join(spec.userRootHost, 'workspace', 'AGENTS.md'), 'utf8')
  assert.ok(out.includes('- 保留我'))
  assert.ok(out.includes('规则 v2'))
  assert.ok(!out.includes('规则 v1'))
  assert.equal(out.match(/h-rules:begin/g).length, 1)
})

test('system append 确定性包含四类用户配置和冲突路由', async () => {
  const spec = mkSpec('u-runtime')
  await fs.mkdir(path.join(spec.userRootHost, '.grok'), { recursive: true })
  await fs.mkdir(path.join(spec.userRootHost, 'workspace'), { recursive: true })
  await fs.writeFile(path.join(spec.userRootHost, 'SOUL.md'), '# 人格\n- 称呼我：川哥\n')
  await fs.writeFile(path.join(spec.userRootHost, '.grok', 'AGENTS.md'), '## 全局\n- 所有任务先验收\n')
  await fs.writeFile(path.join(spec.userRootHost, 'workspace', 'AGENTS.md'), '# 工作区\n- 只改当前仓库\n')
  await fs.writeFile(path.join(spec.userRootHost, 'workspace', 'BEHAVIORAL_RULES.md'), '# 规则\n- 不重复犯错\n')
  const out = await buildSystemAppend(spec)
  for (const needle of ['称呼我：川哥', '所有任务先验收', '只改当前仓库', '不重复犯错']) {
    assert.ok(out.includes(needle), `system append 缺少：${needle}`)
  }
  assert.ok(out.includes('身份、称呼、语气和协作风格只认 SOUL.md'))
  // 2026-08-02 教法互斥修复：旧句「做事偏好只认 SOUL」与 P25（偏好认记忆、
  // 不一致摆两出处）打架，真机实锤 bot 首句直接「听 SOUL.md 的」。锁死新归属。
  assert.ok(out.includes('常驻偏好与长期事实以助手记忆为准'), '偏好归属句缺失')
  assert.ok(out.includes('摆给用户确认'), '两出处仲裁句缺失')
  assert.ok(!out.includes('做事偏好只认'), '旧互斥措辞回归')
})

test('mcp.json：注入 ai-memory、保留用户自配 server、幂等；注入后记忆指引块出现', async () => {
  const spec = mkSpec('u3')
  const dir = path.join(spec.userRootHost, '.omp', 'agent')
  await fs.mkdir(dir, { recursive: true })
  await fs.mkdir(path.join(spec.userRootHost, 'workspace'), { recursive: true })
  await fs.writeFile(
    path.join(dir, 'mcp.json'),
    JSON.stringify({ mcpServers: { mytool: { url: 'http://x/mcp' } } }),
  )
  assert.equal(await ensureOmpMemoryMcp(spec, { port: 4321, token: 'tok-abc' }), true)
  const cfg = JSON.parse(await fs.readFile(path.join(dir, 'mcp.json'), 'utf8'))
  assert.equal(cfg.mcpServers['ai-memory'].url, 'http://127.0.0.1:4321/mcp')
  assert.equal(cfg.mcpServers['ai-memory'].headers.Authorization, 'Bearer tok-abc')
  assert.ok(cfg.mcpServers.mytool, '用户自配 server 被覆盖了')
  assert.equal(await ensureOmpMemoryMcp(spec, { port: 4321, token: 'tok-abc' }), false)
  // 有 mcp.json 后，AGENTS.md 出现记忆指引块
  await ensureAgentsBlocks(spec)
  const out = await fs.readFile(path.join(spec.userRootHost, 'workspace', 'AGENTS.md'), 'utf8')
  assert.ok(out.includes('memory_query'), '记忆指引块缺失')
  // 检索姿势必须是 scopes 双对象（main + _global）。2026-08-01 实锤：用户常驻
  // 偏好按 ai-memory 设计写进 _global，显式 main 查询不做 union → 写得进读不出。
  // 这三条断言锁「检索不得退回纯 main」这个不变式。
  assert.ok(out.includes('查两次'), '检索指引没教分两次查')
  assert.ok(out.includes('"_global"'), '检索指引丢了 _global——盲区会回来')
  assert.ok(out.includes('两次都空'), '缺「两次都空才许下结论」的护栏')
  assert.ok(out.includes('scope:"global"') || out.includes('scope: "global"'), '缺常驻偏好的写入指引')
})

test('无 SOUL 无 workspace/AGENTS.md：从零建文件，只含方法论块', async () => {
  const spec = mkSpec('u4')
  await fs.mkdir(path.join(spec.userRootHost, 'workspace'), { recursive: true })
  await ensureAgentsBlocks(spec)
  const out = await fs.readFile(path.join(spec.userRootHost, 'workspace', 'AGENTS.md'), 'utf8')
  assert.ok(out.includes('平台默认工作方法'))
  assert.ok(!out.includes('h-soul:begin'), '无 SOUL 不该有 soul 块')
})

test('F2 skills overlay：三层路径齐全、L2 在前、幂等、沙箱路径常量对齐', async () => {
  const spec = mkSpec('u-skills')
  const first = await ensureOmpSkillsConfig(spec)
  assert.equal(first, true, '首次应写入')
  const file = path.join(spec.userRootHost, '.omp', 'h-skills.yml')
  const text = await fs.readFile(file, 'utf8')
  assert.ok(text.includes('customDirectories'), '缺 customDirectories 键')
  const l2 = text.indexOf('/home/agent/.grok/skills')
  const l1 = text.indexOf('/org/skills')
  const l0 = text.indexOf('/shared/skills')
  assert.ok(l2 > 0 && l1 > 0 && l0 > 0, `三层路径不齐：L2=${l2} L1=${l1} L0=${l0}`)
  assert.ok(l2 < l1 && l1 < l0, '顺序必须 L2 > L1 > L0（个人覆盖共享的意图位）')
  // 幂等：内容未变不重写
  assert.equal(await ensureOmpSkillsConfig(spec), false, '二次 ensure 应为 no-op')
  // 沙箱内 overlay 路径与宿主落盘位置同名（.omp/h-skills.yml）
  assert.ok(OMP_SKILLS_OVERLAY.endsWith('/.omp/h-skills.yml'), 'overlay 沙箱路径漂了')
})
