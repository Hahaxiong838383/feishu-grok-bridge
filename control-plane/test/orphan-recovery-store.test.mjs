import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createOrphanRecoveryStore } from '../lib/orphan-recovery-store.mjs'

test('orphan 报告保留脱敏摘要和显示名，重跑必须二次确认并形成审计', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-orphan-store-'))
  const store = createOrphanRecoveryStore(root)
  await store.saveReport({
    generatedAt: '2026-07-28T00:00:00.000Z',
    summary: { total: 1, replayable: 1, compute: 1 },
    orphans: [{
      orphanId: 'abcdef1234567890',
      kind: 'compute',
      engine: 'grok',
      appRef: 'app-secret-ref',
      taskRef: 'task-secret-ref',
      userName: '鸿轩',
      botName: '鸿轩 Bot',
      taskSummary: 'https://example.com/callback?code=oauth-code&state=oauth-state 查询本周绩效 token=top-secret',
      taskAt: '2026-07-28T00:00:00.000Z',
      replayAvailable: true,
      prompt: 'must not persist',
      uid: 'must-not-persist',
    }],
  })
  assert.equal((await store.enqueue('abcdef1234567890', 'rerun')).ok, false)
  const queued = await store.enqueue('abcdef1234567890', 'rerun', { confirm: 'RERUN' })
  assert.equal(queued.ok, true)
  const [op] = await store.pendingOps()
  await store.applyResults([{ opId: op.opId, ok: true, code: 'RERUN_DELIVERED', message: 'done' }])
  const view = await store.view()
  assert.equal(view.pending.length, 0)
  assert.equal(view.audit[0].action, 'rerun')
  assert.equal(view.report.orphans[0].status, 'operator_rerun')
  assert.equal(view.report.orphans[0].userName, '鸿轩')
  assert.equal(view.report.orphans[0].taskSummary, '[URL已脱敏] 查询本周绩效 token=[已脱敏]')
  assert.equal(view.report.orphans[0].taskAt, '2026-07-28T00:00:00.000Z')
  assert.doesNotMatch(JSON.stringify(view), /must not persist|must-not-persist|oauth-code|oauth-state|top-secret/)
})

test('探测操作可重复去重并保存匿名探测结果', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-orphan-probe-'))
  const store = createOrphanRecoveryStore(root)
  await store.saveReport({ orphans: [{ orphanId: '1234567890abcdef', replayAvailable: false }] })
  const first = await store.enqueue('1234567890abcdef', 'probe')
  const second = await store.enqueue('1234567890abcdef', 'probe')
  assert.equal(second.duplicate, true)
  assert.equal(first.opId, second.opId)
  await store.applyResults([{ opId: first.opId, ok: true, probe: { state: 'orphaned', workerConnected: true } }])
  assert.equal((await store.view()).report.orphans[0].probe.state, 'orphaned')
})

test('多站点报告按站点聚合，恢复操作只下发给所属执行站点', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-orphan-sites-'))
  const store = createOrphanRecoveryStore(root)
  await store.saveReport('dev198', {
    workerConnected: true,
    orphans: [{ orphanId: 'aaaaaaaaaaaaaaaa', kind: 'rpc', replayAvailable: true, taskSummary: 'dev task' }],
  })
  await store.saveReport('mini', {
    workerConnected: true,
    orphans: [{
      orphanId: 'bbbbbbbbbbbbbbbb',
      site: 'dev198',
      kind: 'compute',
      replayAvailable: false,
      taskSummary: 'mini task',
    }],
  })

  const view = await store.view()
  assert.equal(view.report.summary.total, 2)
  assert.deepEqual(Object.keys(view.sites).sort(), ['dev198', 'mini'])
  assert.deepEqual(view.report.orphans.map((item) => item.site).sort(), ['dev198', 'mini'])

  const queued = await store.enqueue('bbbbbbbbbbbbbbbb', 'cancel')
  assert.equal(queued.ok, true)
  assert.equal((await store.pendingOps('dev198')).length, 0)
  const [miniOp] = await store.pendingOps('mini')
  assert.equal(miniOp.site, 'mini')
  assert.equal((await store.applyResults('dev198', [{ opId: miniOp.opId, ok: true }])).applied, 0)
  assert.equal((await store.pendingOps('mini')).length, 1)
  assert.equal((await store.applyResults('mini', [{ opId: miniOp.opId, ok: true, code: 'CANCELLED' }])).applied, 1)
  assert.equal((await store.pendingOps('mini')).length, 0)
})

test('旧单报告自动升级，显式站点上报后淘汰 legacy', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-orphan-legacy-'))
  await fs.mkdir(root, { recursive: true })
  await fs.writeFile(path.join(root, 'state.v1.json'), JSON.stringify({
    report: {
      workerConnected: true,
      orphans: [{ orphanId: 'cccccccccccccccc', taskSummary: 'legacy task' }],
    },
    pending: [],
    audit: [],
  }))
  const store = createOrphanRecoveryStore(root)
  assert.deepEqual(Object.keys((await store.view()).sites), ['legacy'])

  await store.saveReport('dev198', {
    workerConnected: true,
    orphans: [{ orphanId: 'dddddddddddddddd', taskSummary: 'dev task' }],
  })
  const view = await store.view()
  assert.deepEqual(Object.keys(view.sites), ['dev198'])
  assert.deepEqual(view.report.orphans.map((item) => item.orphanId), ['dddddddddddddddd'])
})

