#!/usr/bin/env node
/**
 * BYOS 用户摩擦记录 —— **只记形状，不记正文**。
 *
 * 最要命的一条在最前面：调用方要是顺手把提问/回复塞进事件对象（这正是
 * owner 那份 appendFriction 的写法），**落盘的内容里必须一个字都看不到**。
 * 光看"现在的调用方没传正文"不算数 —— 哪天有人照着 owner 那份抄一遍就漏了。
 *
 * 跑：node test/user-friction.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

let passed = 0
const ok = (n) => { passed += 1; console.log('  ✓', n) }

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-uf-'))
// evolveRoot 每次调用都读这个环境变量；外面设了会把落盘位置挪走，测试就白测了
delete process.env.EVOLVE_ROOT
const {
  appendUserFriction,
  readUserFriction,
  summarizeFriction,
  classifyFailure,
  userFrictionFile,
  FRICTION_KINDS,
} = await import('../lib/user-friction.mjs')

// ── 1. 隐私红线：正文字段必须一个都不落盘 ──────────────────────────
const SECRET_Q = '帮我算一下张伟的年终奖有多少'
const SECRET_A = '根据你给的表格，张伟的年终奖是 48000 元'
await appendUserFriction(tmp, 'u1', {
  kind: 'task_ok',
  ok: true,
  sec: 3.2,
  promptChars: SECRET_Q.length,
  replyChars: SECRET_A.length,
  // 调用方"顺手"塞进来的正文 —— 照 owner 那份的字段名写
  summary: SECRET_Q,
  detail: SECRET_A,
  sessionKey: 'p2p:oc_xxx:ou_yyy',
  cwd: '/srv/h-platform/users/u1/workspace',
})
const raw = await fs.readFile(userFrictionFile(tmp, 'u1'), 'utf8')
for (const leak of [SECRET_Q, SECRET_A, '张伟', '48000', 'oc_xxx', 'ou_yyy', '/srv/h-platform']) {
  assert.equal(raw.includes(leak), false, `落盘内容里出现了不该有的东西：${leak}`)
}
ok('正文 / 会话标识 / 路径全部没有落盘')

const persisted = JSON.parse(raw.trim())
assert.deepEqual(
  Object.keys(persisted).sort(),
  ['kind', 'ok', 'promptChars', 'replyChars', 'sec', 'ts'],
  '落盘字段必须是固定白名单，多一个都不行',
)
ok('落盘字段就是那 6 个白名单字段')

assert.equal(persisted.promptChars, SECRET_Q.length)
assert.equal(persisted.replyChars, SECRET_A.length)
ok('字数保留（能看出截断/超长，又复原不出内容）')

// ── 2. kind 白名单 ────────────────────────────────────────────────
await appendUserFriction(tmp, 'u2', { kind: 'whatever_upstream_invents', ok: false })
const u2 = await readUserFriction(tmp, 'u2')
assert.equal(u2[0].kind, 'task_error', '未知 kind 落到 task_error，不原样写进去')
ok('未知 kind 被收敛进白名单')

// ── 3. 失败归类梯子（owner 侧与用户侧共用同一份）────────────────────
assert.equal(classifyFailure('Error: max turns exceeded'), 'max_turns')
assert.equal(classifyFailure('request timeout after 600s'), 'timeout')
assert.equal(classifyFailure('stopped by user'), 'stopped')
assert.equal(classifyFailure('ECONNRESET'), 'task_error')
assert.equal(classifyFailure(''), 'task_error')
assert.equal(classifyFailure(null), 'task_error')
ok('四类失败归类正确，空值不炸')
// max_turns 的判定要排在 timeout 前面（同时命中时按更具体的那个算）
assert.equal(classifyFailure('max turns exceeded after timeout'), 'max_turns')
ok('同时命中时 max_turns 优先')
assert.equal(FRICTION_KINDS.includes('task_ok'), true)

// ── 4. 汇总 ──────────────────────────────────────────────────────
const rows = [
  { ts: '2026-07-26T01:00:00.000Z', kind: 'task_ok', ok: true, sec: 1 },
  { ts: '2026-07-26T02:00:00.000Z', kind: 'task_ok', ok: true, sec: 3 },
  { ts: '2026-07-26T03:00:00.000Z', kind: 'timeout', ok: false, sec: null },
  { ts: '2026-07-26T04:00:00.000Z', kind: 'task_ok', ok: true, sec: 9 },
]
const s = summarizeFriction(rows)
assert.equal(s.total, 4)
assert.equal(s.ok, 3)
assert.equal(s.failed, 1)
assert.equal(s.okRate, 75)
assert.deepEqual(s.byKind, { task_ok: 3, timeout: 1 })
assert.equal(s.lastAt, '2026-07-26T04:00:00.000Z')
assert.equal(s.recent[0].ts, '2026-07-26T04:00:00.000Z', '最近的排最前')
ok('汇总的计数 / 成功率 / 排序都对')

// 「没数据」不能显示成「成功率 0%」—— 那会让人以为全挂了
assert.equal(summarizeFriction([]).okRate, null)
assert.equal(summarizeFriction([]).p50Sec, null)
ok('零样本时成功率是 null 而不是 0')

// ── 5. 时间窗 ────────────────────────────────────────────────────
const old = new Date(Date.now() - 30 * 86400_000).toISOString()
await fs.writeFile(
  userFrictionFile(tmp, 'u3'),
  `${JSON.stringify({ ts: old, kind: 'task_ok', ok: true })}\n` +
    `${JSON.stringify({ ts: new Date().toISOString(), kind: 'task_ok', ok: true })}\n`,
)
assert.equal((await readUserFriction(tmp, 'u3', { days: 14 })).length, 1, '超出窗口的不返回')
ok('时间窗过滤生效')

// ── 6. 健壮性 ────────────────────────────────────────────────────
assert.deepEqual(await readUserFriction(tmp, 'never-existed'), [], '没文件返回空数组不抛')
await fs.appendFile(userFrictionFile(tmp, 'u3'), '{坏行\n')
assert.equal((await readUserFriction(tmp, 'u3', { days: 14 })).length, 1, '坏行跳过不炸')
ok('缺文件 / 坏行都不抛')

// uid 里的路径穿越必须被消掉，否则能写到别人目录去
const evil = userFrictionFile(tmp, '../../etc/passwd')
assert.equal(path.dirname(evil), path.join(tmp, 'workspace', 'evolve', 'users'), '必须仍落在 users/ 下')
// 盯的是「保证」不是某个字符串长什么样：文件名里不许有分隔符、不许有 ..
const base = path.basename(evil, '.jsonl')
assert.equal(/[/\\]/.test(base), false, '文件名里不许出现路径分隔符')
assert.equal(base.includes('..'), false, '文件名里不许出现 ..')
ok('uid 路径穿越被挡住')

// 消毒不能把不同 uid 压成同一个文件——那是两个用户的统计混在一起，
// 而且悄无声息。2026-07-26 真机上 `rayman.chen` 落成 `rayman_chen.jsonl` 才发现。
const collide = ['rayman.chen', 'rayman_chen', 'rayman-chen', 'rayman/chen']
const names = collide.map((u) => userFrictionFile(tmp, u))
assert.equal(new Set(names).size, collide.length, `消毒后撞名了：${names.map((n) => path.basename(n)).join(' ')}`)
// 超长 uid 截断后同样不许撞
const long = ['x'.repeat(80) + 'A', 'x'.repeat(80) + 'B']
assert.notEqual(userFrictionFile(tmp, long[0]), userFrictionFile(tmp, long[1]), '长 uid 截断后撞名')
ok('不同 uid 必定落到不同文件（含截断场景）')

// 写进去的确实互不干扰
await appendUserFriction(tmp, 'a.b', { kind: 'task_ok', ok: true })
await appendUserFriction(tmp, 'a_b', { kind: 'timeout', ok: false })
assert.equal((await readUserFriction(tmp, 'a.b')).length, 1)
assert.equal((await readUserFriction(tmp, 'a_b'))[0].kind, 'timeout')
ok('a.b 与 a_b 的记录互不污染')

// 写入永不抛：uid 为空时安静返回 null
assert.equal(await appendUserFriction(tmp, '', { kind: 'task_ok' }), null)
ok('空 uid 安静跳过')

console.log(`\n全部通过（${passed} 项）`)
