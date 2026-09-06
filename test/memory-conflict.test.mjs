/**
 * H-D3 双真源冲突检测 + 仲裁的行为契约。
 *
 * 锁住的红线：
 * - 未改模板租户零 LLM 调用（样板剥离短路）——检测挂在 pushMirror 高频点，
 *   这条短路是敢挂上去的前提。
 * - LLM 输出是边界输入：编造/不唯一的 excerpt 必须整条丢弃。
 * - LLM 故障 ≠ 无冲突：既有结论保留 + lastError 暴露 + 退避。
 * - 判决乐观锁：源文本被手改后拒绝盲替换。
 * - dismissed 不复活。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'h-conflict-'))
process.env.H_MEMORY_ROOT = path.join(TMP, 'memory')
process.env.H_USERS_ROOT = path.join(TMP, 'users')
process.env.H_CONFLICT_RETRY_MS = String(10 * 60 * 1000)

const {
  detectMemoryConflicts,
  conflictsForMirror,
  loadConflictState,
  resolveConflict,
  readSoulForConflict,
  pickConflictCandidates,
  ExcerptGoneError,
  extractJsonArray,
  conflictStats,
} = await import('../lib/memory-conflict.mjs')
const { DEFAULT_SOUL } = await import('../lib/profile-files.mjs')

let SEQ = 0
async function newUid() {
  const uid = `u-test-${++SEQ}`
  await fs.mkdir(path.join(process.env.H_MEMORY_ROOT, uid), { recursive: true })
  await fs.mkdir(path.join(process.env.H_USERS_ROOT, uid), { recursive: true })
  return uid
}

async function writeSoul(uid, text) {
  await fs.writeFile(path.join(process.env.H_USERS_ROOT, uid, 'SOUL.md'), text)
}

/** fake LLM：按脚本应答并计数（response=null 模拟 502）。 */
function fakeLlm(responses) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push(JSON.parse(init.body))
    const next = responses.shift()
    if (next === null) return { ok: false, status: 502, json: async () => ({}) }
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: next } }] }),
    }
  }
  return { fetchImpl, calls }
}

const SOUL_WITH_PREF = DEFAULT_SOUL.replace(
  '- 工作时间：（未填写）',
  '- 工作时间：晚上 9 点后不接会议',
)
const GLOBAL_PAGE = {
  workspace: 'default',
  project: '_global',
  path: 'preferences/availability.md',
  content: '# 可用时间\n- 晚上 10 点后不接会议，也不写代码\n- 周末不排公司工作日程\n',
  updatedAt: '2026-08-02T01:00:00.000Z',
}
const CONFLICT_JSON = JSON.stringify([
  {
    topic: '晚间会议截止时间',
    soul: '- 工作时间：晚上 9 点后不接会议',
    memory: '- 晚上 10 点后不接会议，也不写代码',
    page: 'default/_global/preferences/availability.md',
  },
])

test('未改模板的 SOUL：样板全剥 → effective 空', async () => {
  const uid = await newUid()
  await writeSoul(uid, DEFAULT_SOUL)
  const { effective } = await readSoulForConflict(uid)
  assert.equal(effective.trim(), '')
})

test('样板短路：零 LLM 调用，conflicts 为空', async () => {
  const uid = await newUid()
  await writeSoul(uid, DEFAULT_SOUL)
  const { fetchImpl, calls } = fakeLlm([])
  const st = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  assert.equal(calls.length, 0)
  assert.deepEqual(st.conflicts, {})
  assert.equal(conflictsForMirror(st).scanOk, true)
})

test('候选页过滤：只认 _global 与 preferences/ 路径', () => {
  const picked = pickConflictCandidates([
    GLOBAL_PAGE,
    { project: 'main', path: 'preferences/tools.md', content: 'x' },
    { project: 'main', path: 'notes/foo.md', content: 'x' },
    { project: 'main', path: 'grok/sessions/a.md', content: 'x' },
  ])
  assert.deepEqual(
    picked.map((p) => p.path),
    ['preferences/availability.md', 'preferences/tools.md'],
  )
})

