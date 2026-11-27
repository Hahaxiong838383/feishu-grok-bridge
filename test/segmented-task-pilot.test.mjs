import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { createStageCheckpointStore } from '../lib/stage-checkpoint-store.mjs'
import { runSegmentedTaskPilot } from '../lib/segmented-task-pilot.mjs'
import { createSqliteEventStore } from '../lib/sqlite-event-store.mjs'

const identity = { tenantId: 'tenant-a', scope: 'chat-a', taskId: 'message-1' }
const allowlist = [{ tenantId: identity.tenantId, scope: identity.scope }]
const items = Array.from({ length: 7 }, (_, index) => ({
  id: 'item-' + index, source: 'doc-' + index, text: '行' + index + '：原始证据',
}))
const extract = ({ items }) => items.map(({ id, text }) => ({ id, value: text.slice(0, 2), evidence: text }))

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-segmented-'))
  const file = path.join(root, 'state.sqlite')
  const store = await createStageCheckpointStore({ file })
  const sql = new DatabaseSync(file)
  t.after(async () => {
    sql.close()
    store.close()
    await fs.rm(root, { recursive: true, force: true })
  })
  const options = { ...identity, items, extract, allowlist, store }
  return { root, file, store, sql, run: overrides => runSegmentedTaskPilot({ ...options, ...overrides }) }
}

test('默认关闭、精确租户及作用域；开关只影响新任务路由，在途冻结', async t => {
  const { store, run } = await fixture(t)
  for (const gate of [undefined, [], [{ tenantId: '*', scope: '*' }], [{ ...allowlist[0], scope: 'chat' }]]) {
    assert.equal((await run({ allowlist: gate })).status, 'legacy')
  }
  assert.equal(store.inspect(identity), null)
  assert.equal((await run({ extract: undefined })).reason, 'missing_extractor')
  assert.equal((await run({ allowlist: [], items: undefined })).status, 'frozen')
  for (const other of [{ tenantId: 'tenant-a2' }, { scope: 'chat-a2' }]) {
    assert.equal((await run({ ...other, items: undefined })).status, 'legacy')
    assert.equal(store.inspect({ ...identity, ...other }), null)
  }
  const output = await run({ items: undefined })
  assert.deepEqual(output.results.map(row => [row.id, row.source, row.evidence]), items.map(row => [row.id, row.source, row.text]))
  assert.ok(output.results.every(row => /^[a-f0-9]{64}$/.test(row.fingerprint)))
  assert.deepEqual(await run({ allowlist: [], extract: undefined }), output)
  const otherTenant = 'tenant-b'
  const other = await run({
    tenantId: otherTenant, allowlist: [{ tenantId: otherTenant, scope: identity.scope }],
    items: [{ ...items[0], text: '另一租户' }],
  })
  assert.equal(other.results[0].evidence, '另一租户')
  assert.deepEqual(await run({ items: undefined }), output)
})

test('输入 ID 唯一、同身份绑定内容和副作用，修订与取消使用 CAS', async t => {
  const { store, run } = await fixture(t)
  await assert.rejects(run({ items: [items[0], items[0]] }), { code: 'invalid_items' })
  const claim = store.acquire({ ...identity, items, allowlist })
  assert.equal((await run({})).status, 'busy')
  assert.equal((await run({ items: items.toReversed() })).status, 'input_conflict')
  assert.equal((await run({ items: items.map(row => ({ ...row, source: 'new' })) })).status, 'input_conflict')
  assert.equal((await run({ effectKey: 'write' })).status, 'input_conflict')
  assert.equal((await run({ revision: 2 })).status, 'revision_conflict')
  const previous = { ...identity, ...store.inspect(identity) }
  const batch = claim.groups[0]
  const lease = store.saveBatch(claim.lease, 0, extract({ items: batch }))
  assert.throws(() => store.cancel(previous), { code: 'stale' })
  assert.throws(() => store.finish(claim.lease), { code: 'stale' })
  assert.throws(() => store.finish(lease), { code: 'invalid_coverage' })
  const current = { ...identity, ...store.inspect(identity) }
  const next = store.revise({ ...current, items: [items[4]] })
  assert.equal(next.revision, 2)
  assert.throws(() => store.saveBatch(lease, 1, []), { code: 'stale' })
  assert.equal((await run({})).status, 'revision_conflict')
  const second = store.acquire({ ...identity, revision: 2, allowlist })
  assert.deepEqual(second.groups.flat().map(row => row.id), [items[4].id])
  store.cancel({ ...identity, ...store.inspect(identity) })
  assert.throws(() => store.saveBatch(second.lease, 0, []), { code: 'stale' })
  assert.equal((await run({ revision: 2, items: undefined })).status, 'cancelled')
})

