import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { classifyFollowUp, createDurableFollowUpQueue } from '../lib/durable-follow-up.mjs'
import { createSqliteEventStore } from '../lib/sqlite-event-store.mjs'
import { quotePilotEnabled, resolveDmQuote, isQuoteSession } from '../lib/dm-quote-task.mjs'
import { SessionMapStore } from '../lib/session-map.mjs'
import { createDeliveryOutbox } from '../lib/delivery-outbox.mjs'

const quoteMsg = { chat_type: 'p2p', chat_id: 'chat', parent_id: 'om_A', root_id: 'om_B', message_id: 'om_in', message_type: 'text' }
const quoteArgs = {
  enabled: true, message: quoteMsg, senderType: 'user', senderOpenId: 'self', boundOpenId: 'self', appId: 'cli_test',
  instruction: '提取第二项', getMessage: async parent => ({ message_id: parent, chat_id: 'chat', sender: { id: 'cli_test', sender_type: 'app' }, msg_type: 'interactive' }),
}

test('引用灰度仅一对 uid/app，禁止模糊或全量，非灰度与群聊不读记录', async () => {
  const ctx = { kind: 'user', uid: 'demo', engine: 'grok' }
  assert.equal(quotePilotEnabled(ctx, 'cli_test', 'demo:cli_test'), true)
  for (const setting of ['', '*', 'all', 'demo', 'demo:cli_test,other:cli_next', 'other:cli_test', 'demo:cli_other'])
    assert.equal(quotePilotEnabled(ctx, 'cli_test', setting), false)
  assert.equal(quotePilotEnabled({ ...ctx, kind: 'owner' }, 'cli_test', 'demo:cli_test'), false)
  let calls = 0
  for (const overrides of [{ enabled: false }, { message: { ...quoteMsg, chat_type: 'group' } }, { message: { ...quoteMsg, parent_id: '', root_id: '' } }])
    assert.equal(await resolveDmQuote({ ...quoteArgs, getMessage: () => calls++, ...overrides }), null)
  for (const overrides of [{ senderOpenId: 'other' }, { message: { ...quoteMsg, parent_id: '' } }, { instruction: '/new' }])
    assert.ok((await resolveDmQuote({ ...quoteArgs, getMessage: () => calls++, ...overrides })).stop)
  assert.equal(calls, 0)
})

test('引用 A 在 B 之后仍从真实队列与送达账取 A；引用续跑用结构化检查点而非卡片正文', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-quote-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const queue = createDurableFollowUpQueue({ root: path.join(root,'queue') })
  const outbox = createDeliveryOutbox({ root: path.join(root,'out') })
  for (const id of ['A','B']) {
    await queue.enqueue('app:user', { requestId: id, taskId: id, prompt: '要求'+id, receiveId: 'chat', documentReference: 'om_src'+id })
    await outbox.enqueue('app:user', { deliveryId: id, taskId: id, receiveId: 'chat', payload: { body: '结果'+id+' 参考号：om_fake' }, terminalEvent: { type: id === 'A' ? 'task_partial' : 'task_completed' } })
    await outbox.ack('app:user', id, 'om_'+id)
  }
  const run = extra => resolveDmQuote({ ...quoteArgs, deliveries: () => outbox.list('app:user'), getRequest: id => queue.getRequest('app:user',id), ...extra })
  const quote = await run({})
  assert.equal(quote.taskId, 'A'); assert.match(quote.history,/要求A/); assert.match(quote.history,/结果A/); assert.doesNotMatch(quote.history,/要求B|结果B/)
  assert.equal((await run({ instruction:'从断点继续' })).resumeReference,'om_srcA')
  assert.match((await run({ instruction:'从断点继续', message:{ ...quoteMsg,parent_id:'om_B' } })).stop,/未重跑/)
  const map = new SessionMapStore(path.join(root,'map.json'))
  await map.setEntry('chat:/cwd', { sessionId:'legacy-B' })
  const key='feishu:dm:self:quote:'+quote.sessionSuffix
  assert.equal(isQuoteSession(key),true)
  assert.equal((await map.resolveEntry({ sessionKey:key,chatId:'chat',cwd:'/cwd' })).entry,null)
  assert.equal((await map.resolveEntry({ sessionKey:'feishu:dm:self',chatId:'chat',cwd:'/cwd' })).entry.sessionId,'legacy-B')
})

