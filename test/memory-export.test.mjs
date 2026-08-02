/**
 * H-D1 · 反向导出腿（ai-memory _global → grok 原生 global MEMORY.md）。
 *
 * 锁死的不变式（每条都对应一个真机验证过的坑，见 memory-export.mjs 文件头）：
 * ① 导出文件不得含 grok 脚手架标记行（is_scaffold_template 连坐过滤）
 * ② 每页带 ASCII path 锚（unicode61 中文单 token）
 * ③ 幂等；_global 变化后重导；外来内容（用户/模型手写）永远保留
 * ④ 读 ai-memory 失败 → 不动现有文件（fail-safe）
 * ⑤ kimi/omp（无 .grok/memory）跳过不建树
 * ⑥ stripExportBlock 防回环：剥托管区；缺尾 marker 整段视为托管
 *
 * 跑：node --test test/memory-export.test.mjs
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-memexport-'))
process.env.H_USERS_ROOT = path.join(tmp, 'users')
process.env.H_MEMORY_ROOT = path.join(tmp, 'memory')
after(() => fs.rm(tmp, { recursive: true, force: true }))

const {
  EXPORT_BEGIN,
  EXPORT_END,
  stripExportBlock,
  stripScaffoldLines,
  hasSubstance,
  buildExportBlock,
  ensureNativeExport,
} = await import('../lib/memory-export.mjs')

const SCAFFOLD = `# Global Memory

> This file is automatically managed by Grok's memory system.
> You can also edit it manually — changes will be indexed on next session.

## Preferences

<!-- Add any cross-project preferences here -->
`

/** 建最小同构 ai-memory 库（字段名对齐生产 PRAGMA table_info 实测）。 */
async function seedDb(uid, pages) {
  const dir = path.join(process.env.H_MEMORY_ROOT, uid, 'db')
  await fs.mkdir(dir, { recursive: true })
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path.join(dir, 'memory.sqlite'))
  db.exec(`
    CREATE TABLE workspaces (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE pages (id INTEGER PRIMARY KEY, workspace_id INT, project_id INT,
      path TEXT, title TEXT, body TEXT, is_latest INT);
    INSERT INTO workspaces VALUES (1,'default');
    INSERT INTO projects VALUES (1,'main'),(2,'_global');
  `)
  const ins = db.prepare('INSERT INTO pages (workspace_id,project_id,path,title,body,is_latest) VALUES (?,?,?,?,?,?)')
  for (const p of pages) ins.run(p.ws ?? 1, p.proj ?? 2, p.path, p.title ?? '', p.body, p.latest ?? 1)
  db.close()
}

async function mkGrokTree(uid, memoryMd = SCAFFOLD) {
  const dir = path.join(process.env.H_USERS_ROOT, uid, '.grok', 'memory')
  await fs.mkdir(dir, { recursive: true })
  if (memoryMd != null) await fs.writeFile(path.join(dir, 'MEMORY.md'), memoryMd)
  return path.join(dir, 'MEMORY.md')
}

test('首次导出：托管区就位、含内容与 ASCII 锚、脚手架标记行全剔', async () => {
  const uid = 'u-first'
  await seedDb(uid, [
    { path: 'preferences/time.md', title: '时间偏好', body: '工作日 9:00–19:00，晚上 10 点后不接会议。' },
  ])
  const file = await mkGrokTree(uid)
  const r = await ensureNativeExport(uid)
  assert.equal(r.ok, true)
  assert.equal(r.changed, true)
  assert.equal(r.pages, 1)
  const out = await fs.readFile(file, 'utf8')
  assert.ok(out.startsWith('# Global Memory'), '顶部 H1 缺失')
  assert.equal(out.split(EXPORT_END).length, 2, '托管区应恰好一段')
  assert.ok(out.includes('[preferences/time.md]'), 'ASCII path 锚缺失')
  assert.ok(out.includes('晚上 10 点后不接会议'), '偏好内容缺失')
  // ① 连坐过滤的三个标记行一个都不许留
  assert.ok(!out.includes('Add any cross-project preferences here'), '脚手架注释未剔除')
  assert.ok(!out.includes('automatically managed'), '脚手架 blockquote 未剔除')
  // 幂等
  const again = await ensureNativeExport(uid)
  assert.equal(again.changed, false)
})