test('同 WAL 两个连接租约到期后接管，迟到写入及释放均被拒绝', async t => {
  const { file, store, sql } = await fixture(t)
  assert.equal(sql.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
  const other = await createStageCheckpointStore({ file })
  const events = await createSqliteEventStore({ file, required: true })
  t.after(() => { other.close(); events.close() })
  events.append('pilot-probe', 's', { type: 'keep' })
  const claim = store.acquire({ ...identity, items, allowlist, leaseMs: 40 })
  const rows = extract({ items: claim.groups[0] })
  await delay(60)
  assert.throws(() => store.saveBatch(claim.lease, 0, rows), { code: 'stale' })
  const newer = other.acquire({ ...identity, allowlist })
  assert.equal(newer.status, 'claimed')
  assert.throws(() => store.saveBatch(claim.lease, 0, rows), { code: 'stale' })
  assert.throws(() => store.release(claim.lease), { code: 'stale' })
  other.saveBatch(newer.lease, 0, rows)
  assert.equal(events.read('pilot-probe', 's')[0].type, 'keep')
})

test('每批核对精确 ID 集合、来源引文；失败批不推进', async t => {
  const { run } = await fixture(t)
  for (const invalid of [
    () => [],
    ({ items }) => Array(items.length).fill(extract({ items })[0]),
    args => extract(args).map(row => ({ ...row, evidence: '别处的引文' })),
    args => extract(args).map(row => ({ ...row, source: '别的来源' })),
    args => extract(args).map(row => ({ ...row, value: '' })),
  ]) {
    assert.equal((await run({ extract: invalid })).status, 'blocked')
  }
  const calls = []
  assert.equal((await run({ extract: args => {
    calls.push(args.batchIndex)
    return extract(args).reverse()
  } })).status, 'completed')
  assert.deepEqual(calls, [0, 1, 2])
})

test('读回终态也校验 artifact，篡改、丢失不返回成功或 legacy', async t => {
  const { sql, store, run } = await fixture(t)
  assert.equal((await run({})).status, 'completed')
  sql.exec("UPDATE pilot_artifacts_v1 SET artifact='[]' WHERE batch=0")
  assert.deepEqual(await run({}), { status: 'blocked', reason: 'invalid_artifact' })
  sql.exec("UPDATE pilot_artifacts_v1 SET artifact='malformed' WHERE batch=0")
  assert.deepEqual(await run({}), { status: 'blocked', reason: 'invalid_artifact' })
  sql.exec('DELETE FROM pilot_artifacts_v1 WHERE batch=0')
  assert.deepEqual(await run({ allowlist: [] }), { status: 'blocked', reason: 'missing_artifact' })
  assert.throws(() => store.inspect(identity), { code: 'missing_artifact' })
})

test('意图落盘失败不能调用对端；核对未知不能通过修订或取消绕过', async t => {
  const { store, sql, run } = await fixture(t)
  let sends = 0
  const action = {
    effectKey: 'deliver:dest-a',
    send: () => { sends++; throw new Error('ACK lost') },
  }
  sql.exec(`CREATE TRIGGER reject_intent BEFORE UPDATE ON pilot_tasks_v1
    WHEN json_extract(NEW.state, '$.intent') IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'intent disk fault'); END`)
  await assert.rejects(run(action), /intent disk fault/)
  assert.equal(sends, 0)
  sql.exec('DROP TRIGGER reject_intent')
  assert.equal((await run(action)).reason, 'unknown_effect')
  assert.equal(store.inspect(identity).pendingEffect, true)
  const current = { ...identity, ...store.inspect(identity), items }
  assert.throws(() => store.cancel(current), { code: 'change_blocked' })
  assert.throws(() => store.revise(current), { code: 'change_blocked' })
  assert.equal((await run({ ...action, reconcile: () => ({ status: 'applied', operationKey: 'wrong', receipt: 'ok' }) })).reason, 'unknown_effect')
  assert.equal((await run({ ...action, reconcile: ({ operationKey }) => ({ status: 'failed', operationKey, receipt: 'error-id' }) })).reason, 'unknown_effect')
  assert.equal((await run(action)).reason, 'unknown_effect')
  assert.equal(sends, 1)
})

test('本地 ACK 提交失败：重入不提取不写对端；缺失批次也不核销', async t => {
  const { root, sql, store, run } = await fixture(t)
  const ledger = path.join(root, 'ledger')
  sql.exec(`CREATE TRIGGER reject_ack BEFORE UPDATE ON pilot_tasks_v1
    WHEN json_extract(NEW.state, '$.phase')='completed'
    BEGIN SELECT RAISE(ABORT, 'ack disk fault'); END`)
  const send = async ({ operationKey }) => {
    assert.equal(store.inspect(identity).pendingEffect, true)
    await fs.appendFile(ledger, operationKey + '\n', { flush: true })
    return { status: 'applied', operationKey, receipt: 'ledger-1' }
  }
  await assert.rejects(run({ effectKey: 'deliver', send }), /ack disk fault/)
  sql.exec('DROP TRIGGER reject_ack')
  assert.deepEqual(await run({ send, extract: undefined }), { status: 'blocked', reason: 'unknown_effect' })
  sql.exec('DELETE FROM pilot_artifacts_v1 WHERE batch=1')
  let lookups = 0
  assert.deepEqual(await run({ send, reconcile() { lookups++ } }), { status: 'blocked', reason: 'missing_artifact' })
  assert.equal(lookups, 0)
  assert.match(await fs.readFile(ledger, 'utf8'), /^[a-f0-9]{64}\n$/)
})

function killedWorker(root, mode) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs'
    import { createStageCheckpointStore } from ${JSON.stringify(new URL('../lib/stage-checkpoint-store.mjs', import.meta.url).href)}
    import { runSegmentedTaskPilot } from ${JSON.stringify(new URL('../lib/segmented-task-pilot.mjs', import.meta.url).href)}
    const root = process.argv[1]
    const mode = process.argv[2]
    const request = JSON.parse(process.argv[3])
    const store = await createStageCheckpointStore({ file: root + '/state.sqlite' })
    const result = await runSegmentedTaskPilot({
      ...request, store, leaseMs: 300,
      extract: args => {
        fs.appendFileSync(root + '/calls', 'old:' + args.batchIndex + '\\n')
        if (mode === 'batch' && args.batchIndex === 1) process.kill(process.pid, 'SIGKILL')
        return (${extract.toString()})(args)
      },
      effectKey: mode === 'ack' ? 'deliver' : undefined,
      send: ({operationKey}) => {
        fs.appendFileSync(root + '/recipient', operationKey + '\\n', { flush: true })
        process.kill(process.pid, 'SIGKILL')
      },
    })
    throw new Error('unexpected survival: ' + result.status)
  `, root, mode, JSON.stringify({ ...identity, items, allowlist })], { encoding: 'utf8', timeout: 5000 })
  assert.ifError(child.error)
  assert.equal(child.signal, 'SIGKILL', child.stderr)
}

test('第二批 SIGKILL，新会话只补剩余批次，逐条对照不中断基线', async t => {
  const { root, run } = await fixture(t)
  const baseline = await run({ taskId: 'baseline' })
  killedWorker(root, 'batch')
  await delay(320)
  const calls = []
  const resumed = await run({ items: undefined, extract: args => {
    calls.push(args.batchIndex)
    return extract(args)
  } })
  assert.deepEqual(await fs.readFile(path.join(root, 'calls'), 'utf8'), 'old:0\nold:1\n')
  assert.deepEqual(calls, [1, 2])
  assert.equal(resumed.status, 'completed')
  assert.deepEqual(resumed, baseline)
})

test('外部已落盘、ACK 前 SIGKILL；不开盲发、仅凭对端记录核对回收', async t => {
  const { root, store, run } = await fixture(t)
  killedWorker(root, 'ack')
  assert.equal(store.inspect(identity).pendingEffect, true)
  const recipient = path.join(root, 'recipient')
  const replay = {
    items: undefined, extract: undefined,
    send: ({ operationKey }) => fs.appendFile(recipient, operationKey + '\n'),
  }
  assert.equal((await run({ ...replay, allowlist: [] })).status, 'frozen')
  await delay(320)
  assert.equal((await run(replay)).reason, 'unknown_effect')
  assert.equal((await run({ ...replay, reconcile: () => null })).reason, 'unknown_effect')
  const completed = await run({ ...replay, reconcile: async ({ operationKey }) => {
    const record = await fs.readFile(recipient, 'utf8')
    return record === operationKey + '\n' ? { status: 'applied', operationKey, receipt: 'recipient-row-1' } : null
  } })
  assert.equal(completed.status, 'completed')
  assert.equal(completed.receipt, 'recipient-row-1')
  assert.deepEqual(await run(replay), completed)
  assert.equal((await fs.readFile(recipient, 'utf8')).trim().split('\n').length, 1)
})
