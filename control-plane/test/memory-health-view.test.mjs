/**
 * 记忆健康在控制面的「入库 → 渲染」两段，各锁一组不变式。
 *
 * 为什么值得写死：
 *  1. **白名单是逐字段拷贝的，新字段不加就静默丢弃**。执行面 3aae526 起就在推
 *     `health`，而 `/internal/memory-mirror` 落盘走的是 `clean` 白名单——它没有
 *     这个字段，于是生产 11 个镜像无一带 health，界面永远拿不到判据，而两边
 *     日志都正常。这类"静默截断"只能靠测试钉。
 *  2. **三态不许压成两态**。「没检查」和「检查不通过」在界面上必须能分开说；
 *     压成两态就把前者讲成了后者，正是本次要根治的那类假象。
 *  3. **不许在控制面重写判据**。判据与人话措辞的唯一真源是执行面
 *     lib/memory-health.mjs；控制面 import 不到它（部署只含 control-plane/），
 *     一旦在这边自己判就是第二份，而漂移的那份会凭空造假故障。
 *
 * 跑：node --test test/memory-health-view.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { adminPage as renderAdmin, dashboardPage as renderDash } from '../lib/html.mjs'

const SERVER = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')

// 只要能把两页渲染出来即可——本文件断言的是记忆健康那几段脚本，与用户/技能
// 数据无关，所以 fixture 保持最小（详尽版在 pages.test.mjs）。
const adminPage = renderAdmin({
  users: [{ uid: 'u1', name: '甲', appId: 'cli_1', engine: 'grok', active: true, usageCount: 5, xai: {}, kimi: {} }],
  unlinkedBots: [],
  skills: [],
  orgs: [],
})
const dashboardPage = renderDash(
  { uid: 'u1', engine: 'grok', appId: 'cli_1', xai: {}, kimi: {} },
  { mySkills: [], sharedSkills: [], memory: { totals: { pages: 7 } } },
)

/**
 * 把生产代码里的 cleanHealth 抠出来求值成真函数。
 * 刻意不复制一份到测试里——复制品测得再绿也只证明副本对。
 */
function loadCleanHealth() {
  const start = SERVER.indexOf('function cleanHealth(h) {')
  assert.notEqual(start, -1, 'server.mjs 里找不到 cleanHealth —— 改名了就同步改这里')
  const end = SERVER.indexOf('\nfunction bearerOk(', start)
  assert.ok(end > start, 'cleanHealth 的结尾锚点没找到')
  const src = SERVER.slice(start, end)
  return new Function(`${src}; return cleanHealth`)()
}
const cleanHealth = loadCleanHealth()

/** 一份"全绿"的健康结论，形状与执行面 checkMemoryHealth 的产出一致。 */
const HEALTHY = {
  uid: 'u-test',
  engine: 'xai',
  harness: 'grok',
  checkedAt: '2026-08-01T12:00:00.000Z',
  port: 49500,
  blocks: { ok: true, file: '.grok/AGENTS.md', chars: 8000, missing: [] },
  mcp: { ok: true, file: '.grok/config.toml', hasUrl: true, hasToken: true },
  service: 'ok',
  pagesAll: 87,
  pagesLatest: 7,
  retrievalProbed: false,
  vectors: { ok: true, latest: 7, covered: 7, missing: 0, allLatest: 9 },
  retrievalOk: null,
  crosscheck: true,
  ok: true,
  summary: { level: 'ok', text: '记忆系统正常，87 页（7 条最新）' },
}

test('镜像入库白名单收 health —— 漏掉它就等于执行面白推', () => {
  const clean = SERVER.slice(SERVER.indexOf("p === '/internal/memory-mirror'"), SERVER.indexOf('saveMirror(who, clean)'))
  assert.match(clean, /health: cleanHealth\(m\.health\)/, '/internal/memory-mirror 的 clean 白名单里没有 health')
})

test('健康结论原样落地：一句人话与判据来源都保住', () => {
  const out = cleanHealth(HEALTHY)
  assert.equal(out.summary.text, '记忆系统正常，87 页（7 条最新）')
  assert.equal(out.summary.level, 'ok')
  assert.equal(out.harness, 'grok', 'harness 是按引擎分派的判据名，排障要认它')
  assert.equal(out.pagesAll, 87)
  assert.equal(out.crosscheck, true)
})

