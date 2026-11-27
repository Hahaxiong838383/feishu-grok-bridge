import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createSegmentedDocumentRoute, DOCUMENT_PROMPT, documentInventoryEligible, documentRequestFromInbound } from '../lib/segmented-document-route.mjs'
import { createStageCheckpointStore } from '../lib/stage-checkpoint-store.mjs'
import { createRunnerAdapter } from '../lib/runner-adapter.mjs'
import { createRunnerRpc, createRunnerRpcWorker } from '../lib/runner-rpc.mjs'
import { createRunnerWorkerClient } from '../lib/runner-worker-ipc.mjs'

const uid = 'reader.two'
const creator = 'ou_abcdefghijklmnop'
const inbound = { chatId: 'oc_dm', messageId: 'om_original', msgType: 'text', chatType: 'p2p', eligible: true, senderOpenId: creator }
const items = ['甲', '乙', '丙'].map((label, index) => ({ id: 'i' + index, source: '材料' + label, text: '这一段包含独立的原始证据' + label }))
const parse = (text, overrides = {}) => documentRequestFromInbound({ ...inbound, ...overrides, text })
const request = parse('/分段摘要 ' + JSON.stringify(items))
const resume = parse('/继续分段 om_original', { messageId: 'om_second' })
const identity = { tenantId: uid, scope: 'feishu:dm:oc_dm', taskId: 'segmented-document:v2:om_original' }
const rows = batch => batch.map(({ id, text }) => ({ id, value: '摘要', evidence: text }))
const body = (document = request, overrides = {}) => ({
  prompt: DOCUMENT_PROMPT, options: { sessionKey: 'feishu:dm:sender:cwd', chatId: document.chatId,
    segmentedDocument: document, senderOpenId: creator, onChildSpawn() {}, ...overrides },
})
const repo = fileURLToPath(new URL('../', import.meta.url))

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-doc-test-'))
  const file = path.join(root, 'state.sqlite')
  const config = { uid, kind: 'user', engine: 'grok', boundOpenId: creator, sandbox: { kind: 'user', engine: 'grok', runtime: 'bwrap', uid, grokHomeHost: root } }
  const env = { H_SEGMENTED_DOCUMENT_UIDS: 'reader-one, reader.two', H_GROK_SUBSCRIPTION_LOGIN_UIDS: uid }
  const cred = { ok: true, stale: false, xaiMode: 'device', xaiNeedRebind: false, xaiApiKey: randomUUID(), xaiExpiresAt: '2099-01-01T00:00:00Z' }
  const state = { batches: [], legacy: 0, syncs: 0, cred, extract: args => rows(args.items) }
  await fs.writeFile(path.join(root, 'config.toml'), '[models]\ndefault = "grok-test"\n')
  function make(register = config) {
    const route = createSegmentedDocumentRoute({ config: register, file, env,
      syncCredentials: async () => { state.syncs++; return state.cred },
      inspectYears: args => state.inspectYears(args),
      extract: async args => {
        assert.ok(args.subscription === state.cred)
        assert.equal(args.model, 'grok-test')
        assert.equal(args.timeoutMs, 150000)
        state.batches.push(args.items.map(row => row.id))
        return state.extract(args)
      },
    })
    const runner = route.wrapRunner({ runGrok: () => { state.legacy++; return 'ordinary' } })
    const worker = createRunnerRpcWorker({ adapter: createRunnerAdapter({ runner }) })
    return (args = body(), method = 'runText') => route.execute(worker.execute, method, args)
  }
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return { root, file, config, env, state, make, call: make() }
}