test('同一恢复 ID 跨站冲突时禁止创建操作', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-orphan-conflict-'))
  const store = createOrphanRecoveryStore(root)
  const orphan = { orphanId: 'eeeeeeeeeeeeeeee', replayAvailable: true, taskSummary: 'conflict task' }
  await store.saveReport('dev198', { orphans: [orphan] })
  await store.saveReport('mini', { orphans: [orphan] })

  const result = await store.enqueue(orphan.orphanId, 'probe')
  assert.equal(result.ok, false)
  assert.match(result.error, /跨站点冲突/)
  assert.equal((await store.pendingOps()).length, 0)
})

test('授权类载荷脱敏：Bearer 凭据与 OAuth code/state 不得留在摘要里', async () => {
  // 2026-08-04 对抗探针换来的回归：旧正则 `authorization\s*[:=]\s*\S+` 把 "Bearer"
  // 这个词当成值吃掉，真 token 原样留在管理台摘要里；code=/state=/user_code=/flow_id=
  // 这类裸参数则完全没匹配（P0 目标 1 点名要藏的东西）。
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-orphan-scrub-'))
  const store = createOrphanRecoveryStore(root)
  const cases = [
    ['aaaaaaaa11111111', '用 Authorization: Bearer TK-live-0099 调接口', 'TK-live-0099'],
    ['bbbbbbbb22222222', '授权好了 code=AC-live-4f9a 继续跑', 'AC-live-4f9a'],
    ['cccccccc33333333', '回调 state=ST-live-77b1 收到', 'ST-live-77b1'],
    ['dddddddd44444444', '打开 accounts.feishu.cn/device?user_code=UC7788 输入', 'UC7788'],
    ['eeeeeeee55555555', '授权流 flow_id=FL-abc123 帮我读表', 'FL-abc123'],
    ['ffffffff66666666', '裸凭据 Bearer TK-naked-4242 直接用', 'TK-naked-4242'],
  ]
  for (const [orphanId, taskSummary, secret] of cases) {
    await store.saveReport('dev198', { orphans: [{ orphanId, taskSummary }] })
    const view = await store.view()
    assert.doesNotMatch(JSON.stringify(view), new RegExp(secret), `泄漏: ${taskSummary}`)
  }
  // 正例锚：不含敏感串的普通描述必须原样保留，否则「全部脱敏」和「全部丢失」分不清
  await store.saveReport('dev198', { orphans: [{ orphanId: 'aaaabbbb77777777', taskSummary: '把本周绩效表读全' }] })
  assert.equal((await store.view()).report.orphans[0].taskSummary, '把本周绩效表读全')
})

test('入队兜底：执行面上报 live=true 的条目拒绝重跑（页面快照会过期）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orphan-live-'))
  const store = createOrphanRecoveryStore(dir)
  await store.saveReport('dev198', {
    generatedAt: new Date().toISOString(),
    workerConnected: true,
    summary: { total: 2 },
    orphans: [
      { orphanId: 'a'.repeat(24), kind: 'compute', botName: '甲', taskSummary: '跑着的', replayAvailable: true, live: true },
      { orphanId: 'b'.repeat(24), kind: 'rpc', botName: '乙', taskSummary: '卡住的', replayAvailable: true, live: false },
    ],
  })
  const live = await store.enqueue('a'.repeat(24), 'rerun', { confirm: 'RERUN' })
  assert.equal(live.ok, false)
  assert.match(live.error, /仍在执行/)
  // 负锚：已停的那条照常入队
  const dead = await store.enqueue('b'.repeat(24), 'rerun', { confirm: 'RERUN' })
  assert.equal(dead.ok, true)
  // 取消不受存活限制（要中止就得能中止）
  const cancel = await store.enqueue('a'.repeat(24), 'cancel', {})
  assert.equal(cancel.ok, true)
  await fs.rm(dir, { recursive: true, force: true })
})

test('存活字段三态落库：true / false / 缺失→null', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orphan-live3-'))
  const store = createOrphanRecoveryStore(dir)
  await store.saveReport('dev198', {
    generatedAt: new Date().toISOString(),
    summary: { total: 3 },
    orphans: [
      { orphanId: 'c'.repeat(24), replayAvailable: true, live: true },
      { orphanId: 'd'.repeat(24), replayAvailable: true, live: false },
      { orphanId: 'e'.repeat(24), replayAvailable: true },
    ],
  })
  const view = await store.view()
  const byId = new Map((view.report.orphans || []).map((o) => [o.orphanId, o]))
  assert.equal(byId.get('c'.repeat(24)).live, true)
  assert.equal(byId.get('d'.repeat(24)).live, false)
  assert.equal(byId.get('e'.repeat(24)).live, null, '旧执行面没给就是未知')
  await fs.rm(dir, { recursive: true, force: true })
})

test('统计条数字：sanitizeReport 与 aggregateReports 两处都要带存活计数（漏一处就恒显示 0）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orphan-sum-'))
  const store = createOrphanRecoveryStore(dir)
  await store.saveReport('dev198', {
    generatedAt: new Date().toISOString(),
    summary: { total: 3 },
    orphans: [
      { orphanId: 'f'.repeat(24), replayAvailable: true, live: true, kind: 'compute' },
      { orphanId: '1'.repeat(24), replayAvailable: true, live: false, kind: 'rpc' },
      { orphanId: '2'.repeat(24), replayAvailable: false, kind: 'compute' },
    ],
  })
  const view = await store.view()
  assert.equal(view.report.summary.live, 1, 'aggregateReports 要算活的')
  assert.equal(view.report.summary.liveUnknown, 1, '缺字段的算未知')
  assert.equal(view.sites.dev198.summary.live, 1, 'sanitizeReport 也要算')
  assert.equal(view.sites.dev198.summary.liveUnknown, 1)
  await fs.rm(dir, { recursive: true, force: true })
})