test('_global 更新后重导；用户手写的外来内容保留在托管区外', async () => {
  const uid = 'u-update'
  await seedDb(uid, [{ path: 'preferences/food.md', body: '午饭不吃辣。' }])
  const file = await mkGrokTree(uid)
  await ensureNativeExport(uid)
  // 模型 remember / 用户手改：追加外来内容
  await fs.appendFile(file, '\n## Debugging\n\n- prefer rg over grep\n')
  // _global 变化（重灌库）
  await fs.rm(path.join(process.env.H_MEMORY_ROOT, uid), { recursive: true, force: true })
  await seedDb(uid, [{ path: 'preferences/food.md', body: '午饭不吃辣，咖啡要冰的。' }])
  const r = await ensureNativeExport(uid)
  assert.equal(r.changed, true)
  const out = await fs.readFile(file, 'utf8')
  assert.ok(out.includes('咖啡要冰的'), '更新内容未导出')
  assert.ok(!out.includes('午饭不吃辣。\n'), '旧托管内容残留')
  assert.ok(out.includes('prefer rg over grep'), '外来内容被吃了')
  const idx = out.indexOf(EXPORT_END)
  assert.ok(out.indexOf('prefer rg over grep') > idx, '外来内容应在托管区外')
})

test('fail-safe：ai-memory 库不可读时绝不动现有文件', async () => {
  const uid = 'u-failsafe'
  await seedDb(uid, [{ path: 'preferences/a.md', body: '第一版偏好内容。' }])
  const file = await mkGrokTree(uid)
  await ensureNativeExport(uid)
  const before = await fs.readFile(file, 'utf8')
  // 库整个拿掉 = 读失败
  await fs.rm(path.join(process.env.H_MEMORY_ROOT, uid), { recursive: true, force: true })
  const r = await ensureNativeExport(uid)
  assert.equal(r.ok, false)
  assert.equal(await fs.readFile(file, 'utf8'), before, 'fail-safe 被破坏：文件被改了')
})

test('_global 清空后：托管区撤除、外来内容保留；无外来内容回到出厂脚手架', async () => {
  const uid = 'u-clear'
  await seedDb(uid, [{ path: 'preferences/x.md', body: '要被清掉的偏好。' }])
  const file = await mkGrokTree(uid)
  await ensureNativeExport(uid)
  await fs.appendFile(file, '\n- keep me\n')
  // 清空 _global（只留 main 页）
  await fs.rm(path.join(process.env.H_MEMORY_ROOT, uid), { recursive: true, force: true })
  await seedDb(uid, [{ path: 'notes.md', proj: 1, body: 'main 页不该被导出。' }])
  const r = await ensureNativeExport(uid)
  assert.equal(r.changed, true)
  const out = await fs.readFile(file, 'utf8')
  assert.ok(!out.includes('h-export:begin'), '托管区未撤除')
  assert.ok(!out.includes('要被清掉的偏好'), '旧托管内容残留')
  assert.ok(out.includes('- keep me'), '外来内容被吃了')
  assert.ok(!out.includes('main 页不该被导出'), '导出范围泄漏到 main')
})

test('只有 main/非 latest 页时不产生托管区；纯脚手架文件保持原样', async () => {
  const uid = 'u-none'
  await seedDb(uid, [
    { path: 'notes.md', proj: 1, body: 'main 页。' },
    { path: 'preferences/old.md', body: '旧版本。', latest: 0 },
  ])
  const file = await mkGrokTree(uid)
  const r = await ensureNativeExport(uid)
  assert.equal(r.ok, true)
  assert.equal(r.changed, false)
  assert.equal(await fs.readFile(file, 'utf8'), SCAFFOLD, '无内容时不应动文件')
})