test('只读材料语法有界；自然标题 ID 与顺序无关，不从历史或引用中触发', () => {
  const first = '## 记录甲\n材料中的第一段实际描述了审核流程。'
  const second = '## 记录乙\n材料中的另一段说明了验收要求。'
  const natural = parse('请分段总结以下资料：\n' + first + '\n' + second)
  assert.equal(natural.kind, 'document-v1')
  assert.equal(natural.items[0].id, parse('分段摘要\n' + second + '\n' + first).items[1].id)
  for (const text of ['上次说：\n/分段摘要 []', '> 请分段总结以下资料', '分段摘要 的用途是什么？', '普通消息']) assert.equal(parse(text), null)
  for (const text of ['分段摘要\n' + first, '分段摘要\n' + first + '\n' + first,
    '分段摘要\n## 十一月\n2026年11月1日至11月22日\n' + second,
    '分段摘要\n' + first + '\n' + second + '\n请写入表格', '分段摘要\n## 空标题\n' + second,
    '/分段摘要 {}', '/分段摘要 ' + JSON.stringify([items[0], items[0]]),
    '/分段摘要 ' + JSON.stringify([{ ...items[0], effectKey: 'write' }]), '/继续分段', '/继续分段 x y',
    '/分段摘要 ' + ' '.repeat(32768)]) assert.equal(parse(text).kind, 'invalid')
  for (const overrides of [{ msgType: 'post' }, { chatType: 'group' }, { messageId: '' }]) {
    assert.equal(parse('/继续分段 om_original', overrides).kind, 'invalid')
  }
})

test('普通消息零凭据调用；缺原始请求、能力不符或 UID 不精确均不走 legacy', async t => {
  const { call, state, make, env, config } = await fixture(t)
  delete env.H_SEGMENTED_DOCUMENT_UIDS
  assert.equal(await call({ prompt: '普通问题', options: { historyText: DOCUMENT_PROMPT, recallText: '/分段摘要 []' } }), 'ordinary')
  for (const args of [body(), { prompt: DOCUMENT_PROMPT }, body({ ...request, effectKey: 'write' }),
    body(request, { sessionKey: 'feishu:group:wrong' }), body(request, { chatId: 'other' })]) await assert.rejects(call(args))
  for (const gate of ['*', 'all', 'reader', 'reader.two-other', 'all,reader.two']) {
    env.H_SEGMENTED_DOCUMENT_UIDS = gate
    await assert.rejects(call(body()))
  }
  env.H_SEGMENTED_DOCUMENT_UIDS = 'other,reader.two'
  for (const changes of [{ kind: 'owner' }, { engine: 'kimi' }, { sandbox: null }, { uid: 'owner' },
    { sandbox: { ...config.sandbox, uid: 'other' } }, { sandbox: { ...config.sandbox, runtime: 'native' } }]) {
    await assert.rejects(make({ ...config, ...changes })(body(resume)))
  }
  assert.equal(state.syncs, 0)
  assert.equal(state.legacy, 1)
})

const actualYearPrompt = '2020年到2025年的文档和项目，你去读一下文档摘要，要把大致内容描述给写进去'
const otherCreator = 'ou_ponmlkjihgfedcba'

test('订阅全量只扩展租户名单，不代替本人、运行时和实时订阅校验', async t => {
  const { env, call, make, state, config } = await fixture(t)
  const policy = '@bound-subscriptions'
  const ctx = { uid, kind: 'user', engine: 'grok' }
  assert.equal(documentInventoryEligible({ ...ctx, uid: 'new.reader' }, policy, 'all'), true)
  for (const disabled of ['', 'other.reader']) assert.equal(documentInventoryEligible(ctx, policy, disabled), false)
  for (const changes of [{ uid: 'owner' }, { uid: '*' }, { kind: 'owner' }, { endpointMode: true }, { engine: 'kimi' }]) {
    assert.equal(documentInventoryEligible({ ...ctx, ...changes }, policy, 'all'), false)
  }
  for (const invalid of ['', 'all', '*', policy + ',' + uid]) {
    env.H_SEGMENTED_DOCUMENT_UIDS = invalid
    await assert.rejects(call(), /document_route_disabled/)
  }
  env.H_SEGMENTED_DOCUMENT_UIDS = policy
  for (const changes of [{ kind: 'owner' }, { engine: 'kimi' }, { sandbox: { ...config.sandbox, runtime: 'native' } }]) {
    await assert.rejects(make({ ...config, ...changes })(body()), /document_route_unsupported/)
  }
  env.H_GROK_SUBSCRIPTION_LOGIN_UIDS = ''
  await assert.rejects(call(), /document_subscription_disabled/)
  env.H_GROK_SUBSCRIPTION_LOGIN_UIDS = 'all'
  await assert.rejects(call(body(request, { senderOpenId: otherCreator })), /请求人不是当前租户已绑定/)
  assert.equal(state.syncs, 0)
  const device = state.cred
  state.cred = { ...device, xaiMode: 'endpoint' }
  await assert.rejects(call(), /不是 BYOS device/)
  assert.equal(state.batches.length, 0)
  state.cred = device
  assert.match(await call(), /参考号：om_original/)
  assert.equal(state.batches.length, items.length)
})