test('真冲突检出 + hash 门控（第二次不打 LLM）', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  const { fetchImpl, calls } = fakeLlm([CONFLICT_JSON, CONFLICT_JSON])
  const st1 = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  assert.equal(calls.length, 1)
  const open = Object.values(st1.conflicts).filter((c) => c.status === 'open')
  assert.equal(open.length, 1)
  assert.equal(open[0].topic, '晚间会议截止时间')
  assert.equal(open[0].memory.path, 'preferences/availability.md')
  assert.equal(open[0].memory.project, '_global')

  const st2 = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  assert.equal(calls.length, 1, '内容没变必须走缓存')
  assert.deepEqual(Object.keys(st2.conflicts), Object.keys(st1.conflicts))
})

test('LLM 编造 excerpt（不在源文本）→ 整条丢弃', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  const fabricated = JSON.stringify([
    {
      topic: '编造',
      soul: '- 工作时间：早上 6 点起床跑步',
      memory: '- 晚上 10 点后不接会议，也不写代码',
      page: 'default/_global/preferences/availability.md',
    },
  ])
  const { fetchImpl } = fakeLlm([fabricated])
  const st = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  assert.deepEqual(st.conflicts, {})
  assert.equal(st.lastError, null, '这是 LLM 应答正常但内容不合格，不算调用失败')
})

test('excerpt 在源文本出现两次 → 不唯一，丢弃', async () => {
  const uid = await newUid()
  const dup = SOUL_WITH_PREF + '\n## 备注\n- 工作时间：晚上 9 点后不接会议\n'
  await writeSoul(uid, dup)
  const { fetchImpl } = fakeLlm([CONFLICT_JSON])
  const st = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  assert.deepEqual(st.conflicts, {})
})

test('LLM 故障 ≠ 无冲突：结论保留 + lastError + 退避不重试', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  const { fetchImpl, calls } = fakeLlm([CONFLICT_JSON, null, null])
  await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  assert.equal(calls.length, 1)

  // 内容变化触发重扫，但 LLM 502
  const changed = { ...GLOBAL_PAGE, content: GLOBAL_PAGE.content + '- 新增一行\n' }
  const st2 = await detectMemoryConflicts(uid, { pages: [changed], fetchImpl })
  assert.equal(calls.length, 2)
  assert.ok(st2.lastError, '失败必须可见')
  assert.equal(Object.keys(st2.conflicts).length, 1, '既有结论必须保留')
  const fm = conflictsForMirror(st2)
  assert.equal(fm.scanOk, false)
  assert.equal(fm.open.length, 1)

  // 退避窗口内不再打
  const st3 = await detectMemoryConflicts(uid, { pages: [changed], fetchImpl })
  assert.equal(calls.length, 2, '退避窗口内禁止重试')
  assert.ok(st3.lastError)
})

test('dismissed 不复活：同内容重扫仍是 dismissed', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  const { fetchImpl } = fakeLlm([CONFLICT_JSON, CONFLICT_JSON])
  const st1 = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  const id = Object.keys(st1.conflicts)[0]

  await resolveConflict(uid, { conflictId: id, choice: 'dismiss' }, { patchPage: async () => {} })
  // 强制重扫（判决不清 hash？dismiss 不动内容——手动清掉模拟后续任一内容变化）
  const st = await loadConflictState(uid)
  st.lastScanHash = ''
  await fs.writeFile(
    path.join(process.env.H_MEMORY_ROOT, uid, 'conflict-state.json'),
    JSON.stringify(st),
  )
  const st2 = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  assert.equal(st2.conflicts[id]?.status, 'dismissed')
  const fm = conflictsForMirror(st2)
  assert.equal(fm.open.length, 0)
  assert.equal(fm.dismissed, 1)
})

