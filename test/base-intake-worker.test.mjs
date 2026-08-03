import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createBaseIntakeWorker, parseIntakeTargets, requestUuid } from '../lib/base-intake-worker.mjs'
import {
  assertBaseIntakeResult,
  buildBaseIntakePolicy,
  validateBaseIntakeResult,
} from '../lib/base-intake-policy.mjs'

const NOW = Date.parse('2026-07-29T12:00:00+08:00')
const cleanAudit = () => ({ calls: [], writes: [], failed: [], unfinishedListRead: null, tampered: false })

function clone(value) {
  return structuredClone(value)
}

function fakeAdapter(initialRecords) {
  const records = new Map(initialRecords.map((record) => [record._record_id, clone(record)]))
  const audits = new Map()
  const calls = []
  let auditSequence = 0
  return {
    records,
    audits,
    calls,
    async listRecords() {
      calls.push(['list'])
      return { records: [...records.values()].filter((record) => record.状态?.[0] === '已排期').map(clone) }
    },
    async getRecord(recordId) {
      calls.push(['get', recordId])
      return clone(records.get(recordId) || null)
    },
    async updateRecord(recordId, fields) {
      calls.push(['update', recordId, clone(fields)])
      const record = records.get(recordId)
      for (const [key, value] of Object.entries(fields)) record[key] = key === '状态' || key === '验收结论' ? [value] : value
      return { recordId }
    },
    async createAudit(fields) {
      const recordId = `audit-${++auditSequence}`
      calls.push(['audit-create', clone(fields)])
      audits.set(recordId, clone(fields))
      return { recordId }
    },
    async updateAudit(recordId, fields) {
      calls.push(['audit-update', recordId, clone(fields)])
      audits.set(recordId, { ...(audits.get(recordId) || {}), ...clone(fields) })
      return { recordId }
    },
  }
}

function baseRecord(overrides = {}) {
  return {
    _record_id: 'rec-grok',
    编号: 'H-T001',
    标题: '真实 Runner 测试',
    '需求 & 问题描述': '执行一个可验证任务',
    预期结果: '主动送达并回填',
    状态: ['已排期'],
    执行引擎: ['Grok'],
    更新时间: '2026-07-29 12:00:00',
    当前任务ID: null,
    ...overrides,
  }
}

async function stateFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-base-intake-'))
  return path.join(dir, 'state.json')
}

test('只认领已映射引擎，且 fresh get 先于执行中写入', async () => {
  const adapter = fakeAdapter([
    baseRecord(),
    baseRecord({ _record_id: 'rec-codex', 编号: 'H-T002', 执行引擎: ['Codex'] }),
  ])
  let executions = 0
  const worker = createBaseIntakeWorker({
    adapter,
    stateFile: await stateFile(),
    getTarget: (engine) => engine === 'Grok' ? { runner: 'Grok', model: 'grok-current' } : null,
    execute: async ({ requestUuid: uuid, taskId, validateResult }) => {
      executions += 1
      const record = adapter.records.get('rec-grok')
      assert.deepEqual(record.状态, ['执行中'])
      assert.equal(record.当前任务ID, taskId)
      assert.equal(uuid, requestUuid(baseRecord()))
      const result = { reply: '已完成真实任务', larkAudit: cleanAudit() }
      validateResult(result)
      return { ...result, messageId: 'om_message_1', runner: 'Grok', evidence: 'trace ok' }
    },
    now: () => NOW,
  })
  const result = await worker.tickOnce()
  assert.equal(executions, 1)
  assert.equal(result.results.length, 1)
  assert.deepEqual(adapter.records.get('rec-grok').状态, ['已修复待验收'])
  assert.deepEqual(adapter.records.get('rec-codex').状态, ['已排期'])
  assert.equal(adapter.records.get('rec-grok').测试与验收证据, 'trace ok；Base Intake 验收门=通过')
  const getIndex = adapter.calls.findIndex((call) => call[0] === 'get')
  const claimWriteIndex = adapter.calls.findIndex((call) => call[0] === 'update' && call[2].状态 === '执行中')
  assert.ok(getIndex >= 0 && claimWriteIndex > getIndex)
  const audit = [...adapter.audits.values()][0]
  assert.equal(audit.执行状态, '成功')
  assert.equal(audit.已送达, true)
  assert.equal(audit.飞书消息ID, 'om_message_1')
})

test('没有 Feishu ACK/message_id 不得回填成功，且失败不自动重跑', async () => {
  const adapter = fakeAdapter([baseRecord()])
  let executions = 0
  const file = await stateFile()
  const makeWorker = () => createBaseIntakeWorker({
    adapter,
    stateFile: file,
    getTarget: () => ({ runner: 'Grok' }),
    execute: async () => {
      executions += 1
      return { reply: '计算完成但未送达', larkAudit: cleanAudit() }
    },
    now: () => NOW,
  })
  const first = await makeWorker().tickOnce()
  assert.equal(first.results[0].ok, false)
  assert.deepEqual(adapter.records.get('rec-grok').状态, ['被阻塞'])
  assert.equal(executions, 1)
  await makeWorker().tickOnce()
  assert.equal(executions, 1)
  const audit = [...adapter.audits.values()][0]
  assert.equal(audit.执行状态, '失败')
  assert.equal(audit.已送达, false)
})