test('新 UID 不改名单：未绑定不运行，绑定后可运行，撤权后即使旧令牌未过期也不能续跑', async t => {
  const { config, make, env, state } = await fixture(t)
  const newUid = 'fresh.reader'
  const run = make({ ...config, uid: newUid, sandbox: { ...config.sandbox, uid: newUid } })
  env.H_SEGMENTED_DOCUMENT_UIDS = '@bound-subscriptions'
  env.H_GROK_SUBSCRIPTION_LOGIN_UIDS = 'all'
  const device = state.cred
  state.cred = { ok: false, error: 'no_xai_binding' }
  await assert.rejects(run(), /无法取得当前订阅绑定/)
  assert.equal(state.batches.length, 0)
  state.cred = device
  assert.match(await run(), /参考号：om_original/)
  assert.equal(state.batches.length, items.length)
  for (const [flag, reason] of [[true, /请先重新绑定/], [null, /无法确认.*绑定状态/], [undefined, /无法确认.*绑定状态/]]) {
    state.cred = { ...device, xaiNeedRebind: flag }
    await assert.rejects(run(body(resume)), reason)
  }
  assert.equal(state.batches.length, items.length)
  assert.equal(state.legacy, 0)
})

test('显式摘要与继续：仅允许注册绑定的本人；拦截时不取订阅、不写检查点', async t => {
  const { call, state, config, make, file } = await fixture(t)
  for (const text of ['/分段摘要 ' + JSON.stringify(items), '/继续分段 om_original']) {
    assert.equal(parse(text, { eligible: false }).kind, 'invalid')
    assert.equal(parse(text, { senderOpenId: '' }).kind, 'invalid')
  }
  for (const document of [request, resume]) {
    for (const senderOpenId of ['', otherCreator]) {
      await assert.rejects(call(body(document, { senderOpenId, boundOpenId: senderOpenId })), /请求人不是当前租户已绑定/)
    }
    await assert.rejects(make({ ...config, boundOpenId: undefined })(body(document)), /请求人不是当前租户已绑定/)
  }
  assert.equal(state.syncs, 0)
  assert.equal(state.legacy, 0)
  await assert.rejects(fs.access(file), { code: 'ENOENT' })
  assert.match(await call(body(request)), /参考号：om_original/)
  assert.match(await call(body(resume)), /参考号：om_original/)
})