test('判决=以记忆为准：SOUL 被改成记忆版本，输家原文进 superseded', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  const { fetchImpl } = fakeLlm([CONFLICT_JSON])
  const st1 = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  const id = Object.keys(st1.conflicts)[0]

  let pagePatched = false
  const r = await resolveConflict(
    uid,
    { conflictId: id, choice: 'memory' },
    { patchPage: async () => { pagePatched = true } },
  )
  assert.equal(r.ok, true)
  assert.equal(pagePatched, false, '记忆是赢家，记忆页不该被动')
  const soul = await fs.readFile(path.join(process.env.H_USERS_ROOT, uid, 'SOUL.md'), 'utf8')
  assert.ok(soul.includes('- 晚上 10 点后不接会议，也不写代码'), 'SOUL 里应换成记忆版本')
  assert.ok(!soul.includes('晚上 9 点后不接会议'), '旧说法应从 SOUL 移除')
  const st2 = await loadConflictState(uid)
  assert.equal(st2.conflicts[id], undefined)
  assert.equal(st2.resolved[0]?.id, id)
  assert.equal(st2.resolved[0]?.resolution?.superseded?.soul, '- 工作时间：晚上 9 点后不接会议')
  assert.equal(st2.lastScanHash, '', '判决后必须强制下轮重扫')
})

test('判决=以 SOUL 为准：patchPage 收到正确参数', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  const { fetchImpl } = fakeLlm([CONFLICT_JSON])
  const st1 = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  const id = Object.keys(st1.conflicts)[0]

  let got = null
  await resolveConflict(uid, { conflictId: id, choice: 'soul' }, { patchPage: async (a) => { got = a } })
  assert.deepEqual(got, {
    path: 'preferences/availability.md',
    workspace: 'default',
    project: '_global',
    oldExcerpt: '- 晚上 10 点后不接会议，也不写代码',
    newText: '- 工作时间：晚上 9 点后不接会议',
  })
  const soul = await fs.readFile(path.join(process.env.H_USERS_ROOT, uid, 'SOUL.md'), 'utf8')
  assert.ok(soul.includes('晚上 9 点后不接会议'), 'SOUL 是赢家，不该被动')
  const st2 = await loadConflictState(uid)
  assert.equal(st2.resolved[0]?.resolution?.superseded?.memory, '- 晚上 10 点后不接会议，也不写代码')
})

test('乐观锁：判决前 SOUL 被手改 → ExcerptGoneError，冲突删除待重扫', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  const { fetchImpl } = fakeLlm([CONFLICT_JSON])
  const st1 = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  const id = Object.keys(st1.conflicts)[0]

  await writeSoul(uid, SOUL_WITH_PREF.replace('晚上 9 点', '晚上 8 点半'))
  await assert.rejects(
    resolveConflict(uid, { conflictId: id, choice: 'memory' }, { patchPage: async () => {} }),
    (err) => err instanceof ExcerptGoneError,
  )
  const st2 = await loadConflictState(uid)
  assert.equal(st2.conflicts[id], undefined, '快照已作废必须删除')
  assert.equal(st2.lastScanHash, '', '必须强制下轮重扫')
})

test('patchPage 失败（非乐观锁）→ 冲突保留可重试', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  const { fetchImpl } = fakeLlm([CONFLICT_JSON])
  const st1 = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  const id = Object.keys(st1.conflicts)[0]

  await assert.rejects(
    resolveConflict(
      uid,
      { conflictId: id, choice: 'soul' },
      { patchPage: async () => { throw new Error('mcp down') } },
    ),
    /mcp down/,
  )
  const st2 = await loadConflictState(uid)
  assert.equal(st2.conflicts[id]?.status, 'open', '网络类失败不该吞掉冲突')
})

test('已处理/不存在的冲突拒绝重复判决', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  await assert.rejects(
    resolveConflict(uid, { conflictId: 'deadbeef1234', choice: 'memory' }, { patchPage: async () => {} }),
    /已不存在或已处理/,
  )
})

