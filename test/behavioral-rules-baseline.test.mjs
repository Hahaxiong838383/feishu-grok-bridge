// 租户行为规则基线（2026-08-01）。
//
// 背景：一次 owner vs 租户的能力对等盘点发现，权限 / skill / references 三层都已拉齐，
// 唯独行为规则是 28 : 0——owner 积累了 28 条实战规则，每个新租户拿到的是空模板。
// 而这一层决定「做得对不对」：给了会议室查询权限，助手也不会主动订会议室，
// 因为没有哪条规则告诉它线下会要订。
//
// 这份测试钉住三件事：预置基线的完整性、编号分段（平台不得侵占用户命名空间）、
// 以及下放内容的脱敏。

import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_BEHAVIORAL_RULES, PROFILE_FILES, defaultContentFor } from '../lib/profile-files.mjs'

const RULES = DEFAULT_BEHAVIORAL_RULES

test('预置基线非空且规模合理（锚：模板真的被读进来了）', () => {
  assert.ok(RULES.length > 3000, `模板过短，可能没读到数据文件：${RULES.length} 字符`)
  assert.ok(RULES.length < 20000, `模板过长会挤占每轮对话的上下文：${RULES.length} 字符`)
})

test('预置 27 条 P 规则', () => {
  const ps = RULES.match(/^### P\d\d /gm) || []
  assert.equal(ps.length, 27, `预置规则条数不对：${ps.length}`)
  // 编号必须连续，缺号说明下放时漏了或改错了
  const nums = ps.map((s) => Number(s.match(/P(\d\d)/)[1]))
  assert.deepEqual(nums, Array.from({ length: 27 }, (_, i) => i + 1))
})

test('P07 规则晋升循环必须在——它是整份文件的发动机', () => {
  // 没有这条，规则库永远停在平台给的 24 条，不会随用户纠正而生长。
  assert.match(RULES, /### P07 — 纠正必须晋升为规则/)
  assert.match(RULES, /当次任务内/, 'P07 必须要求当次写入，否则拖到最后就忘了')
})

test('P18 订会议室必须在——它是权限层 room scope 的行为对应物', () => {
  // 光有 calendar:room:readonly / vc:room:readonly 权限不够，
  // 还得有规则告诉助手「线下会要订会议室」，否则权限白给。
  assert.match(RULES, /### P18 — 线下会议必须约会议室/)
})

test('编号分段：P 段是平台的，R 段留给用户', () => {
  // 合用一套编号的话，平台升级预置规则迟早覆盖用户自己攒的规则。
  assert.match(RULES, /自己新增的规则从 \*\*R01\*\* 开始编号，不要占用 P 段/)
  assert.match(RULES, /## 我自己积累的规则/, '必须给用户留出独立小节')
  // 规则库正文里不得出现 ### R 开头的真规则（示例块里的 R01 不算，它在代码围栏内）
  const body = RULES.split('## 平台预置规则')[1] || ''
  assert.equal((body.match(/^### R\d\d /gm) || []).length, 0, '平台不得预置 R 段规则')
})

test('脱敏：不得带出 owner 的人员 ID / 会议室 ID / 业务表 ID / 私有路径', () => {
  assert.equal((RULES.match(/ou_[a-z0-9]{16,}/g) || []).length, 0, '人员 open_id 不得下放')
  assert.equal((RULES.match(/omm_[a-z0-9]{10,}/g) || []).length, 0, '会议室 ID 不得下放')
  assert.equal((RULES.match(/tbl[A-Za-z0-9]{10,}/g) || []).length, 0, '业务表 ID 不得下放')
  assert.equal((RULES.match(/leader\//g) || []).length, 0, 'owner 私有目录不得引用')
  // 锚：确认上面四条不是在空字符串上跑的
  assert.ok(RULES.length > 3000)
})

test('剔除了绑死在具体业务上的规则（对别的租户没有意义）', () => {
  // owner 那 4 条绑定特定多维表的层级字段名、标题前缀、某项目的月份口径。
  assert.doesNotMatch(RULES, /承接4\.x|父记录视图/, '业务表字段名不该出现在通用基线里')
  assert.doesNotMatch(RULES, /子目标 N：|里程碑：|任务 N：/, '特定表的标题前缀约定不该下放')
})

test('仍然保留「规则怎么写」的格式说明（助手第一次追加时有格式可抄）', () => {
  assert.match(RULES, /## 规则怎么写/)
  assert.ok(RULES.includes('R01'), '格式示例仍用 R01，与用户命名空间一致')
})

test('注册表仍指向同一份内容（后台可读可改可重置）', async () => {
  const rules = PROFILE_FILES.find((f) => f.key === 'rules')
  assert.equal(rules.rel, 'workspace/BEHAVIORAL_RULES.md')
  assert.equal(await defaultContentFor('u-test', 'rules'), RULES)
})

test('P25：偏好写记忆 + 不一致请用户定（D4，2026-08-02）', async () => {
  const fs = await import('node:fs/promises')
  const text = await fs.readFile(new URL('../lib/data/default-behavioral-rules.md', import.meta.url), 'utf8')
  const p25 = text.split('### P25')[1]?.split('### ')[0] || ''
  assert.ok(p25.includes('scope: "global"') || p25.includes('scope:"global"'), 'P25 缺常驻偏好写入姿势')
  assert.ok(p25.includes('SOUL.md'), 'P25 缺 SOUL.md 分工')
  assert.ok(p25.includes('摆给用户确认') || p25.includes('请用户'), 'P25 缺人工仲裁指引')
  assert.ok(!p25.includes('代改') || p25.includes('不要代改'), 'P25 不得允许代改 SOUL')
})

test('P26：先做后说——完成时态必须对应真实调用，不许用将来时收尾（2026-09-06）', () => {
  const p26 = RULES.split('### P26')[1]?.split('### ')[0] || ''
  assert.ok(p26.length > 100, 'P26 缺失或过短')
  assert.match(p26, /将来时|接下来我会|稍后发你/, 'P26 必须点名「将来时收尾」这个失败形态')
  assert.match(p26, /过去时|做完再叙述|先做/, 'P26 必须要求先做后说')
  assert.match(p26, /P13/, 'P26 必须写明与 P13（写完回读）的分工')
})

test('P27：只有四种情况停下问人，其余自己定并列假设（2026-09-06）', () => {
  const p27 = RULES.split('### P27')[1]?.split('### ')[0] || ''
  assert.ok(p27.length > 100, 'P27 缺失或过短')
  for (const kw of ['不可逆', '敏感', '权限', '前提']) {
    assert.ok(p27.includes(kw), `P27 四类停机条件缺「${kw}」`)
  }
  assert.match(p27, /我假设了/, 'P27 必须要求把自行决定的事列成假设')
  assert.doesNotMatch(p27, /ou_[a-z0-9]{16,}/, '不得带人员 ID')
})

test('存量升级：25 条版已登记为 legacy（一字未改的租户能升到 27 条）', async () => {
  const fs = await import('node:fs/promises')
  const src = await fs.readFile(new URL('../lib/profile-files.mjs', import.meta.url), 'utf8')
  assert.ok(src.includes('legacy-behavioral-rules-2026-08-02.md'), '25 条版快照未登记')
  assert.ok(src.includes('LEGACY_BEHAVIORAL_RULES_V2502]'), 'legacyValues 未包含 25 条版')
  const legacy = await fs.readFile(new URL('../lib/data/legacy-behavioral-rules-2026-08-02.md', import.meta.url), 'utf8')
  assert.ok(legacy.includes('### P25') && !legacy.includes('### P26'), 'legacy 25 版快照内容不对')
})

// ── P 段只增不改的增量迁移（2026-09-06）──────────────────────────────────
// 真机盘点：18/18 租户的规则文件都已被改过（每人至少 1 条 R 规则，P07 发动机在转），
// 整文件迁移「只认一字未改」对存量租户一个都够不着——P 段升级实际上从没到过任何人手里。
// 节级增量：只把「用户文件最大 P 编号之后」的新 P 条追加到 P 段末尾；R 段一字不碰；
// 用户删过的 P 不补回（删了 P26 留 P27 → 最大编号 27，什么都不加）。

const R_SECTION = `## 我自己积累的规则

### R01 — 周报只发给直属上级
- 适用范围：周报
- 约束：只发一个人

### R02 — 会议纪要先给我看再发群
- 适用范围：纪要
- 约束：先私发
`

async function legacyText(name) {
  const fs = await import('node:fs/promises')
  return fs.readFile(new URL(`../lib/data/${name}`, import.meta.url), 'utf8')
}

test('P 段增量：25 版 + 用户 R 规则 → 追加 P26/P27，R 段一字不变', async () => {
  const { appendMissingPlatformRules } = await import('../lib/profile-files.mjs')
  const legacy25 = await legacyText('legacy-behavioral-rules-2026-08-02.md')
  // 用户改过：把默认的空 R 段换成自己的两条规则
  const userText = legacy25.replace(/## 我自己积累的规则[\s\S]*$/, R_SECTION)
  assert.ok(userText.includes('### R02'), '夹具没装上 R 段')
  const { text, added } = appendMissingPlatformRules(userText, RULES)
  assert.deepEqual(added, [26, 27])
  const i25 = text.indexOf('### P25 —')
  const i26 = text.indexOf('### P26 —')
  const i27 = text.indexOf('### P27 —')
  const iR = text.indexOf('## 我自己积累的规则')
  assert.ok(i25 > 0 && i25 < i26 && i26 < i27 && i27 < iR, '新条目必须落在 P 段末尾、R 段之前')
  // R 段逐字节不变
  assert.equal(text.slice(text.indexOf('## 我自己积累的规则')), userText.slice(userText.indexOf('## 我自己积累的规则')))
  // 不动用户已有的 P 条（P01 原文仍在，且只出现一次）
  assert.equal((text.match(/^### P01 /gm) || []).length, 1)
  // 幂等：再跑一次是 no-op
  const again = appendMissingPlatformRules(text, RULES)
  assert.deepEqual(again.added, [])
  assert.equal(again.text, text)
})

test('P 段增量：24 版租户一次补齐 P25–P27（从没发到过的都补）', async () => {
  const { appendMissingPlatformRules } = await import('../lib/profile-files.mjs')
  const legacy24 = await legacyText('legacy-behavioral-rules-2026-08-01.md')
  const userText = legacy24.replace(/## 我自己积累的规则[\s\S]*$/, R_SECTION)
  const { added, text } = appendMissingPlatformRules(userText, RULES)
  assert.deepEqual(added, [25, 26, 27])
  assert.ok(text.indexOf('### P25 —') < text.indexOf('### P26 —'))
})

test('P 段增量：用户删过的 P 不补回；没有平台预置节的文件一字不碰', async () => {
  const { appendMissingPlatformRules } = await import('../lib/profile-files.mjs')
  // 用户手里已有 P27 但删了 P26 → 最大编号 27，尊重删除
  const withP27 = (await legacyText('legacy-behavioral-rules-2026-08-02.md')).replace(
    '## 我自己积累的规则',
    '### P27 — 用户自己留的\n- 约束：随便\n\n---\n\n## 我自己积累的规则',
  )
  const r1 = appendMissingPlatformRules(withP27, RULES)
  assert.deepEqual(r1.added, [])
  assert.equal(r1.text, withP27)
  // 精简到只剩几行、没有「## 平台预置规则」标题的文件（真机有两份 35/46 行的）
  const trimmed = '# 行为规则\n\n## 我自己积累的规则\n\n### R01 — 只发我\n- 约束：x\n'
  const r2 = appendMissingPlatformRules(trimmed, RULES)
  assert.deepEqual(r2.added, [])
  assert.equal(r2.text, trimmed)
  // 平台预置节还在但用户把 P 条全删了 → 也尊重，不补
  const emptied = '# 行为规则\n\n## 平台预置规则（P01–P25）\n\n（我删光了）\n\n---\n\n## 我自己积累的规则\n'
  const r3 = appendMissingPlatformRules(emptied, RULES)
  assert.deepEqual(r3.added, [])
})

test('存量升级：24 条版已登记为 legacy（一字未改的租户能升到 25 条）', async () => {
  const fs = await import('node:fs/promises')
  const src = await fs.readFile(new URL('../lib/profile-files.mjs', import.meta.url), 'utf8')
  assert.ok(src.includes('legacy-behavioral-rules-2026-08-01.md'), '24 条版快照未登记')
  // 数组后来又追加了 25 条版，锚不能钉在「V2401 是末项」上，只要求它仍在 legacyValues 里
  assert.match(src, /LEGACY_BEHAVIORAL_RULES_V2401[,\]]/, 'legacyValues 未包含 24 条版')
  const legacy = await fs.readFile(new URL('../lib/data/legacy-behavioral-rules-2026-08-01.md', import.meta.url), 'utf8')
  assert.ok(legacy.includes('### P24') && !legacy.includes('### P25'), 'legacy 快照内容不对')
})