test('原句、日期开头、受信扫码本人；历史/报错卡/普通问答/替别人查均不触发', async () => {
  const ctx = { uid, kind: 'user', engine: 'grok' }
  const trusted = { eligible: documentInventoryEligible(ctx, 'first,reader.two', uid), senderOpenId: creator }
  const raw = parse(actualYearPrompt, trusted)
  assert.deepEqual(raw, { kind: 'year-inventory-v1', startYear: 2020, endYear: 2025, chatType: 'p2p',
    chatId: inbound.chatId, messageId: inbound.messageId, creatorId: creator })
  for (const overrides of [{ eligible: false }, { msgType: 'post' }, { chatType: 'group' }, { senderOpenId: '' }, { senderOpenId: 'ou_short' }]) {
    assert.equal(parse(actualYearPrompt, { ...trusted, ...overrides }), null)
  }
  for (const text of ['历史消息：' + actualYearPrompt, '请改写：' + actualYearPrompt, '报错卡：' + actualYearPrompt,
    actualYearPrompt + '，替张三查询', actualYearPrompt + '，给别人查', actualYearPrompt + '\n## 粘贴正文',
    actualYearPrompt.replace('2020年到2025年', '最近几年'), actualYearPrompt.replace('2025', '2030'),
    '2020年到2025年的文档摘要是什么意思？', '2020年到2025年的项目文档摘要']) assert.equal(parse(text, trusted), null)
  for (const changes of [{ endpointMode: true }, { kind: 'owner' }, { engine: 'kimi' }, { uid: 'reader' }]) {
    assert.equal(documentInventoryEligible({ ...ctx, ...changes }, uid, 'all'), false)
  }
  const bridge = await fs.readFile(path.join(repo, 'bridge.mjs'), 'utf8')
  assert.match(bridge, /eligible: !!cred\.openId && cred\.openId === senderOpenId/)
  assert.match(bridge, /boundOpenId: cred\.openId \|\| ''/)
})

test('年度清点只交注册 spec 与本人身份；必须待确认，非本人和 options 伪造绑定均不得读取', async t => {
  const { config, make, file, state } = await fixture(t)
  const call = make({ ...config, boundOpenId: creator })
  const req = parse(actualYearPrompt, { eligible: true, senderOpenId: creator })
  const args = body(req, { senderOpenId: creator })
  let reads = 0
  state.inspectYears = async input => {
    reads++
    assert.deepEqual(Object.keys(input).sort(), ['creatorId', 'endYear', 'signal', 'spec', 'startYear'])
    assert.ok(input.spec === config.sandbox && input.signal instanceof AbortSignal)
    assert.deepEqual([input.creatorId, input.startYear, input.endYear], [creator, 2020, 2025])
    return { text: '只读清点：尚未逐篇核对。', complete: false }
  }
  await assert.rejects(call(args), { code: 'H_AWAITING_CONFIRMATION', incompleteReason: '去重/逐篇口径与写入目标待确认',
    partialOutput: '只读清点：尚未逐篇核对。' })
  await assert.rejects(call(body(req, { senderOpenId: otherCreator })))
  await assert.rejects(call(body({ ...req, creatorId: otherCreator }, { senderOpenId: otherCreator, boundOpenId: otherCreator })))
  await assert.rejects(make({ ...config, boundOpenId: '' })(args))
  await assert.rejects(make({ ...config, kind: 'owner', boundOpenId: creator })(args))
  assert.equal(reads, 1)
  assert.equal(state.batches.length, 0)
  assert.equal(state.legacy, 0)
  await assert.rejects(fs.access(file), { code: 'ENOENT' })
  state.inspectYears = async () => ({ complete: true, text: '不可信的完成' })
  await assert.rejects(call(args), { code: 'H_AWAITING_CONFIRMATION', incompleteReason: 'document_inventory_invalid' })
})

test('轮换取最新订阅；只读 fixture 不读写 auth.json；已完成缓存也不能替代新请求的有效凭据', async t => {
  const { call, state, root } = await fixture(t)
  const auth = path.join(root, 'auth.json')
  await fs.writeFile(auth, 'older-invalid-binding', { mode: 0o400 })
  const bound = []
  state.extract = ({ subscription, items }) => {
    bound.push(subscription)
    state.cred = { ...state.cred, xaiApiKey: randomUUID() }
    return rows(items)
  }
  assert.match(await call(), /\/继续分段 om_original/)
  assert.equal(new Set(bound.map(binding => binding.xaiApiKey)).size, 3)
  assert.equal(await fs.readFile(auth, 'utf8'), 'older-invalid-binding')
  const good = state.cred
  for (const changes of [{ ok: false }, { stale: true }, { xaiMode: 'endpoint' }, { xaiBaseUrl: 'custom' },
    { xaiModel: 'custom' }, { xaiExpiresAt: '2000-01-01' }]) {
    state.cred = { ...good, ...changes }
    await assert.rejects(call(body(resume)), { code: 'H_AWAITING_CONFIRMATION' })
  }
  assert.equal(state.batches.length, 3)
  assert.equal(state.legacy, 0)
})