test('conflictsForMirror：形状与 scrub 展示', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  const { fetchImpl } = fakeLlm([CONFLICT_JSON])
  const st = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  const fm = conflictsForMirror(st)
  assert.equal(fm.scanOk, true)
  assert.ok(fm.lastScanAt)
  assert.equal(fm.open.length, 1)
  const c = fm.open[0]
  assert.match(c.id, /^[0-9a-f]{12}$/)
  assert.equal(c.topic, '晚间会议截止时间')
  assert.equal(c.soul.excerpt, '- 工作时间：晚上 9 点后不接会议')
  assert.equal(c.memory.excerpt, '- 晚上 10 点后不接会议，也不写代码')
  assert.equal(c.memory.path, 'preferences/availability.md')
})

test('无 SOUL 文件的用户（Mini 灰度等）：空短路且幂等不写盘', async () => {
  const uid = await newUid()
  const { fetchImpl, calls } = fakeLlm([])
  const st1 = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  assert.equal(calls.length, 0)
  assert.deepEqual(st1.conflicts, {})
  const sp = path.join(process.env.H_MEMORY_ROOT, uid, 'conflict-state.json')
  const mtime1 = (await fs.stat(sp)).mtimeMs
  await new Promise((r) => setTimeout(r, 20))
  await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  const mtime2 = (await fs.stat(sp)).mtimeMs
  assert.equal(mtime1, mtime2, '幂等路径不许反复写盘（会抖动 mirror 去重）')
})

test('applyMemoryOps 接线：resolve-conflict op 走到判决执行（源码断言）', async () => {
  const src = await fs.readFile(new URL('../lib/memory-mirror.mjs', import.meta.url), 'utf8')
  assert.ok(src.includes("op.kind === 'resolve-conflict'"), 'applyMemoryOps 必须有 resolve-conflict 分支')
  assert.ok(src.includes('resolveConflict('), '分支必须调用 memory-conflict 的判决执行')
  assert.ok(src.includes('memory_read_page'), 'patchPage 必须读回真源做乐观锁')
  const bridge = await fs.readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
  assert.ok(bridge.includes('detectMemoryConflicts'), 'pushMirror 必须挂检测')
  assert.ok(bridge.includes('m.conflicts = conflictsForMirror'), '检测结论必须进 mirror')
  const server = await fs.readFile(new URL('../control-plane/server.mjs', import.meta.url), 'utf8')
  assert.ok(server.includes("'resolve-conflict'"), '控制面 action 白名单必须放行判决')
  assert.ok(server.includes('conflicts:'), '控制面 mirror 白名单必须收 conflicts 字段（否则静默丢弃）')
})

// ---------- 2026-09-06：LLM 输出稳健抠数组（7 天 156 次 JSON.parse 直接炸的修法） ----------

const ITEM = {
  topic: '晚间会议截止时间',
  soul: '- 工作时间：晚上 9 点后不接会议',
  memory: '- 晚上 10 点后不接会议，也不写代码',
  page: 'default/_global/preferences/availability.md',
}
const ITEM2 = { ...ITEM, topic: '第二项', soul: '- 语言：中文', memory: '- 语言：英文' }

test('extractJsonArray：干净数组 salvaged=false；空数组也正常', () => {
  assert.deepEqual(extractJsonArray(JSON.stringify([ITEM])), { items: [ITEM], salvaged: false })
  assert.deepEqual(extractJsonArray('[]'), { items: [], salvaged: false })
})

test('extractJsonArray：代码围栏 / 前后散文 / 「结果：[]」都能抠出来且标 salvaged', () => {
  const fenced = '```json\n' + JSON.stringify([ITEM], null, 2) + '\n```'
  assert.deepEqual(extractJsonArray(fenced), { items: [ITEM], salvaged: true })
  const prose = '好的，对比后发现如下冲突：\n' + JSON.stringify([ITEM]) + '\n以上就是全部冲突。'
  assert.deepEqual(extractJsonArray(prose), { items: [ITEM], salvaged: true })
  assert.deepEqual(extractJsonArray('对比结果：[]（没有冲突）'), { items: [], salvaged: true })
})

