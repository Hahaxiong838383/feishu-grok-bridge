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
  // entries：混排 {cmd} / {meta}（meta 挂在前一条 cmd 上，wrapper 同 pid 语义）
  const bodies = entries
    ? entries.map((e, i) => (e.cmd ? `pid=${i}\tcmd=${e.cmd}` : `pid=${i}\tmeta=${e.meta}`))
    : auditLines.map((c) => `pid=1\tcmd=${c}`)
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