test('kimi/omp：无 .grok/memory 树 → skipped 不建树', async () => {
  const uid = 'u-kimi'
  await seedDb(uid, [{ path: 'preferences/k.md', body: 'kimi 用户偏好。' }])
  const r = await ensureNativeExport(uid)
  assert.equal(r.ok, true)
  assert.equal(r.skipped, 'no grok tree')
  await assert.rejects(fs.access(path.join(process.env.H_USERS_ROOT, uid, '.grok')), '不该凭空建树')
})

test('骨架说明页（seed 的 README）说明句被剥掉；纯骨架页不导出', async () => {
  const uid = 'u-seedpage'
  await seedDb(uid, [
    {
      path: 'preferences/README.md',
      title: '常驻个人偏好',
      body:
        '# 常驻个人偏好\n\n这里存放你的长期个人偏好：作息、固定习惯、长期约束。\n对助手说「记住：我晚上 10 点后不接会议」这类话，它会记到这里，并在所有任务里生效。',
    },
  ])
  const file = await mkGrokTree(uid)
  const r = await ensureNativeExport(uid)
  assert.equal(r.ok, true)
  assert.equal(r.changed, false, '纯骨架说明页不该产生导出')
  assert.equal(await fs.readFile(file, 'utf8'), SCAFFOLD)
  // 同页追加了真偏好后要能导出、且说明句不进导出块
  await fs.rm(path.join(process.env.H_MEMORY_ROOT, uid), { recursive: true, force: true })
  await seedDb(uid, [
    {
      path: 'preferences/README.md',
      title: '常驻个人偏好',
      body: '# 常驻个人偏好\n\n这里存放你的长期个人偏好：作息、固定习惯、长期约束。\n\n- 晚上 10 点后不接会议\n',
    },
  ])
  const r2 = await ensureNativeExport(uid)
  assert.equal(r2.changed, true)
  const out = await fs.readFile(file, 'utf8')
  assert.ok(out.includes('晚上 10 点后不接会议'))
  assert.ok(!out.includes('这里存放你的长期个人偏好'), '骨架说明句进了导出块')
})

test('stripExportBlock：剥托管区；缺尾 marker 整段视为托管（宁少导入不回声）', () => {
  const full = `# Global Memory\n\n${EXPORT_BEGIN}\n## 用户常驻偏好\n- 偏好 A\n${EXPORT_END}\n\n- foreign line\n`
  const r = stripExportBlock(full)
  assert.equal(r.hadBlock, true)
  assert.ok(!r.body.includes('偏好 A'))
  assert.ok(r.body.includes('- foreign line'))
  const broken = `# Global Memory\n\n${EXPORT_BEGIN}\n- 偏好 A\n（尾 marker 丢了）`
  const r2 = stripExportBlock(broken)
  assert.equal(r2.hadBlock, true)
  assert.ok(!r2.body.includes('偏好 A'), '缺尾 marker 时托管内容不得泄回')
  assert.equal(stripExportBlock('plain').hadBlock, false)
})

test('buildExportBlock：中文正文带 ASCII 锚；超长单页截断', () => {
  const out = buildExportBlock([
    { path: 'preferences/time.md', title: '时间偏好', body: '晚上 10 点后不接会议。' },
    { path: 'preferences/long.md', title: '', body: '长'.repeat(2000) },
  ])
  assert.ok(out.includes('[preferences/time.md]'))
  assert.ok(out.includes('时间偏好'))
  assert.ok(out.includes('…'), '超长页未截断')
  assert.ok(out.length < 2200, `块体积失控: ${out.length}`)
})

