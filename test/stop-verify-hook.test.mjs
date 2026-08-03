/**
 * Stop 验证门 hook 的端到端单测：真实 spawn 脚本、喂 stdin、断言 stdout 决策。
 * 审计日志用临时文件 + H_AUDIT_OFFSET 模拟「本轮增量」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const SCRIPT = new URL('../ops/hooks/stop-verify.mjs', import.meta.url).pathname

async function runHook(input, { auditLines = [], entries = null, offset = 0 } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stopverify-'))
  const logPath = path.join(dir, 'audit.log')
  const head = 'PRIOR\n'
  // entries：混排 {cmd} / {meta} / {rc}。meta/rc 是 wrapper 在**同一进程**里
  // 执行后补记的，所以沿用前一条 cmd 的 pid（hook 与 lib/lark-audit 都按 pid 配对）。
  let bodies
  if (entries) {
    bodies = []
    let lastPid = -1
    entries.forEach((e, i) => {
      if (e.cmd) {
        lastPid = i
        bodies.push(`pid=${i}\tcmd=${e.cmd}${e.res ? `\tres=${e.res}` : ''}`)
      } else if (e.meta) {
        bodies.push(`pid=${lastPid}\tmeta=${e.meta}`)
      } else if (e.rc != null) {
        bodies.push(`pid=${lastPid}\trc=${e.rc}`)
      }
    })
  } else {
    bodies = auditLines.map((c) => `pid=1\tcmd=${c}`)
  }
  await fs.writeFile(
    logPath,
    head + bodies.map((b) => `2026-08-03T00:00:00Z\tuid=u-test\t${b}`).join('\n') + (bodies.length ? '\n' : ''),
  )
  const realOffset = offset || head.length
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT], {
      env: { ...process.env, H_LARK_AUDIT_LOG: logPath, H_AUDIT_OFFSET: String(realOffset) },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (d) => {
      out += d
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out, decision: out ? JSON.parse(out) : null }))
    child.stdin.end(JSON.stringify(input))
  })
}

const END_TURN = { reason: 'end_turn', stopHookActive: false }

test('写后未回读 → block 且理由点名写命令', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '弄好了' },
    { auditLines: ['bitable app table record +update --record'] },
  )
  assert.equal(r.decision?.decision, 'block')
  assert.match(r.decision.reason, /写操作/)
  assert.match(r.decision.reason, /回读/)
})

test('写后有回读 → 放行', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '已完成调整。' },
    { auditLines: ['bitable record +update --record', 'bitable record get --record'] },
  )
  assert.equal(r.decision, null)
  assert.equal(r.code, 0)
})

test('零调用 + 交付声明 → block 逼真做或改口', async () => {
  const r = await runHook({ ...END_TURN, lastAssistantMessage: '已完成表格调整，列顺序已更新。' })
  assert.equal(r.decision?.decision, 'block')
  assert.match(r.decision.reason, /没有执行任何飞书命令/)
})

test('零调用 + 纯聊天 → 放行', async () => {
  const r = await runHook({ ...END_TURN, lastAssistantMessage: '这是统计结果：共 38 条。' })
  assert.equal(r.decision, null)
})

test('只读任务 + 结论表述 → 放行（读不强制回读）', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '查询完成了，见下表。' },
    { auditLines: ['sheets +cells-get --range'] },
  )
  assert.equal(r.decision, null)
})

test('stopHookActive=true 一律放行（每 turn 至多拦一次）', async () => {
  const r = await runHook(
    { reason: 'end_turn', stopHookActive: true, lastAssistantMessage: '已完成。' },
    { auditLines: ['bitable record +update --record'] },
  )
  assert.equal(r.decision, null)
})

test('会话结束 fire（reason!=end_turn）→ 放行', async () => {
  const r = await runHook(
    { reason: 'channel_closed', stopHookActive: false, lastAssistantMessage: '已完成。' },
    { auditLines: ['bitable record +update --record'] },
  )
  assert.equal(r.decision, null)
})

test('stdin 非 JSON / 日志缺失 → fail-open 放行', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stopverify-'))
  const r = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT], {
      env: { ...process.env, H_LARK_AUDIT_LOG: path.join(dir, 'nonexistent'), H_AUDIT_OFFSET: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (d) => {
      out += d
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out }))
    child.stdin.end('not-json{{{')
  })
  assert.equal(r.out, '')
  assert.equal(r.code, 0)
})

test('base 复合写命令（+record-batch-update）不再是分类盲区', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '已完成修改。' },
    { auditLines: ['base +record-batch-update --data'] },
  )
  assert.equal(r.decision?.decision, 'block', '+record-batch-update 必须判 write 并触发回读门')
  assert.match(r.decision.reason, /写操作/)
})

test('base 复合读命令（+url-resolve / +record-get）判 read，写后回读可放行', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '已完成修改，回读确认值为「门禁测试123」。' },
    { auditLines: ['base +record-batch-update --data', 'base +record-get --record'] },
  )
  assert.equal(r.decision, null, '写后有 +record-get 回读应放行')
})

// ── 判定③（P2c/H-0070）：列表读未读到末尾 ──────────────────────────────

test('列表读停在 has_more=true → block 逼翻页或声明部分覆盖', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '统计完了，一共 10 条。' },
    {
      entries: [
        { cmd: 'base +record-list --base-token --limit' },
        { meta: 'has_more:true,count:10,total:497' },
      ],
    },
  )
  assert.equal(r.decision?.decision, 'block')
  assert.match(r.decision.reason, /没有读到末尾/)
  assert.match(r.decision.reason, /本页只有 10 条/)
  assert.match(r.decision.reason, /表内共 497 条/)
})

test('翻页翻到底（最后一页 has_more=false）→ 放行', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '全表 497 条统计完成。' },
    {
      entries: [
        { cmd: 'base +record-list --base-token --limit' },
        { meta: 'has_more:true,count:200,total:497' },
        { cmd: 'base +record-list --base-token --limit --offset' },
        { meta: 'has_more:true,count:200,total:497' },
        { cmd: 'base +record-list --base-token --limit --offset' },
        { meta: 'has_more:false,count:97,total:497' },
      ],
    },
  )
  assert.equal(r.decision, null)
})

test('search 命中即停（has_more=true）不拦——只对列表族生效', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '找到了目标记录 H-0070。' },
    {
      entries: [
        { cmd: 'base +record-search --base-token --keyword --limit' },
        { meta: 'has_more:true,count:5,total:-' },
      ],
    },
  )
  assert.equal(r.decision, null)
})

test('写后未回读优先级高于未读全（一次只拦一条，先拦更重的）', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '改好了。' },
    {
      entries: [
        { cmd: 'base +record-list --base-token --limit' },
        { meta: 'has_more:true,count:10,total:497' },
        { cmd: 'base +record-update --record-id --yes' },
      ],
    },
  )
  assert.equal(r.decision?.decision, 'block')
  assert.match(r.decision.reason, /写操作/)
})

// ── 判定④（P0a/契约 .7）：写声明 + 只读零写 ─────────────────────────────

test('判定④：声称批量更新而审计只有读 → block（2026-08-03 真机形态）', async () => {
  const r = await runHook(
    {
      ...END_TURN,
      lastAssistantMessage:
        '子贤，10条本周任务中8条未开始的（3163、3249-3254、3340、3350）已批量更新为进行中（2576原本就是进行中）。进展按P16写了人话，状态同步改动。P2表自检通过，FEISHU_TASKLOG.md已追加。',
    },
    { auditLines: ['base +record-list --base-token --limit --filter-json', 'base +record-list --base-token --limit'] },
  )
  assert.equal(r.decision?.decision, 'block')
  assert.match(r.decision.reason, /没有任何飞书写命令/)
  assert.match(r.decision.reason, /只做了读取/)
})

test('判定④负例：只提本地产物「FEISHU_TASKLOG.md 已更新」→ 放行', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '统计好了，共 4 条到期任务。FEISHU_TASKLOG.md 已更新。' },
    { auditLines: ['base +record-list --base-token --limit'] },
  )
  assert.equal(r.decision, null)
})

test('判定④负例：真实写入 + 回读 + 写声明 → 放行', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '8 条已批量更新为进行中，回读确认状态一致。' },
    { auditLines: ['base +record-batch-update --data', 'base +record-list --base-token --limit'] },
  )
  assert.equal(r.decision, null)
})

test('判定④与②分工：零调用 + 写声明仍走判定②文案', async () => {
  const r = await runHook({ ...END_TURN, lastAssistantMessage: '已批量更新为进行中。' })
  assert.equal(r.decision?.decision, 'block')
  assert.match(r.decision.reason, /没有执行任何飞书命令/)
})

test('rc 行按 pid 配对，不干扰翻页判定（翻到底 + rc 全 0 → 放行）', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '全表 497 条统计完成。' },
    {
      entries: [
        { cmd: 'base +record-list --base-token --limit' },
        { meta: 'has_more:true,count:200,total:497' },
        { rc: 0 },
        { cmd: 'base +record-list --base-token --limit --offset' },
        { meta: 'has_more:false,count:97,total:497' },
        { rc: 0 },
      ],
    },
  )
  assert.equal(r.decision, null)
})

// ── 判定⑤ 范围披露门（P2c+ 2026-08-03 双 bot 同题分歧事故）──

const SCOPED_READS = [
  { cmd: 'base +record-list --base-token --table-id --view-id --offset --limit --as', res: 'table:tblWV1bopvDT6DTr,view:vewtgglpKH' },
  { cmd: 'base +record-list --base-token --table-id --view-id --offset --limit --as', res: 'table:tblWV1bopvDT6DTr,view:vewtgglpKH' },
  { cmd: 'base +record-list --base-token --table-id --view-id --offset --limit --as', res: 'table:tblWV1bopvDT6DTr,view:vewtgglpKH' },
]

test('⑤ 批量范围读 + 数量结论 + 零范围披露 → block 要求披露', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '你主责的任务共 79 条，其中 2 条已逾期。' },
    { entries: SCOPED_READS },
  )
  assert.equal(r.decision?.decision, 'block')
  assert.match(r.decision.reason, /读取范围/)
  assert.match(r.decision.reason, /累计读取/)
})

test('⑤ 披露了视图 id 与条数 → 放行', async () => {
  const r = await runHook(
    {
      ...END_TURN,
      lastAssistantMessage: '按视图 vewtgglpKH 累计读取 121 条：你主责 32 条，其中 0 条逾期。',
    },
    { entries: SCOPED_READS },
  )
  assert.equal(r.decision, null)
})

test('⑤ 少于 3 次范围读（单点查询）→ 不触发', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '查到 3 条记录。' },
    { entries: SCOPED_READS.slice(0, 2) },
  )
  assert.equal(r.decision, null)
})

test('⑤ 说了「全表」也算披露 → 放行', async () => {
  const r = await runHook(
    { ...END_TURN, lastAssistantMessage: '全表共 2698 条，你名下 297 条，逾期 14 项。' },
    { entries: SCOPED_READS },
  )
  assert.equal(r.decision, null)
})