test('只暴露受控提取错误，不把验证失败、超时、进程退出和未知原文混作成功', async t => {
  const { call, state } = await fixture(t)
  for (const reason of ['document_batch_invalid_json', 'document_batch_coverage', 'document_batch_unverified_evidence',
    'document_batch_timeout', 'document_batch_exit_42', 'document_batch_cancelled', 'private raw response']) {
    state.extract = () => { throw new Error(reason) }
    const expected = reason === 'private raw response' ? 'document_batch_backend_error' : reason
    await assert.rejects(call(), error => error.code === 'H_AWAITING_CONFIRMATION' &&
      error.incompleteReason === expected && !error.message.includes('private raw') && error.message.includes('om_original'))
  }
  assert.equal(state.legacy, 0)
})

test('显式续跑只接原单聊原租户的只读任务；移出名单、跨租户、未知和在途外部写均不降级', async t => {
  const { call, state, make, config, env, file } = await fixture(t)
  state.extract = ({ items: batch }) => {
    if (batch[0].id === 'i1') throw new Error('document_batch_timeout')
    return rows(batch)
  }
  await assert.rejects(call(), /document_batch_timeout/)
  env.H_SEGMENTED_DOCUMENT_UIDS = ''
  await assert.rejects(call(body(resume)))
  env.H_SEGMENTED_DOCUMENT_UIDS = 'other,reader.two'
  env.H_GROK_SUBSCRIPTION_LOGIN_UIDS = 'all'
  const other = make({ ...config, uid: 'other', sandbox: { ...config.sandbox, uid: 'other' } })
  await assert.rejects(other(body(resume)), /没有本单聊/)
  await assert.rejects(call(body({ ...resume, chatId: 'oc_other' })), /没有本单聊/)
  await assert.rejects(call(body({ ...resume, reference: 'unknown' })), /没有本单聊/)
  state.extract = ({ items: batch }) => rows(batch)
  assert.match(await call(body(resume)), /参考号：om_original/)
  assert.deepEqual(state.batches.flat(), ['i0', 'i1', 'i1', 'i2'])
  const store = await createStageCheckpointStore({ file })
  t.after(() => store.close())
  const effect = { ...identity, taskId: 'segmented-document:v2:external' }
  let lease = store.acquire({ ...effect, items: [items[0]], effectKey: 'publish', allowlist: [effect] }).lease
  lease = store.saveBatch(lease, 0, rows([items[0]]))
  store.release(store.prepareEffect(lease).lease)
  await assert.rejects(call(body({ ...resume, reference: 'external' })), /input_conflict/)
  assert.equal(store.inspect(effect).pendingEffect, true)
  assert.equal(state.legacy, 0)
})

