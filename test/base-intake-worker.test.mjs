import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createBaseIntakeWorker, parseIntakeTargets, requestUuid } from '../lib/base-intake-worker.mjs'

const NOW = Date.parse('2026-07-29T12:00:00+08:00')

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
    execute: async ({ requestUuid: uuid, taskId }) => {
      executions += 1
      const record = adapter.records.get('rec-grok')
      assert.deepEqual(record.状态, ['执行中'])
      assert.equal(record.当前任务ID, taskId)
      assert.equal(uuid, requestUuid(baseRecord()))
      return { reply: '已完成真实任务', messageId: 'om_message_1', runner: 'Grok', evidence: 'trace ok' }
    },
    now: () => NOW,
  })
  const result = await worker.tickOnce()
  assert.equal(executions, 1)
  assert.equal(result.results.length, 1)
  assert.deepEqual(adapter.records.get('rec-grok').状态, ['已修复待验收'])
  assert.deepEqual(adapter.records.get('rec-codex').状态, ['已排期'])
  assert.equal(adapter.records.get('rec-grok').测试与验收证据, 'trace ok')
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
      return { reply: '计算完成但未送达' }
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