test('不可读、撤回、跨会话和非本 Bot 均不取私有任务；未知文字只取正文，未知卡不冒充任务', async () => {
  const original=await quoteArgs.getMessage('om_A')
  let lookups=0
  for (const source of [null,{ ...original,deleted:true },{ ...original,chat_id:'other' },{ ...original,sender:{ id:'another',sender_type:'app' } }]) {
    assert.ok((await resolveDmQuote({ ...quoteArgs,getMessage:async()=>source,deliveries:()=>{lookups++;return []} })).stop)
  }
  assert.equal(lookups,0)
  const run=extra=>resolveDmQuote({ ...quoteArgs,deliveries:async()=>[],...extra })
  assert.match((await run({})).stop,/没有已送达/)
  assert.match((await run({getMessage:async()=>{throw Error('unavailable')}})).stop,/暂时无法/)
  const plain=await run({getMessage:async()=>({...original,msg_type:'text',body:{content:'{"text":"旧文字"}'}})})
  assert.equal(plain.taskId,null); assert.match(plain.history,/旧文字/); assert.match(plain.label,/没有任务记录/)
})

test('follow-up 分类只在有活动任务时识别继续与改方向', () => {
  assert.deepEqual(classifyFollowUp('继续把测试跑完', { activeTaskId: 't1' }), { kind: 'follow_up', parentTaskId: 't1' })
  assert.deepEqual(classifyFollowUp('改成只输出表格', { backgroundTaskId: 't2' }), { kind: 'steer', parentTaskId: 't2' })
  assert.deepEqual(classifyFollowUp('继续把测试跑完'), { kind: 'new_task', parentTaskId: null })
})

test('durable follow-up SQLite 主存 + JSONL 回滚镜像，重启可恢复 pending', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-follow-up-'))
  const store = await createSqliteEventStore({ file: path.join(root, 'state.sqlite'), required: true })
  const queue = createDurableFollowUpQueue({ root: path.join(root, 'queue'), eventStore: store })
  await Promise.all(Array.from({ length: 20 }, (_, index) => queue.enqueue('app:user', {
    requestId: `r-${index}`,
    taskId: `t-${index}`,
    prompt: `任务 ${index}`,
    kind: index % 2 ? 'follow_up' : 'new_task',
  })))
  await queue.markApplied('app:user', 'r-1', 'runner-1')
  await queue.ack('app:user', 'r-1')
  await queue.markApplied('app:user', 'r-2', 'runner-2')
  const restarted = createDurableFollowUpQueue({ root: path.join(root, 'queue'), eventStore: store })
  assert.equal((await restarted.pending('app:user')).length, 18)
  const state = await restarted.inspect('app:user')
  assert.equal(state.applied, 1)
  assert.equal(state.appliedRecords[0].runnerTaskId, 'runner-2')
  const mirror = await fs.readFile(queue.fileOf('app:user'), 'utf8')
  assert.match(mirror, /follow_up_enqueued/)
  assert.doesNotMatch(path.basename(queue.fileOf('app:user')), /app|user/)
  store.close()
})

test('durable follow-up 重复 requestId 幂等且不接受空任务', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-follow-up-idem-'))
  const queue = createDurableFollowUpQueue({ root })
  const first = await queue.enqueue('scope', { requestId: 'same', taskId: 'task', prompt: '原任务' })
  const second = await queue.enqueue('scope', { requestId: 'same', taskId: 'task', prompt: '重复任务' })
  assert.equal(first.prompt, '原任务')
  assert.equal(second.prompt, '原任务')
  await assert.rejects(() => queue.enqueue('scope', { requestId: 'bad', taskId: '', prompt: '' }))
})