test('验收 v2 不沿用 v1 结果；三种审核拒绝均为 partial，只保留先前已审核批次', async t => {
  const { call, file, state, env } = await fixture(t)
  const store = await createStageCheckpointStore({ file })
  t.after(() => store.close())
  const old = { ...identity, taskId: 'segmented-document:old' }
  let lease = store.acquire({ ...old, allowlist: [old], items: [items[0]] }).lease
  lease = store.saveBatch(lease, 0, rows([items[0]]))
  store.finish(lease)
  await assert.rejects(call(body({ ...resume, reference: 'old' })), /旧版任务/)
  await assert.rejects(call(body({ ...request, messageId: 'old' })), /旧版任务/)
  assert.equal(state.batches.length, 0)
  for (const reason of ['document_batch_audit_invalid', 'document_batch_insufficient_source', 'document_batch_unsupported_claim']) {
    state.extract = ({ items: batch }) => {
      if (batch[0].id === 'i1') throw new Error(reason)
      return rows(batch)
    }
    await assert.rejects(call(), error => error.code === 'GROK_PARTIAL' && error.incompleteReason === reason &&
      error.status === 'partial' && error.partialOutput.includes('已验证 1 批'))
    assert.equal(store.inspect(identity).verifiedItems, 1)
    assert.equal(store.inspect(identity).phase, 'open')
  }
  env.H_SEGMENTED_DOCUMENT_UIDS = ''
  await assert.rejects(call(body(resume)), { code: 'H_AWAITING_CONFIRMATION', incompleteReason: 'document_route_disabled' })
})

test('真实 SQLite + 可控时钟：三批各用 140 秒，210 秒租约在每批 CAS 提交后续期', async t => {
  const { call, file, state } = await fixture(t)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const observed = []
  state.extract = ({ items: batch, timeoutMs }) => {
    const db = new DatabaseSync(file)
    const { state: blob, version } = db.prepare('SELECT state,version FROM pilot_tasks_v1').get()
    db.close()
    const { expires } = JSON.parse(blob)
    observed.push([version, expires - Date.now(), timeoutMs])
    t.mock.timers.tick(140000)
    return rows(batch)
  }
  assert.match(await call(), /原文证据/)
  assert.deepEqual(observed, [[1,210000,150000], [2,210000,150000], [3,210000,150000]])
})

test('抽取中跨过 61 秒：第二连接仍抢不到租约，已提交批次的旧修订不能取消任务', async t => {
  const { call, file, state } = await fixture(t)
  const second = await createStageCheckpointStore({ file })
  t.after(() => second.close())
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let previous
  state.extract = ({ items: batch }) => {
    const before = second.inspect(identity)
    if (previous) assert.throws(() => second.cancel({ ...identity, ...previous }), { code: 'stale' })
    previous = before
    t.mock.timers.tick(61000)
    assert.equal(second.acquire({ ...identity, allowlist: [identity] }).status, 'busy')
    return rows(batch)
  }
  assert.match(await call(), /原文证据/)
  assert.equal(second.inspect(identity).verifiedBatches, 3)
})

