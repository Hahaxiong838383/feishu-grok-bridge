import test from 'node:test'
import assert from 'node:assert/strict'
import { createLarkBaseAdapter, normalizeRows } from '../lib/lark-base-adapter.mjs'

function envelope(id = 'rec1', status = ['已排期']) {
  return {
    ok: true,
    data: {
      fields: ['状态', '标题'],
      record_id_list: [id],
      data: [[status, '测试任务']],
      has_more: false,
    },
  }
}

test('Base JSON envelope 还原为带 _record_id 的字段对象', () => {
  assert.deepEqual(normalizeRows(envelope()), [{ _record_id: 'rec1', 状态: ['已排期'], 标题: '测试任务' }])
})

test('同一 Base 的 list/get/write 全部串行，写入参数不经 shell', async () => {
  let active = 0
  let maxActive = 0
  const calls = []
  const exec = async (_bin, args) => {
    active += 1
    maxActive = Math.max(maxActive, active)
    calls.push(args)
    await new Promise((resolve) => setTimeout(resolve, 8))
    active -= 1
    if (args.includes('+record-upsert')) {
      return { stdout: JSON.stringify({ ok: true, data: { record_id: 'audit-1' } }) }
    }
    return { stdout: JSON.stringify(envelope()) }
  }
  const adapter = createLarkBaseAdapter({
    cliPath: '/safe/lark-cli',
    baseToken: 'base-secret',
    mainTableId: 'main',
    auditTableId: 'audit',
    exec,
  })
  const [listed, record, updated] = await Promise.all([
    adapter.listRecords({ viewId: 'view-1' }),
    adapter.getRecord('rec1'),
    adapter.updateRecord('rec1', { 状态: '执行中' }),
  ])
  assert.equal(maxActive, 1)
  assert.equal(listed.records[0]._record_id, 'rec1')
  assert.equal(record.标题, '测试任务')
  assert.equal(updated.recordId, 'audit-1')
  assert.equal(calls.length, 3)
  assert.ok(calls.every((args) => args.includes('--as') && args.includes('user')))
  assert.ok(calls.some((args) => args.includes('--json') && args.includes(JSON.stringify({ 状态: '执行中' }))))
})

test('兼容 lark-cli 1.0.x 新建记录返回的 record.record_id_list 形状', async () => {
  const adapter = createLarkBaseAdapter({
    baseToken: 'base',
    mainTableId: 'main',
    auditTableId: 'audit',
    exec: async () => ({
      stdout: JSON.stringify({
        ok: true,
        data: { created: true, record: { record_id_list: ['audit-nested-1'] } },
      }),
    }),
  })
  const created = await adapter.createAudit({ 执行状态: '运行中' })
  assert.equal(created.recordId, 'audit-nested-1')
})

test('CLI 错误会脱敏 Base token 和写入正文', async () => {
  const adapter = createLarkBaseAdapter({
    baseToken: 'sensitive-base-token',
    mainTableId: 'main',
    exec: async () => {
      const error = new Error('failed --base-token sensitive-base-token --json {"secret":"value"}')
      error.stderr = error.message
      throw error
    },
  })
  await assert.rejects(
    adapter.updateRecord('rec1', { secret: 'value' }),
    (error) => {
      assert.equal(error.code, 'BASE_OPERATION_FAILED')
      assert.doesNotMatch(error.message, /sensitive-base-token|value/)
      return true
    },
  )
})