test('重启发现未收口 claim 时 fail-closed 回填阻塞，不重复执行', async () => {
  const record = baseRecord({ 状态: ['执行中'], 当前任务ID: 'base-existing' })
  const adapter = fakeAdapter([record])
  const file = await stateFile()
  await fs.writeFile(file, JSON.stringify({
    version: 1,
    claims: {
      'rec-grok': {
        status: 'running',
        snapshotHash: 'old',
        requestUuid: 'stable',
        taskId: 'base-existing',
        auditRecordId: 'audit-existing',
      },
    },
  }))
  adapter.audits.set('audit-existing', { 执行状态: '运行中' })
  let executions = 0
  const worker = createBaseIntakeWorker({
    adapter,
    stateFile: file,
    getTarget: () => ({ runner: 'Grok' }),
    execute: async () => { executions += 1 },
    intervalMs: 60_000,
    now: () => NOW,
  })
  await worker.start()
  worker.stop()
  assert.equal(executions, 0)
  assert.deepEqual(adapter.records.get('rec-grok').状态, ['被阻塞'])
  assert.equal(adapter.audits.get('audit-existing').执行状态, '阻塞')
  const saved = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.equal(saved.claims['rec-grok'].status, 'interrupted')
})

test('相同记录快照产生稳定 request UUID，内容变化后生成新 UUID', () => {
  const record = baseRecord()
  assert.equal(requestUuid(record), requestUuid(clone(record)))
  assert.notEqual(requestUuid(record), requestUuid({ ...record, 预期结果: '新的预期结果' }))
})

test('目标映射只接受 Grok/Kimi/OMP 且必须同时指定 appId/openId', () => {
  const targets = parseIntakeTargets(JSON.stringify({
    Grok: { appId: 'app-g', openId: 'ou-g', model: 'grok-current' },
    Kimi: { appId: 'app-k', openId: '' },
    Codex: { appId: 'app-c', openId: 'ou-c' },
    OMP: { appId: 'app-o', openId: 'ou-o' },
  }))
  assert.equal(targets.size, 2)
  assert.equal(targets.get('grok').runner, 'Grok')
  assert.equal(targets.get('omp').openId, 'ou-o')
  assert.equal(targets.has('kimi'), false)
  assert.equal(targets.has('codex'), false)
})

test('执行策略提取只读、验收码和运行状态必需事实', () => {
  const policy = buildBaseIntakePolicy(baseRecord({
    标题: '只读查询平台运行状态',
    '需求 & 问题描述': '只读查询当前版本、Bot 在线数量和队列，不要写入。验收码 H-ACCEPT-BASE-001',
  }))
  assert.equal(policy.readOnly, true)
  assert.equal(policy.allowsLarkCli, false)
  assert.equal(policy.requiresRuntimeStatus, true)
  assert.deepEqual(policy.acceptanceCodes, ['H-ACCEPT-BASE-001'])
  assert.deepEqual(policy.requiredFacts, { version: true, bots: true, queue: true })
})

test('合格的只读运行状态结果通过验收门', () => {
  const record = baseRecord({
    标题: '只读查询平台运行状态',
    '需求 & 问题描述': '只读查询当前版本、Bot 在线数量和队列，不要写入。验收码 H-ACCEPT-BASE-002',
  })
  const trustedContext = {
    controlVersion: 'v1.39.3',
    summary: { botsConnected: 12, botsTotal: 12, queueDepth: 0 },
  }
  const result = validateBaseIntakeResult({
    policy: buildBaseIntakePolicy(record),
    reply: 'H-ACCEPT-BASE-002\n平台版本 v1.39.3；Bot 在线 12/12；队列深度 0。',
    larkAudit: cleanAudit(),
    trustedContext,
  })
  assert.deepEqual(result, { ok: true, violations: [] })
})

test('缺验收码、敏感标识、绝对路径和不可信运行事实全部拒绝', () => {
  const record = baseRecord({
    标题: '查询平台运行状态',
    '需求 & 问题描述': '查询版本、Bot 在线数量和队列。验收码 H-ACCEPT-BASE-003',
  })
  const result = validateBaseIntakeResult({
    policy: buildBaseIntakePolicy(record),
    reply: '版本 v0.0.0；Bot 在线 1/9；队列 7；用户 u-private；内网 192.168.61.233；详情 /home/chuan/log。',
    larkAudit: cleanAudit(),
    trustedContext: {
      controlVersion: 'v1.39.3',
      summary: { botsConnected: 12, botsTotal: 12, queueDepth: 0 },
    },
  })
  assert.equal(result.ok, false)
  assert.match(result.violations.join('；'), /验收码|平台用户 ID|内部网络地址|绝对文件路径|真实版本|真实数量|真实队列/)
})

test('只读任务发生写入、非飞书任务调用 lark-cli 或缺审计均拒绝', () => {
  const policy = buildBaseIntakePolicy(baseRecord({
    标题: '只读计算',
    '需求 & 问题描述': '只读计算 1+1，不要写入。',
  }))
  assert.throws(() => assertBaseIntakeResult({ policy, reply: '结果为 2', larkAudit: null }), /缺少 lark-cli 调用审计/)
  const audited = {
    ...cleanAudit(),
    calls: [{ kind: 'write', head: 'bitable +record-update' }],
    writes: [{ kind: 'write', head: 'bitable +record-update' }],
  }
  const result = validateBaseIntakeResult({ policy, reply: '结果为 2', larkAudit: audited })
  assert.equal(result.ok, false)
  assert.match(result.violations.join('；'), /只读任务发生了飞书写入|非飞书业务任务调用了 lark-cli/)
})

test('Bridge 必须在成功 Outbox 入队前执行 Base 验收回调', async () => {
  const source = await fs.readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
  const start = source.indexOf('async function runProactiveTask')
  const end = source.indexOf('\n  const dispatcher', start)
  const block = source.slice(start, end)
  const validationAt = block.indexOf("typeof validateResult === 'function'")
  const successDeliveryAt = block.indexOf("kind: 'success'")
  assert.ok(validationAt > 0, '缺少送达前验收回调')
  assert.ok(successDeliveryAt > validationAt, '成功卡在验收之前进入 Outbox')
})