test('真实注册 worker / Unix RPC：调度 hold 不提前读；旋转绑定只传给只读 extractor，IPC 停止可取消整项', async t => {
  const { root, file, config, state, call } = await fixture(t)
  const tempLib = path.join(root, 'lib')
  await fs.mkdir(tempLib)
  for (const name of await fs.readdir(path.join(repo, 'lib'))) {
    if (name === 'document-batch-extractor.mjs') continue
    const src = path.join(repo, 'lib', name)
    const dest = path.join(tempLib, name)
    if (name === 'segmented-document-route.mjs') await fs.copyFile(src, dest)
    else await fs.symlink(src, dest)
  }
  await fs.writeFile(path.join(tempLib, 'document-batch-extractor.mjs'), `
    export async function extractDocumentBatch({ items, signal, subscription }) {
      if (subscription.xaiApiKey !== process.env.TEST_CURRENT_BINDING) throw new Error('fixture binding mismatch')
      if (items[0].id === 'wait') {
        process.send('waiting')
        await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('document_batch_cancelled')), {once: true}))
      }
      return items.map(({id, text}) => ({ id, value: 'fixture', evidence: text }))
    }`)
  const entry = path.join(root, 'runner-worker.mjs')
  await fs.copyFile(path.join(repo, 'runner-worker.mjs'), entry)
  const socketPath = path.join(root, 'runner.sock')
  let reads = 0
  const control = createServer((req, res) => {
    reads++
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ ok: req.url === '/internal/creds/' + uid, xaiNeedRebind: false, xai: {
      mode: 'device', access: state.cred.xaiApiKey, expires_at: state.cred.xaiExpiresAt,
    } }))
  })
  await new Promise(resolve => control.listen(0, '127.0.0.1', resolve))
  const proc = fork(entry, [], { cwd: root, stdio: ['ignore','ignore','ignore','ipc'], execArgv: [],
    env: { HOME: root, PATH: process.env.PATH, H_ENV_HOT_RELOAD: '0', H_CONTROL_TOKEN: randomUUID(),
      H_CONTROL_URL: 'http://127.0.0.1:' + control.address().port, H_CONTROL_PROXY_FALLBACK: '0',
      H_SEGMENTED_DOCUMENT_UIDS: 'other,' + uid, H_GROK_SUBSCRIPTION_LOGIN_UIDS: uid,
      TEST_CURRENT_BINDING: state.cred.xaiApiKey, H_SQLITE_STATE_FILE: file, H_RUNNER_WORKER_SOCKET: socketPath } })
  const client = createRunnerWorkerClient({ socketPath })
  t.after(async () => {
    await client.close()
    if (proc.exitCode === null && !proc.signalCode) { const done = once(proc, 'exit'); proc.kill('SIGKILL'); await done }
    await new Promise(resolve => control.close(resolve))
  })
  for (let tries = 0; tries < 250 && !await fs.stat(socketPath).catch(() => null); tries++) await delay(20)
  await client.registerApp('fixture', config)
  const remote = client.forApp('fixture')
  let release, observedHold
  const hold = new Promise(resolve => { release = resolve })
  const entered = new Promise(resolve => { observedHold = resolve })
  const rpc = createRunnerRpc({ root: path.join(root, 'rpc'), worker: remote,
    dispatchHold: { waitForRelease: () => { observedHold(); return hold } } })
  const args = body(request, { runnerTaskId: 'job1' })
  const first = rpc.call('fixture', { requestId: 'req1', taskId: 'job1', method: 'runText',
    args: { prompt: DOCUMENT_PROMPT, options: { replayable: false } } }, { volatileArgs: args })
  await entered
  assert.equal(reads, 0)
  release()
  assert.match(await first, /参考号：om_original/)
  assert.equal(reads, 3)
  const pausing = { ...request, messageId: 'om_stop', items: [{ ...items[0], id: 'wait' }] }
  const started = once(proc, 'message', { signal: AbortSignal.timeout(5000) })
  const active = remote.execute('runText', body(pausing, { runnerTaskId: 'stop-this' }))
  const rejection = assert.rejects(active, /stopped by user: document_batch_cancelled/)
  assert.deepEqual((await started).slice(0, 1), ['waiting'])
  assert.equal((await remote.execute('cancel', { taskId: 'stop-this' })).ok, true)
  await rejection
  await assert.rejects(remote.execute('runText', body({ ...resume, reference: 'om_stop' })), /cancelled/)

  const original = { ...request, messageId: 'om_crash', items: [items[0], pausing.items[0], items[2]] }
  const progress = []
  const secondBatch = once(proc, 'message', { signal: AbortSignal.timeout(5000) })
  const crash = remote.execute('runText', body(original, { runnerTaskId: 'crash-task', onProgress: text => progress.push(text) }))
  const lost = assert.rejects(crash)
  await secondBatch
  const exited = once(proc, 'exit')
  proc.kill('SIGKILL')
  await exited
  await lost
  assert.ok(progress.some(text => text.includes('/继续分段 om_crash')))
  const command = body(parse('/继续分段 om_crash', { messageId: 'om_resume' }))
  await assert.rejects(call(command), /busy/)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 211000 })
  assert.match(await call(command), /参考号：om_crash/)
  assert.deepEqual(state.batches.flat(), ['wait', 'i2'])
})
