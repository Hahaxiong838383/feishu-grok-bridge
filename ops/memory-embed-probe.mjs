#!/usr/bin/env node
/**
 * dev198 本机 embedding × ai-memory 端到端探针（写→embed→语义检索→对撞→删净）。
 *
 * 证据设计：
 * - 内容任意生造（库里不可能预存在）——测的是链路不是已有数据；
 * - 查询与正文**无词面重叠**（FTS 帮不上忙）——语义命中只能来自向量腿；
 * - sqlite 直读 page_embeddings 做数据面对撞（服务读数 vs 磁盘同口径）；
 * - 阅后即焚，删后复查零残留。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const BR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const raw = await fs.readFile(`${BR}/.env`, 'utf8')
for (const line of raw.split('\n')) {
  const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim())
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]
}
const { mcpCall } = await import(`${BR}/lib/memory-sync.mjs`)
const { backfillEmbeddings } = await import(`${BR}/lib/memory-embed.mjs`)
const { ensureUserMemory } = await import(`${BR}/lib/memory-provision.mjs`)

const argv = process.argv.slice(2)
const uid = argv.includes('--uid') ? argv[argv.indexOf('--uid') + 1] : 'rayman.chen'
const ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
const PROBE_PATH = `probe/e2e-embed-${process.pid}.md`
const BODY = '# 探针页（验证后自动删除）\n\n紫罗兰色的长颈鹿每逢星期三在天台弹奏三角钢琴，节目单编号 QX-77。\n'
const QUERY = '什么动物会在周三演奏乐器'
const unwrap = (r) => JSON.parse(r?.content?.[0]?.text || 'null')
const mem = await ensureUserMemory(uid, { root: BR, log: () => {} })
if (!mem?.port) throw new Error('no instance')

let failed = false
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '✅' : '❌'} ${label}${detail ? '  ' + detail : ''}`)
  if (!ok) failed = true
}

// 0) 前置：探针信息在库里不存在（任意性锚）
const pre = unwrap(await mcpCall(mem, 'memory_query', { query: QUERY, workspace: 'default', project: 'main', limit: 3 }))
const preHit = (pre?.hits || []).some((h) => h.path === PROBE_PATH)
check(!preHit, '前置：探针页不存在（任意性成立）')

// 1) 写入（生产同款 MCP 写路径）
await mcpCall(mem, 'memory_write_page', { path: PROBE_PATH, body: BODY, workspace: 'default', project: 'main', tier: 'semantic' })
console.log('   已写入', PROBE_PATH)

// 2) 补向量命令跑通（bridge 任务收尾的同一函数）。
// embedded=0 是合法结果：ai-memory 对**新建页**写入时就实时算向量（首跑实证），
// backfill 只兜「重写丢向量」的底、幂等跳过。「向量确实存在」由第 3 步独立证明。
const emb = await backfillEmbeddings(uid, mem, { workspace: 'default', project: 'main', log: () => {} })
check(emb.ok, '向量回填命令跑通（ai-memory embed → 本机 11434）', `embedded=${emb.embedded}（0=新页写入时已实时算好）`)

// 3) 数据面对撞：sqlite 里该页 latest 行有向量
const { DatabaseSync } = await import('node:sqlite')
const db = new DatabaseSync(path.join(ROOT, uid, 'db', 'memory.sqlite'), { readOnly: true })
const row = db
  .prepare(
    `select p.id, exists(select 1 from page_embeddings e where e.page_id=p.id) as hasVec,
            (select dim from page_embeddings e where e.page_id=p.id) as dim,
            (select model from page_embeddings e where e.page_id=p.id) as model
       from pages p where p.path=? and p.is_latest=1`,
  )
  .get(PROBE_PATH)
db.close()
check(Boolean(row?.hasVec), '数据面对撞：page_embeddings 有该页向量行', row ? `model=${row.model} dim=${row.dim}` : '页不存在')

// 4) 语义检索：查询与正文零词面重叠，命中只能靠向量
const q = unwrap(await mcpCall(mem, 'memory_query', { query: QUERY, workspace: 'default', project: 'main', limit: 5 }))
const hit = (q?.hits || []).find((h) => h.path === PROBE_PATH)
check(Boolean(hit), '语义检索命中（无词面重叠 → 向量腿在工作）', hit ? `rank=${(q.hits || []).indexOf(hit) + 1} score=${hit.score ?? '-'}` : `hits=${(q?.hits || []).map((h) => h.path).join(',')}`)

// 5) 阅后即焚 + 删净复查
await mcpCall(mem, 'memory_delete_page', { path: PROBE_PATH, workspace: 'default', project: 'main' })
const db2 = new DatabaseSync(path.join(ROOT, uid, 'db', 'memory.sqlite'), { readOnly: true })
const left = db2.prepare('select count(*) as n from pages where path=? and is_latest=1').get(PROBE_PATH)
db2.close()
check(Number(left?.n) === 0, '探针页已删净（零残留）')

console.log(failed ? '—— 结论：存在失败项' : '—— 结论：embedding × ai-memory 端到端全部通过')
process.exit(failed ? 1 : 0)