test('extractJsonArray：项之间漏逗号 / 尾逗号 / 个别坏项 → 逐项抢救，坏项丢掉好项保留', () => {
  const noComma = '[\n' + JSON.stringify(ITEM) + '\n' + JSON.stringify(ITEM2) + '\n]'
  assert.deepEqual(extractJsonArray(noComma), { items: [ITEM, ITEM2], salvaged: true })
  const trailing = '[' + JSON.stringify(ITEM) + ',]'
  assert.deepEqual(extractJsonArray(trailing), { items: [ITEM], salvaged: true })
  const broken = '[' + JSON.stringify(ITEM) + ',{"topic": 没有引号的坏项},' + JSON.stringify(ITEM2) + ']'
  assert.deepEqual(extractJsonArray(broken), { items: [ITEM, ITEM2], salvaged: true })
})

test('extractJsonArray：字符串里的方括号不干扰配平', () => {
  const tricky = '说明：[见下]\n' + JSON.stringify([{ ...ITEM, topic: '含 [方括号] 与 {花括号} 的主题' }]) + '\n完'
  const { items } = extractJsonArray(tricky)
  assert.equal(items.length, 1)
  assert.equal(items[0].topic, '含 [方括号] 与 {花括号} 的主题')
})

test('extractJsonArray：完全没有数组（纯散文）→ 抛错，调用方按「未知」处理（负锚）', () => {
  assert.throws(() => extractJsonArray('没有发现冲突。'), /no json array/)
  assert.throws(() => extractJsonArray('[这不是 json'), /unparseable/)
  assert.throws(() => extractJsonArray(''), /no json array/)
})

test('集成：LLM 把数组包在散文里 → 仍检出冲突；计数 salvaged+1、llmFail 不动', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  const before = { ...conflictStats }
  const { fetchImpl, calls } = fakeLlm(['我对比了两边，冲突如下：\n```json\n' + CONFLICT_JSON + '\n```\n请确认。'])
  const st = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl })
  assert.equal(calls.length, 1)
  const open = Object.values(st.conflicts).filter((c) => c.status === 'open')
  assert.equal(open.length, 1)
  assert.equal(st.lastError, null)
  assert.equal(conflictStats.llmOk - before.llmOk, 1)
  assert.equal(conflictStats.salvaged - before.salvaged, 1)
  assert.equal(conflictStats.llmFail - before.llmFail, 0)
  assert.equal(conflictStats.itemsAccepted - before.itemsAccepted, 1)
})

test('集成：LLM 只回散文没有数组 → lastError 置位、既有结论不丢、llmFail+1（不得伪装成无冲突）', async () => {
  const uid = await newUid()
  await writeSoul(uid, SOUL_WITH_PREF)
  const logs = []
  const log = (...a) => logs.push(a.join(' '))
  const { fetchImpl } = fakeLlm([CONFLICT_JSON, '两边看起来没有明显矛盾。'])
  const st1 = await detectMemoryConflicts(uid, { pages: [GLOBAL_PAGE], fetchImpl, log })
  assert.equal(Object.keys(st1.conflicts).length, 1)
  // 改一下页面内容让指纹变化，逼它再打一次 LLM
  const page2 = { ...GLOBAL_PAGE, content: GLOBAL_PAGE.content + '- 新增一行\n', updatedAt: '2026-08-03T00:00:00.000Z' }
  const before = { ...conflictStats }
  const st2 = await detectMemoryConflicts(uid, { pages: [page2], fetchImpl, log })
  assert.match(String(st2.lastError), /检测调用失败/)
  assert.equal(Object.keys(st2.conflicts).length, 1, '故障时既有结论原样保留')
  assert.equal(conflictStats.llmFail - before.llmFail, 1)
  const failLine = logs.find((l) => l.startsWith('memory conflict llm fail'))
  assert.ok(failLine && failLine.includes('head="两边看起来'), `失败日志要带样本头部：${failLine}`)
})
