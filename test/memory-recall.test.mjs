/**
 * 服务端确定性召回注入（2026-09-06）。
 *
 * 判据先过负锚：门关着不注入；owner 不注入；群聊默认不注入；无命中不产生块；
 * 检索超时/异常不阻断（返回空串）；short/full 的条数与字数双上限；历史里已有的不重复注入；
 * 块必须带机器标记与「不要主动复述」。
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RECALL_HEADER,
  RECALL_FOOTER,
  recallConfig,
  shouldRecall,
  buildRecallQuery,
  lastUserLine,
  selectRecallItems,
  renderRecallBlock,
  fetchRecallHits,
  recallForTask,
} from '../lib/memory-recall.mjs'

const ENV_ALL = { H_MEMORY_RECALL_INJECT_UIDS: 'all' }

test('配置默认值 = 拍板值：short 2/300，full 5/1200，群聊关，超时 800ms', () => {
  const c = recallConfig({})
  assert.equal(c.gate.mode, 'off')
  assert.equal(c.allowGroup, false)
  assert.deepEqual(c.short, { maxItems: 2, maxChars: 300 })
  assert.deepEqual(c.full, { maxItems: 5, maxChars: 1200 })
  assert.equal(c.timeoutMs, 800)
  const c2 = recallConfig({ H_MEMORY_RECALL_MAX_CHARS_FULL: '2000', H_MEMORY_RECALL_INJECT_GROUP: '1' })
  assert.equal(c2.full.maxChars, 2000)
  assert.equal(c2.allowGroup, true)
})

test('shouldRecall：门关/owner/群聊三个负锚，私聊沙箱命中灰度才放行', () => {
  assert.equal(shouldRecall({ uid: 'u-a', kind: 'user', chatType: 'p2p' }, recallConfig({})).reason, 'gate')
  assert.equal(shouldRecall({ uid: 'u-a', kind: 'owner', chatType: 'p2p' }, recallConfig(ENV_ALL)).reason, 'not-sandbox')
  assert.equal(shouldRecall({ uid: 'u-a', kind: 'user', chatType: 'group' }, recallConfig(ENV_ALL)).reason, 'group')
  assert.equal(shouldRecall({ uid: 'u-a', kind: 'user', chatType: 'p2p' }, recallConfig(ENV_ALL)).ok, true)
  assert.equal(shouldRecall({ uid: 'u-a', kind: 'user', chatType: 'group' }, recallConfig({ ...ENV_ALL, H_MEMORY_RECALL_INJECT_GROUP: '1' })).ok, true)
  const listed = recallConfig({ H_MEMORY_RECALL_INJECT_UIDS: 'u-a,u-b' })
  assert.equal(shouldRecall({ uid: 'u-b', kind: 'user', chatType: 'p2p' }, listed).ok, true)
  assert.equal(shouldRecall({ uid: 'u-z', kind: 'user', chatType: 'p2p' }, listed).reason, 'gate')
})

test('buildRecallQuery：去 @ 与 URL；太短拼上一条用户消息；上限 200 字', () => {
  assert.equal(buildRecallQuery({ text: '@小助手 帮我看看 https://x.y/z 这个表的进度' }), '帮我看看 这个表的进度')
  assert.equal(buildRecallQuery({ text: '<at user_id="ou_1">张三</at> 周报怎么写' }), '周报怎么写')
  assert.equal(buildRecallQuery({ text: '继续', previousUserText: '把上周的会议纪要整理成文档' }), '把上周的会议纪要整理成文档 继续')
  assert.equal(buildRecallQuery({ text: '继续' }), '继续', '没有上一条就只能用原话')
  assert.equal(buildRecallQuery({ text: '这句话足够长不需要拼接上一条消息了吧' , previousUserText: '别拼我' }), '这句话足够长不需要拼接上一条消息了吧')
  assert.equal(buildRecallQuery({ text: 'x'.repeat(500) }).length, 200)
})

test('lastUserLine：从历史文本取最后一条用户消息（忽略 assistant/system）', () => {
  const h = '[user:ou_abc] 第一条\n[assistant] 回复\n[user] 第二条\n[assistant] 又回复\n[system] 【会话分叉】x'
  assert.equal(lastUserLine(h), '第二条')
  assert.equal(lastUserLine(''), '')
  assert.equal(lastUserLine('[assistant] 只有助手'), '')
})

const HITS = [
  { id: 'a', path: 'p/a.md', title: '周报口径', snippet: '周报只发给直属上级，抄送产品线负责人', rank: -0.03 },
  { id: 'b', path: 'p/b.md', title: '会议室偏好', snippet: '线下会优先订 5 楼会议室，没有再看 2 楼', rank: -0.02 },
  { id: 'c', path: 'p/c.md', title: '重复的', snippet: '周报只发给直属上级，抄送产品线负责人', rank: -0.01 },
  { id: 'd', path: 'p/d.md', title: '长的', snippet: '很长'.repeat(300), rank: -0.005 },
  { id: 'e', path: 'p/e.md', title: '', snippet: '', rank: 0 },
]

test('selectRecallItems：去重（同文）、剔空、条数上限、摘录截断', () => {
  const items = selectRecallItems(HITS, { maxItems: 3, maxChars: 5000, snippetChars: 50 })
  assert.deepEqual(items.map((i) => i.title), ['周报口径', '会议室偏好', '长的'], '同文的 c 与空的 e 都该被剔掉')
  assert.ok(items[2].snippet.length <= 51 && items[2].snippet.endsWith('…'), '超长摘录要截断并标省略')
})

test('selectRecallItems：近期历史里已有的那条不重复注入', () => {
  const hist = '[user] 周报怎么发\n[assistant] 周报只发给直属上级，抄送产品线负责人。'
  const items = selectRecallItems(HITS, { maxItems: 5, maxChars: 5000, historyText: hist })
  assert.equal(items.some((i) => i.title === '周报口径'), false, '历史里刚说过的不该再注入')
  assert.equal(items.some((i) => i.title === '会议室偏好'), true)
})

test('selectRecallItems：字数上限是硬的（300 字装不下第六条）', () => {
  // 摘录必须各不相同——否则先被「同文去重」吃掉，测的就不是字数上限了
  const many = Array.from({ length: 6 }, (_, i) => ({
    id: String(i),
    path: `p/${i}.md`,
    title: `条目${i}`,
    snippet: `第${i}条：这是一条大约五十个字的记忆摘录用来撑满预算测试字数上限是否真的生效啊啊啊啊啊啊`,
    rank: -i,
  }))
  const items = selectRecallItems(many, { maxItems: 10, maxChars: 300 })
  const total = items.reduce((n, i) => n + i.line.length + 1, 0)
  assert.ok(total <= 300 + 1, `总字数 ${total} 超过 300`)
  assert.equal(items.length, 5, `每条约 53 字，300 字只装得下 5 条，实际 ${items.length}`)
})

test('renderRecallBlock：带机器标记头尾与「不要主动复述」；无项返回空串', () => {
  assert.equal(renderRecallBlock([]), '')
  const block = renderRecallBlock(selectRecallItems(HITS.slice(0, 2), {}))
  assert.ok(block.startsWith(RECALL_HEADER))
  assert.ok(block.endsWith(RECALL_FOOTER))
  assert.match(RECALL_HEADER, /不要主动复述/)
  assert.match(RECALL_HEADER, /以用户本轮所说为准/)
  assert.match(block, /- 《周报口径》：周报只发给直属上级/)
})

test('fetchRecallHits：scopes 显式 main+_global；超时/异常/无实例都返回空不抛', async () => {
  let seen = null
  const mcp = async (creds, tool, args) => {
    seen = { creds, tool, args }
    return { hits: HITS.slice(0, 2) }
  }
  const ok = await fetchRecallHits({ uid: 'u-a', query: 'q', mcp, loadCreds: async () => ({ port: 1234, token: 't' }) })
  assert.equal(ok.hits.length, 2)
  assert.equal(seen.tool, 'memory_query')
  assert.deepEqual(seen.args.scopes.map((s) => s.project), ['main', '_global'], '不传作用域恒返回 0，必须双 scope')
  assert.equal(seen.args.limit, 8)

  const slow = await fetchRecallHits({ uid: 'u-a', query: 'q', timeoutMs: 60, mcp: () => new Promise(() => {}), loadCreds: async () => ({ port: 1, token: 't' }) })
  assert.deepEqual(slow.hits, [])
  assert.match(slow.error, /timeout/)

  const boom = await fetchRecallHits({ uid: 'u-a', query: 'q', mcp: async () => { throw new Error('ECONNREFUSED') }, loadCreds: async () => ({ port: 1, token: 't' }) })
  assert.deepEqual(boom.hits, [])
  assert.match(boom.error, /ECONNREFUSED/)

  const none = await fetchRecallHits({ uid: 'u-a', query: 'q', mcp: async () => ({ hits: HITS }), loadCreds: async () => ({ port: NaN, token: '' }) })
  assert.equal(none.error, 'no-instance')

  // MCP 文本包裹形态也能解
  const wrapped = await fetchRecallHits({ uid: 'u-a', query: 'q', mcp: async () => ({ content: [{ type: 'text', text: JSON.stringify({ hits: HITS.slice(0, 1) }) }] }), loadCreds: async () => ({ port: 1, token: 't' }) })
  assert.equal(wrapped.hits.length, 1)
})

test('recallForTask：命中 → 块；short 只 2 条；无命中 → 空串；异常 → 空串且不抛', async () => {
  const logs = []
  const log = (...a) => logs.push(a.join(' '))
  const deps = { mcp: async () => ({ hits: HITS }), loadCreds: async () => ({ port: 1, token: 't' }) }
  const full = await recallForTask({ uid: 'u-a', kind: 'user', chatType: 'p2p', text: '帮我整理一下这周的周报和会议安排', taskMode: { mode: 'full' }, env: ENV_ALL, log, deps })
  assert.equal(full.reason, 'ok')
  assert.ok(full.items >= 3 && full.text.includes(RECALL_HEADER))
  assert.ok(logs.some((l) => l.startsWith('memory recall inject uid=u-a')), '注入必须有日志行（仪表要数）')

  const short = await recallForTask({ uid: 'u-a', kind: 'user', chatType: 'p2p', text: '帮我整理一下这周的周报和会议安排', taskMode: { mode: 'short' }, env: ENV_ALL, log, deps })
  assert.ok(short.items <= 2)

  const none = await recallForTask({ uid: 'u-a', kind: 'user', chatType: 'p2p', text: '随便聊聊今天天气如何', taskMode: { mode: 'full' }, env: ENV_ALL, log, deps: { ...deps, mcp: async () => ({ hits: [] }) } })
  assert.equal(none.text, '')
  assert.equal(none.reason, 'no-hits')

  const boom = await recallForTask({ uid: 'u-a', kind: 'user', chatType: 'p2p', text: '帮我整理一下这周的周报', taskMode: { mode: 'full' }, env: ENV_ALL, log, deps: { ...deps, mcp: async () => { throw new Error('down') } } })
  assert.equal(boom.text, '')
  assert.match(boom.reason, /fetch:down/)
  assert.ok(logs.some((l) => l.startsWith('memory recall skip uid=u-a')))

  const gated = await recallForTask({ uid: 'u-a', kind: 'user', chatType: 'p2p', text: 'x', taskMode: { mode: 'full' }, env: {}, log, deps })
  assert.equal(gated.reason, 'gate')
  const group = await recallForTask({ uid: 'u-a', kind: 'user', chatType: 'group', text: 'x', taskMode: { mode: 'full' }, env: ENV_ALL, log, deps })
  assert.equal(group.reason, 'group')
})

test('recallForTask：摘录经过脱敏（可注入的 scrub 钩子 + 默认 scrubSecrets 都不放行明文密钥形态）', async () => {
  const deps = {
    mcp: async () => ({ hits: [{ id: 'k', path: 'p/k.md', title: '接口配置', snippet: '调接口时用 API_KEY=sk-live-abcdef123456 这个值', rank: -1 }] }),
    loadCreds: async () => ({ port: 1, token: 't' }),
  }
  const r = await recallForTask({ uid: 'u-a', kind: 'user', chatType: 'p2p', text: '接口配置怎么填', taskMode: { mode: 'full' }, env: ENV_ALL, deps })
  assert.equal(r.text.includes('sk-live-abcdef123456'), false, '密钥形态必须被默认 scrubSecrets 吃掉')
  const r2 = await recallForTask({ uid: 'u-a', kind: 'user', chatType: 'p2p', text: '接口配置怎么填', taskMode: { mode: 'full' }, env: ENV_ALL, deps: { ...deps, scrub: (s) => s.replace(/接口/g, '[X]') } })
  assert.ok(r2.text.includes('[X]配置'), '自定义 scrub 钩子要真的被用上')
})