test('hasSubstance / stripScaffoldLines 边界', () => {
  assert.equal(hasSubstance('## 标题\n\n<!-- 注释 -->\n'), false)
  assert.equal(hasSubstance('## 标题\n- 一条内容\n'), true)
  const kept = stripScaffoldLines(SCAFFOLD)
  assert.ok(!kept.includes('automatically managed'))
  assert.ok(kept.includes('# Global Memory'), '非脚手架行不该被误删')
})

test('memory-sync 接线：导出在导入前；导入剥托管区并按剥后内容入库/检疫', async () => {
  const source = await fs.readFile(new URL('../lib/memory-sync.mjs', import.meta.url), 'utf8')
  const start = source.indexOf('export async function syncUserGrokMemory')
  const end = source.indexOf('\n}', start) + 2
  const body = source.slice(start, end)
  // 导出腿在扫源文件之前（本轮导入读到导出后的新文件）
  assert.ok(body.indexOf('ensureNativeExport') >= 0, '导出腿没接进 sync')
  assert.ok(body.indexOf('ensureNativeExport') < body.indexOf('walkMd'), '导出必须在导入循环之前')
  // 防回环：剥托管区 + exportOnly 记账 + 空内容跳过
  assert.ok(body.includes('stripExportBlock'), '导入侧没剥托管区')
  assert.ok(body.includes('exportOnly: true'), '纯托管文件缺 exportOnly 记账')
  // 入库与检疫都必须吃剥后内容，不许再用原始 content
  assert.match(body, /classifyHr\(importBody\)/)
  assert.match(body, /scrubSecrets\(importBody\)/)
  assert.doesNotMatch(body, /scrubSecrets\(content\)/)
})

test('MCP 兜底：sqlite 直读不可用时经 memory_recent/read_page 导出（Mini node22 场景）', async () => {
  const http = await import('node:http')
  const uid = 'u-mcpfallback'
  await mkGrokTree(uid) // 有 .grok/memory 但**不建 db** → 直读必失败（no db）
  const calls = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const body = JSON.parse(raw)
      const { name, arguments: args } = body.params
      calls.push({ name, args })
      const payload =
        name === 'memory_recent'
          ? { hits: [{ path: 'preferences/mcp.md', title: 'MCP 偏好', rank: 1 }] }
          : { path: 'preferences/mcp.md', title: 'MCP 偏好', body: '# MCP 偏好\n\n- 走服务 API 读到的偏好内容。' }
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ text: JSON.stringify(payload) }], isError: false } }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const r = await ensureNativeExport(uid, { mem: { port, token: 'tok-test' } })
    assert.equal(r.ok, true, `应经 MCP 成功：${r.reason || ''}`)
    assert.equal(r.changed, true)
    const out = await fs.readFile(path.join(process.env.H_USERS_ROOT, uid, '.grok', 'memory', 'MEMORY.md'), 'utf8')
    assert.ok(out.includes('[preferences/mcp.md]'), 'MCP 页锚缺失')
    assert.ok(out.includes('走服务 API 读到的偏好内容'), 'MCP 页正文缺失')
    // 作用域必须显式钉死（沙箱无 hooks 判空陷阱同源）
    for (const c of calls) {
      assert.equal(c.args.workspace, 'default', `${c.name} 漏 workspace`)
      assert.equal(c.args.project, '_global', `${c.name} 作用域不对`)
    }
  } finally {
    server.close()
  }
})

test('sqlite 与 MCP 双失败 → fail-safe 不动现有文件', async () => {
  const uid = 'u-doublefail'
  const file = await mkGrokTree(uid, '# Global Memory\n\n- 既有内容别动我\n')
  const r = await ensureNativeExport(uid, { mem: { port: 1, token: 'tok' } }) // 端口 1 必连不上
  assert.equal(r.ok, false)
  assert.match(r.reason, /双失败/)
  assert.equal(await fs.readFile(file, 'utf8'), '# Global Memory\n\n- 既有内容别动我\n')
})
