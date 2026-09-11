/**
 * 服务端确定性召回注入（2026-09-06）。
 *
 * 判据先过负锚：门关着不注入；owner 不注入；群聊默认不注入；无命中不产生块；
 * 检索超时/异常不阻断（返回空串）；short/full 的条数与字数双上限；历史里已有的不重复注入；
 * 块必须带机器标记与「不要主动复述」。
 */

import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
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
  sanitizeFtsQuery,
  recallForTask,
  hydrateHits,
  pageExcerpt,
  listProjectDirs,
  isScaffoldPage,
  queryTerms,
  rerankByLexicalOverlap,
} from '../lib/memory-recall.mjs'

const ENV_ALL = { H_MEMORY_RECALL_INJECT_UIDS: 'all' }

test('配置默认值 = 拍板值：short 2/300，full 5/1200，群聊关，超时 3500ms', () => {
  const c = recallConfig({})
  assert.equal(c.gate.mode, 'off')
  assert.equal(c.allowGroup, false)
  assert.deepEqual(c.short, { maxItems: 2, maxChars: 300 })
  assert.deepEqual(c.full, { maxItems: 5, maxChars: 1200 })
  assert.equal(c.timeoutMs, 3500)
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
  assert.equal(
    buildRecallQuery({ text: '那关于包材BOM应该怎么更新', previousUserText: 'p003 的 erp BOM应该怎么写' }),
    '那关于包材BOM应该怎么更新 p003 的 erp BOM应该怎么写',
    '追问：本句在前、上一句在后（09-06 实证：不拼上一句，向量腿 5 条里 4 条泛页）',
  )
  assert.equal(
    buildRecallQuery({ text: '本句', previousUserText: '上' .repeat(300), minChars: 1 }),
    `本句 ${'上'.repeat(100)}`,
    '上一句只截 100 字',
  )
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
  assert.equal(full.items, 2, '周报口径 + 会议室偏好；同文的 c 去重、空的 e 剔除、词面零交集的「长的」被重排丢掉')
  assert.ok(full.text.includes(RECALL_HEADER))
  assert.equal(full.text.includes('《长的》'), false, '词面零交集的页不注入')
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

// ---------- 2026-09-06 干跑后补：向量腿空壳命中的盘上补全 / <mark> 去标签 / 残档上限 ----------

test('pageExcerpt：frontmatter title > H1 > 文件名；snippet 去 frontmatter/H1/列表符/markdown 符号', () => {
  const fm = '---\ntitle: "每日工时催报"\ntags:\n- a\n---\n# 标题行\n\n- 每天 **18:30** 提醒填工时\n'
  const a = pageExcerpt(fm, 'preferences/timesheet-daily-remind.md')
  assert.equal(a.title, '每日工时催报')
  assert.ok(a.snippet.startsWith('每天 18:30 提醒填工时'), a.snippet)
  const b = pageExcerpt('# 只有 H1\n正文', 'x/y.md')
  assert.equal(b.title, '只有 H1')
  assert.equal(b.snippet, '正文')
  const c = pageExcerpt('---\ntier: episodic\n---\n没有标题的正文', 'notes/daily-timesheet-1830.md')
  assert.equal(c.title, 'daily-timesheet-1830')
  assert.equal(c.snippet, '没有标题的正文')
})

test('hydrateHits：空壳命中按 main→_global 顺序从盘上补；残档不补；带摘录的不动；输入不改；.. 拒绝', async () => {
  const files = {
    '/m/preferences/a.md': '# 主项目 A\n内容 A',
    '/g/preferences/a.md': '# 全局 A\n内容 G',
    '/g/preferences/b.md': '---\ntitle: 全局 B\n---\n内容 B',
  }
  const readFile = async (p) => {
    if (p in files) return files[p]
    throw new Error('ENOENT')
  }
  const projectDirs = [{ dir: '/m', project: 'main' }, { dir: '/g', project: '_global' }]
  const hits = [
    { id: '1', path: 'preferences/a.md', title: '', snippet: '', rank: -0.016 },
    { id: '2', path: 'preferences/b.md', title: '', snippet: '', rank: -0.016 },
    { id: '3', path: 'grok/workspace-x/sessions/2026-09-01-foo.md', title: '', snippet: '', rank: -0.016 },
    { id: '4', path: 'notes/c.md', title: '有摘录', snippet: '原样保留', rank: -0.03 },
    { id: '5', path: '../../etc/passwd', title: '', snippet: '', rank: -0.01 },
    { id: '6', path: 'notes/missing.md', title: '', snippet: '', rank: -0.01 },
  ]
  const out = await hydrateHits(hits, { uid: 'u-a', readFile, projectDirs })
  assert.equal(out[0].title, '主项目 A')
  assert.equal(out[0].snippet, '内容 A')
  assert.equal(out[0].hydrated, true)
  assert.equal(out[1].title, '全局 B')
  assert.equal(out[1].snippet, '内容 B')
  assert.equal(out[2].title, '')
  assert.equal(out[2].hydrated, undefined)
  assert.equal(out[3].snippet, '原样保留')
  assert.equal(out[3].hydrated, undefined)
  assert.equal(out[4].title, '')
  assert.equal(out[5].title, '')
  assert.equal(hits[0].title, '', '不得原地改输入')
  assert.notEqual(out, hits)
})

test('listProjectDirs：按 _meta.md 的 project 排 main→_global→其它，缺 _meta 排最后；不存在的 uid 给 []', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-recall-dirs-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const ws = path.join(root, 'u-a', 'wiki', 'ws-1')
  for (const [d, name] of [['p-g', '_global'], ['p-s', 'scratch'], ['p-m', 'main'], ['p-x', null]]) {
    await fsp.mkdir(path.join(ws, d), { recursive: true })
    if (name) await fsp.writeFile(path.join(ws, d, '_meta.md'), `---\nproject: ${name}\n---\n`)
  }
  const dirs = await listProjectDirs('u-a', root)
  assert.deepEqual(dirs.map((d) => d.project), ['main', '_global', 'scratch', null])
  assert.deepEqual(await listProjectDirs('u-nope', root), [])
})

test('selectRecallItems：去掉 FTS 高亮 <mark> 等标签；会话残档最多 1 条', () => {
  const hits = [
    { id: 'a', path: 'preferences/x.md', title: '公司 <mark>MES</mark> 手册', snippet: '源目录 <mark>MES</mark> 在飞书 <b>云盘</b>', rank: -0.03 },
    { id: 's1', path: 'grok/workspace-x/sessions/2026-09-01-a.md', title: '会话 1', snippet: '残档一', rank: -0.02 },
    { id: 's2', path: 'grok/workspace-x/sessions/2026-09-02-b.md', title: '会话 2', snippet: '残档二', rank: -0.02 },
    { id: 'b', path: 'notes/y.md', title: '笔记', snippet: '正文', rank: -0.01 },
  ]
  const items = selectRecallItems(hits, { maxItems: 5, maxChars: 1200, scrub: (s) => s })
  assert.equal(items[0].line, '- 《公司 MES 手册》：源目录 MES 在飞书 云盘')
  assert.deepEqual(
    items.map((i) => i.path),
    ['preferences/x.md', 'grok/workspace-x/sessions/2026-09-01-a.md', 'notes/y.md'],
  )
})

test('recallForTask：向量腿空壳命中经盘上补全后能注入（09-06 干跑实证场景：不补则 8 条全丢）', async () => {
  const deps = {
    mcp: async () => ({
      hits: [
        { id: '1', path: 'preferences/timesheet-daily-remind.md', title: '', snippet: '', rank: -0.016 },
        { id: '2', path: 'grok/workspace-x/sessions/2026-08-31-foo.md', title: '', snippet: '', rank: -0.016 },
      ],
    }),
    loadCreds: async () => ({ port: 1, token: 't' }),
    projectDirs: [{ dir: '/m', project: 'main' }],
    readFile: async (p) => {
      if (p === '/m/preferences/timesheet-daily-remind.md') return '# 每日工时催报\n每天 18:30 提醒填工时'
      throw new Error('ENOENT')
    },
  }
  const logs = []
  const r = await recallForTask({ uid: 'u-a', kind: 'user', chatType: 'p2p', text: '我之前设置的工时日报提醒是几点', taskMode: { mode: 'full' }, env: ENV_ALL, deps, log: (...a) => logs.push(a.join(' ')) })
  assert.equal(r.reason, 'ok')
  assert.equal(r.items, 1)
  assert.ok(r.text.includes('《每日工时催报》：每天 18:30 提醒填工时'), r.text)
  assert.ok(logs.some((l) => l.startsWith('memory recall inject') && l.includes('hydrated=1')), logs.join('\n'))
})

test('isScaffoldPage：README 恒骨架；未填模板=骨架；填了真内容的种子页≠骨架；一行真偏好≠骨架；grok 英文脚手架=骨架', () => {
  assert.equal(isScaffoldPage('# 可用时间\n- 晚上 10 点后不接会议', 'preferences/availability.md'), false, '一行真偏好不是骨架')
  assert.equal(isScaffoldPage('# 常驻个人偏好\n这里存放你的长期个人偏好：作息、固定习惯、长期约束。', 'preferences/README.md'), true)
  const seeded = '---\ntier: semantic\nh_seeded: true\n---\n# 项目记忆\n\n> 这里放**只跟当前工作区有关**的信息：这个项目的背景。\n\n## 项目背景\n\n<!-- 这个项目是做什么的、当前阶段、谁在参与 -->\n\n## 已定事项\n\n<!-- 已经拍板的决定 -->\n'
  assert.equal(isScaffoldPage(seeded, 'grok/workspace-x/MEMORY.md'), true)
  const filled = seeded + '\n- 2026-09-01 拍板：周报只发直属上级，抄送产品组；理由是跨组同步改走双周会，避免信息过载。\n- 命名：接口一律 snake_case，前端组件 PascalCase。\n'
  assert.equal(isScaffoldPage(filled, 'grok/workspace-x/MEMORY.md'), false)
  const globalSeed = '---\ntier: semantic\nh_seeded: true\n---\n# 全局记忆\n\n> 这里放**不论做什么任务都该知道**的长期信息。\n\n## 关于我\n\n- 称呼：陈川\n- 部门：产品\n\n## 我的偏好\n\n<!-- 例：回复先给结论 -->\n'
  assert.equal(isScaffoldPage(globalSeed, 'grok/MEMORY.md'), true)
  assert.equal(isScaffoldPage("> This file is automatically managed by Grok's memory system.\n<!-- Add any cross-project preferences here -->\n", 'grok/MEMORY.md'), true)
  assert.equal(isScaffoldPage('', 'notes/x.md'), true)
})

test('hydrateHits + selectRecallItems：骨架页（盘上判出 / README 路径 / FTS 命中模板句）一律不注入', async () => {
  const files = {
    '/m/grok/workspace-x/MEMORY.md': '---\ntier: semantic\nh_seeded: true\n---\n# 项目记忆\n\n> 这里放**只跟当前工作区有关**的信息。\n\n## 项目背景\n\n<!-- 这个项目是做什么的 -->\n',
    '/m/notes/real.md': '# 周报口径\n周报只发给直属上级',
  }
  const readFile = async (p) => {
    if (p in files) return files[p]
    throw new Error('ENOENT')
  }
  const hits = [
    { id: '1', path: 'grok/workspace-x/MEMORY.md', title: '', snippet: '', rank: -0.016 },
    { id: '2', path: 'preferences/README.md', title: '常驻个人偏好', snippet: '这里存放你的长期个人偏好：作息、固定习惯、长期约束。', rank: -0.016 },
    { id: '3', path: 'grok/MEMORY.md', title: '全局记忆', snippet: '这里放**不论做什么任务都该知道**的长期信息。助手每次对话都会读到本文件。', rank: -0.016 },
    { id: '4', path: 'notes/real.md', title: '', snippet: '', rank: -0.016 },
  ]
  const out = await hydrateHits(hits, { uid: 'u-a', readFile, projectDirs: [{ dir: '/m', project: 'main' }] })
  assert.equal(out[0].scaffold, true)
  assert.equal(out[0].hydrated, undefined)
  assert.equal(out[3].title, '周报口径')
  const items = selectRecallItems(out, { maxItems: 5, maxChars: 1200, scrub: (s) => s })
  assert.deepEqual(items.map((i) => i.path), ['notes/real.md'])
})

test('selectRecallItems：FTS snippet 里带出来的 H1 井号被去掉', () => {
  const items = selectRecallItems(
    [{ id: 'a', path: 'preferences/mes.md', title: '公司 MES 操作手册已读过', snippet: '# 公司 MES 操作手册已读过 用户要求记住 MES 源目录', rank: -0.03 }],
    { maxItems: 5, maxChars: 1200, scrub: (s) => s },
  )
  assert.equal(items[0].line, '- 《公司 MES 操作手册已读过》：公司 MES 操作手册已读过 用户要求记住 MES 源目录')
})

test('pageExcerpt：填了真内容的种子页，摘录跳过模板说明（引用块/注释/二级标题）直取真内容', () => {
  const seededFilled =
    '---\ntier: semantic\nh_seeded: true\n---\n# 项目记忆\n\n> 这里放**只跟当前工作区有关**的信息：这个项目的背景。\n> 换到别的工作区就读不到了；要跨项目通用请写到「全局记忆」。\n\n## 项目背景\n\n<!-- 这个项目是做什么的、当前阶段、谁在参与 -->\n\n## 已定事项\n\n- 2026-09-01 拍板：周报只发直属上级，抄送产品组\n'
  const ex = pageExcerpt(seededFilled, 'grok/workspace-x/MEMORY.md')
  assert.equal(ex.title, '项目记忆')
  assert.equal(ex.snippet, '2026-09-01 拍板：周报只发直属上级，抄送产品组')
  assert.equal(isScaffoldPage(seededFilled, 'grok/workspace-x/MEMORY.md'), false)
})

test('selectRecallItems：模板句被 markdown 清洗成带空格的形态也认得出（「这里放 只跟当前工作区有关」）', () => {
  const items = selectRecallItems(
    [
      { id: 'a', path: 'grok/workspace-x/MEMORY.md', title: '项目记忆', snippet: '这里放 只跟当前工作区有关 的信息：这个项目的背景、已经定下来的事', rank: -0.016 },
      { id: 'b', path: 'notes/y.md', title: '笔记', snippet: '正文', rank: -0.01 },
    ],
    { maxItems: 5, maxChars: 1200, scrub: (s) => s },
  )
  assert.deepEqual(items.map((i) => i.path), ['notes/y.md'])
})

test('双 frontmatter 页：pageExcerpt 逐段剥净；FTS snippet 里的「--- tier: semantic ---」残片也去掉', () => {
  const twice = '---\ntier: semantic\n---\n---\ntier: semantic\n---\n# 用户个人时间偏好\n用户习惯：晚上 10 点后不接会议'
  const ex = pageExcerpt(twice, 'preferences/availability.md')
  assert.equal(ex.title, '用户个人时间偏好')
  assert.equal(ex.snippet, '用户习惯：晚上 10 点后不接会议')
  const items = selectRecallItems(
    [{ id: 'a', path: 'preferences/availability.md', title: '用户个人时间偏好', snippet: '--- tier: semantic --- --- tier: semantic --- 用户习惯：晚上 10 点后不接会议', rank: -0.03 }],
    { maxItems: 5, maxChars: 1200, scrub: (s) => s },
  )
  assert.equal(items[0].line, '- 《用户个人时间偏好》：用户习惯：晚上 10 点后不接会议')
})

// ---------- 2026-09-06 第二条真实消息后补：词面重排 ----------

test('queryTerms：中文二元组 + ASCII 词，去停用词，小写', () => {
  const t = queryTerms('那关于包材BOM应该怎么更新 p003 的 erp BOM应该怎么写')
  for (const must of ['包材', '更新', 'bom', 'p003', 'erp']) assert.ok(t.has(must), `缺 ${must}`)
  for (const stop of ['关于', '应该', '怎么']) assert.equal(t.has(stop), false, `停用词 ${stop} 不该在`)
})

const GENERIC = [
  { id: 'g1', path: 'preferences/timesheet-daily-remind.md', title: '每日工时催报', snippet: '习惯：工作日每天 18:00 前把当日工时报给助手', scoreText: '默认填法：项目 PR-KIDSHUB-001，部门「产品」，工时 8 小时', rank: -0.016 },
  { id: 'g2', path: 'preferences/availability.md', title: '用户个人时间偏好', snippet: '晚上 10 点后不接会议', rank: -0.016 },
  { id: 'g3', path: 'notes/launcher.md', title: '底层优化落点在 launcher', snippet: '冷路径 / 会话启动 / 规则注入等底层优化默认改 launcher', rank: -0.016 },
]
const RELEVANT = { id: 'r1', path: 'notes/p003-material-erp-vs-content.md', title: 'P003 物料表：ERP 口径 vs 录入信息', snippet: '用户 2026-08-30 纠正：按 ERP 硬规则改副本时，不要改要录入的业务信息', scoreText: '厂家编码与短名不可改；金蝶组织里没有的先建档；BOM 与物料模板是两套', rank: -0.016 }

test('rerankByLexicalOverlap：追问句 + 上一句 → 只剩词面有交集的 P003 页；单个常见词「产品」救不回泛页', () => {
  const q = '那关于包材BOM应该怎么更新 p003 的 erp BOM应该怎么写'
  const out = rerankByLexicalOverlap([GENERIC[0], GENERIC[1], RELEVANT, GENERIC[2]], q)
  assert.deepEqual(out.map((h) => h.id), ['r1'])
})

test('rerankByLexicalOverlap：一条都不命中 → 保持向量顺序不裁（同义改写场景）；只有 1 条候选不动', () => {
  const q = '午休时段能否安排复盘会'
  const out = rerankByLexicalOverlap([GENERIC[0], GENERIC[2]], q)
  assert.deepEqual(out.map((h) => h.id), ['g1', 'g3'])
  assert.deepEqual(rerankByLexicalOverlap([GENERIC[2]], '包材 BOM').map((h) => h.id), ['g3'])
})

test('rerankByLexicalOverlap：短查询（词面项 <6）门槛为 1；多命中排前', () => {
  const out = rerankByLexicalOverlap([GENERIC[1], RELEVANT, GENERIC[0]], 'ERP 口径')
  assert.equal(out[0].id, 'r1')
  assert.equal(out.some((h) => h.id === 'g2'), false)
})

test('recallForTask：历史里的上一句用户消息参与检索与重排 → 追问只注入 P003 页', async () => {
  const seen = []
  const deps = {
    mcp: async (_creds, _tool, args) => {
      seen.push(args.query)
      return { hits: [GENERIC[0], GENERIC[1], RELEVANT, GENERIC[2]] }
    },
    loadCreds: async () => ({ port: 1, token: 't' }),
  }
  const r = await recallForTask({
    uid: 'u-a',
    kind: 'user',
    chatType: 'p2p',
    text: '那关于包材BOM，基于我们产品说明书的状态，应该怎么更新',
    historyText: '[user 2026-09-06 14:02] p003 的 erp BOM应该怎么写\n[assistant] 先查既有约定…',
    taskMode: { mode: 'full' },
    env: ENV_ALL,
    deps,
  })
  assert.ok(seen[0].includes('p003 的 erp BOM应该怎么写'), `检索词要带上一句：${seen[0]}`)
  assert.equal(r.items, 1)
  assert.ok(r.text.includes('《P003 物料表：ERP 口径 vs 录入信息》'), r.text)
  assert.equal(r.text.includes('每日工时催报'), false)
})

test('sanitizeFtsQuery：FTS5 语法字符换空格、裸操作词转小写、中文与普通英文原样（2026-09-11 线上 11 次 syntax error）', () => {
  assert.equal(sanitizeFtsQuery('对比 A OR B（见下）'), '对比 A or B 见下', '只转操作词，普通大写字母不动')
  assert.equal(sanitizeFtsQuery('后台产品定义文档 "v1.2" 的 (状态) *'), '后台产品定义文档 v1 2 的 状态')
  assert.equal(sanitizeFtsQuery('lark-calendar: NOT ready NEAR(x)'), 'lark calendar not ready near x')
  // 负锚：没有语法字符的正常查询一个字节都不变
  assert.equal(sanitizeFtsQuery('帮我看看这个表的进度 weekly report'), '帮我看看这个表的进度 weekly report')
  // 小写 or 本来就是普通词，不能被误伤成别的
  assert.equal(sanitizeFtsQuery('or not'), 'or not')
  assert.equal(sanitizeFtsQuery('((("'), '')
})

test('fetchRecallHits：发给 memory_query 的是清洗后的查询串；清洗后为空当 no-query 不发请求', async () => {
  let seen = null
  const mcp = async (creds, tool, args) => { seen = args; return { hits: [] } }
  const creds = async () => ({ port: 1234, token: 't' })
  await fetchRecallHits({ uid: 'u-a', query: '周报 OR 月报 (草稿)', mcp, loadCreds: creds })
  assert.equal(seen.query, '周报 or 月报 草稿')
  seen = null
  const empty = await fetchRecallHits({ uid: 'u-a', query: '(((', mcp, loadCreds: creds })
  assert.equal(empty.error, 'no-query')
  assert.equal(seen, null, '空查询不能打到实例上')
})