test('三态不许压成两态：没检查 ≠ 检查不通过', () => {
  // retrievalOk 在镜像推送路径恒为 null（probeRetrieval:false，探活会改被检查对象）
  assert.equal(cleanHealth(HEALTHY).retrievalOk, null, 'null 被压成 false 就成了「检索坏了」')
  const unknown = cleanHealth({ ...HEALTHY, ok: undefined, crosscheck: undefined })
  assert.equal(unknown.ok, null)
  assert.equal(unknown.crosscheck, null)
  // 真 false 也必须原样保住，不能被当成"缺值"洗成 null
  assert.equal(cleanHealth({ ...HEALTHY, crosscheck: false }).crosscheck, false)
})

test('读不到的页数不许洗成 0 —— Number(null) 是 0，正是要防的那类假象', () => {
  const out = cleanHealth({ ...HEALTHY, pagesAll: undefined, pagesLatest: null })
  assert.equal(out.pagesAll, null, '「读不到页数」被显示成「0 页」= 把故障讲成了没内容')
  assert.equal(out.pagesLatest, null)
  // 真的 0 页要能说出口（"系统正常但还没攒下"正是本次要区分的一半）
  assert.equal(cleanHealth({ ...HEALTHY, pagesAll: 0, pagesLatest: 0 }).pagesAll, 0)
})

test('凭据与内部端口不出控制面', () => {
  const out = cleanHealth({ ...HEALTHY, token: 'SECRET-TOKEN-VALUE' })
  assert.equal(out.port, undefined, '内部端口号对界面零价值，不该进公网响应')
  assert.equal(out.token, undefined)
  assert.equal(out.mcp.hasToken, true, '只收「有没有 token」这个布尔')
  assert.doesNotMatch(JSON.stringify(out), /SECRET-TOKEN-VALUE/)
})

test('level 过枚举，未知一律降级 unknown（不猜）', () => {
  assert.equal(cleanHealth({ ...HEALTHY, summary: { level: 'boom', text: 'x' } }).summary.level, 'unknown')
  for (const lv of ['ok', 'warn', 'error', 'unknown']) {
    assert.equal(cleanHealth({ ...HEALTHY, summary: { level: lv, text: 'x' } }).summary.level, lv)
  }
})

test('缺失块清单带得出来 —— 界面要能说清缺哪几块', () => {
  const out = cleanHealth({
    ...HEALTHY,
    blocks: { ok: false, file: 'workspace/AGENTS.md', missing: ['h-mem', 'h-rules'] },
    summary: { level: 'error', text: '助手的记忆指令未装齐（缺 h-mem、h-rules）' },
  })
  assert.deepEqual(out.blocks.missing, ['h-mem', 'h-rules'])
  assert.equal(out.blocks.ok, false)
})

test('乱七八糟的输入不会把服务顶翻（公网入口，不可信姿态）', () => {
  assert.equal(cleanHealth(null), null)
  assert.equal(cleanHealth('nope'), null)
  assert.equal(cleanHealth(undefined), null)
  const junk = cleanHealth({ blocks: 'x', mcp: 7, vectors: [], summary: 'y', pagesAll: 'many' })
  assert.equal(junk.blocks, null)
  assert.equal(junk.mcp, null)
  assert.equal(junk.summary, null)
  assert.equal(junk.pagesAll, null)
})

test('两个界面都不再按 engine 猜「为空是预期」', () => {
  // 那个前提 2026-08-01 已被证伪：kimi 用户实例在跑、向量 100%、检索带 RRF。
  // 按引擎猜空会把「他还没攒下」和「他的记忆坏了」继续糊成一件事。
  for (const [name, page] of [
    ['adminPage', adminPage],
    ['dashboardPage', dashboardPage],
  ]) {
    assert.doesNotMatch(page, /记忆尚未接入引擎/, `${name} 还留着已证伪的按引擎猜空文案`)
  }
})

test('管理台渲染健康结论，且空镜像不再被说成「还没有记忆内容」', () => {
  assert.match(adminPage, /const H=\(m&&m\.health\)\|\|null/, '管理台没读 mirror.health')
  assert.match(adminPage, /执行面还没推来健康结论/, '拿不到 health 时要说清是没推来，不是没内容')
  assert.doesNotMatch(adminPage, /执行面尚未推送镜像——该用户还没有记忆内容/, '「没推来」被写成了「没内容」，这是猜')
})

test('用户后台：空列表按健康分流，坏了不再劝人「多聊几轮」', () => {
  assert.match(dashboardPage, /id="memHealth"/, '用户后台缺健康徽标槽位')
  assert.match(dashboardPage, /const H = \(MEM && MEM\.health\) \|\| null/)
  // 记忆功能坏掉的用户被指导去多聊，只会越聊越攒不下，还以为是自己没聊够
  assert.match(dashboardPage, /这不是「还没攒下」/)
  assert.match(dashboardPage, /还没有记忆。跟你的助手多聊几轮/, '正常的空库仍要给出鼓励文案')
})
