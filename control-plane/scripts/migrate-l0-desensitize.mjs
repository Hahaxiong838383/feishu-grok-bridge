/**
 * v1.13.0 · L0 平台层 skill 脱敏迁移（一次性，幂等）。
 *
 * 背景：owner bot 的方法论 skill 早就同步到了 L0 共享层，每个租户沙箱都挂得到，
 * 但正文是 owner 原件——含企业 wiki 链接、他人 open_id、真实姓名、内部表 id。
 * 当前唯一租户是 owner 自己的测试号，所以尚无真实外泄；下一个真实用户开通即泄。
 *
 * 三类处理：
 *   下架 —— 纯内部 SOP 或已被 agent-method 取代，泛化后对租户没有价值
 *   脱敏 —— 能力通用，只是样例带了内部信息（remove + addContent，走同一套安全门）
 *   新增 —— agent-method：脱敏后的平台默认工作方法
 *
 * 用 store 自己的 remove/addContent，不裸改 JSON：安全扫描、sha256、frontmatter
 * name 对齐这些门都在 addContent 里，绕过去等于自己开后门。
 *
 * ⚠️ **词表是外置的**：`scrub-terms.local.json`（gitignore）。原因是词表本身就是
 * 敏感数据——「要把哪些真名和内部域名替换掉」这份清单，写进仓库等于把它们发布
 * 出去。本仓是公开的，尤其不能。抄 `scrub-terms.example.json` 填自己的。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createSkillsStore } from '/srv/h-control/app/lib/skills-store.mjs'

const STORE = '/srv/h-control/data/skills.json'
const NEW_SKILL = process.argv[2]
if (!NEW_SKILL) {
  console.error('用法: node migrate-l0.mjs <agent-method/SKILL.md 路径>')
  process.exit(1)
}

const TERMS_FILE = new URL('./scrub-terms.local.json', import.meta.url)
let TERMS
try {
  TERMS = JSON.parse(await fs.readFile(TERMS_FILE, 'utf8'))
} catch {
  console.error('缺 scrub-terms.local.json —— 抄 scrub-terms.example.json 填好再跑')
  process.exit(1)
}
/** key → 从平台层下架的原因（写进日志，方便事后回溯为什么没了）。 */
const DROP = TERMS.drop || {}
/** key → [[查找, 替换], …]。命中数会被校验，一处都改不动就当没这条规则。 */
const SCRUB = Object.fromEntries(
  Object.entries(TERMS.scrub || {}).map(([k, rules]) => [
    k,
    rules.map(([re, to]) => [new RegExp(re, 'g'), to]),
  ]),
)

const log = (...a) => console.log('   ', ...a)
const store = createSkillsStore(STORE, { log: () => {} })
await store.load()

// 备份：store.save() 会整文件重写，出错时要能原样回滚
const stamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)
await fs.copyFile(STORE, `${STORE}.bak-${stamp}`)
console.log(`备份 → ${path.basename(STORE)}.bak-${stamp}\n`)

const before = store.list().filter((s) => s.layer === 'platform').length
let dropped = 0
let scrubbed = 0

console.log('── 下架 ──')
for (const [key, why] of Object.entries(DROP)) {
  const r = await store.remove(key)
  if (r.ok) {
    dropped++
    console.log(`  ✓ ${key.padEnd(32)} ${why}`)
  } else {
    console.log(`  · ${key.padEnd(32)} 已不存在，跳过`)
  }
}

console.log('\n── 脱敏 ──')
for (const [key, rules] of Object.entries(SCRUB)) {
  const cur = store.get(key) // platform 层 storeKey 就是 name
  if (!cur) {
    console.log(`  · ${key} 不存在，跳过`)
    continue
  }
  const old = cur.content
  let next = old
  let hits = 0
  for (const [re, to] of rules) {
    const n = (next.match(re) || []).length
    hits += n
    next = next.replace(re, to)
  }
  if (!hits) {
    console.log(`  · ${key} 无命中（可能已脱敏过），跳过`)
    continue
  }
  // store 没有 update，只能 remove + addContent；元数据从旧记录抄回来
  await store.remove(`${key}`)
  const r = await store.addContent({
    name: key,
    content: next,
    layer: 'platform',
    origin: cur.origin || { type: 'manual', sourceUrl: '' },
    summaryZh: cur.summaryZh || '',
    createdBy: cur.createdBy || 'admin',
  })
  if (!r.ok) throw new Error(`${key} 重装失败：${r.error}`)
  scrubbed++
  console.log(`  ✓ ${key.padEnd(32)} ${hits} 处已替换  ${old.length}B → ${next.length}B`)
}

console.log('\n── 新增 ──')
const body = await fs.readFile(NEW_SKILL, 'utf8')
await store.remove('agent-method') // 重跑时先清旧的
const add = await store.addContent({
  name: 'agent-method',
  content: body,
  layer: 'platform',
  origin: { type: 'manual', sourceUrl: 'h-platform builtin' },
  summaryZh: '平台默认工作方法：目标先行 → 定模式 → 成计划 → 切片执行 → 写后回读 → 自检才算完成',
  createdBy: 'admin',
})
if (!add.ok) throw new Error(`agent-method 安装失败：${add.error}`)
console.log(`  ✓ agent-method                     ${body.length}B  status=${add.skill?.status || add.status}`)

// ── 验收：全平台层再扫一遍，任何残留都当失败 ──
// 扫描面比"改了哪几处"宽一圈：只盯着已知命中会变成打地鼠，真正要防的是**整类**
// 内部标识（域名 / 人 / 部门 / 可写资源 id）。宽扫描误报了顶多多看一眼，漏了就上线。
const LEAK_PATTERNS = (TERMS.leakPatterns || []).map(([re, flags, label]) => [
  new RegExp(re, flags),
  label,
])
const after = store.list().filter((s) => s.layer === 'platform')
const residue = []
for (const s of after) {
  const c = store.get(s.key)?.content || ''
  const kinds = LEAK_PATTERNS.map(([re, lab]) => [lab, (c.match(re) || []).length]).filter(
    ([, n]) => n > 0,
  )
  if (kinds.length) residue.push([s.name, kinds.map(([l, n]) => `${l}×${n}`).join(' · ')])
}

console.log(`\n── 结果 ──`)
console.log(`  platform 层：${before} → ${after.length}（下架 ${dropped} · 脱敏 ${scrubbed} · 新增 1）`)
if (residue.length) {
  console.log(`  ✗ 仍有残留（未落盘的改动已写入，请按备份回滚或补规则重跑）：`)
  for (const [n, c] of residue) console.log(`      ${n.padEnd(30)} ${c}`)
  process.exit(1)
}
console.log(`  ✓ 泄露扫描零命中（7 类模式 × ${after.length} 个 skill）`)
