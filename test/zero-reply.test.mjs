/**
 * 零回复链路（2026-09-04）：网络断流归类 → 重试闸门 → 用户呈现 → owner 诊断行。
 *
 * 样本全部取自 2026-09-04 全平台 trace 普查的**真实错误文本**（8-30~9-03
 * 三个租户 14 次零回复），不是我编的形状——包括 grok 那个会骗人的噪声前缀
 * `Memory flush started.`。
 *
 * ⚠️ 每组正例都配了**期望走另一条分支的负例**：只断言「网络错被认出来」的话，
 * 一个恒真的判据也能全绿。负例才证明判据有区分力。
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { presentTaskFailure } from '../lib/task-failure.mjs'
import { isRetriableRunError, isTransientNetworkError } from '../lib/grok-session.mjs'
import { classifyFailure, FRICTION_KINDS } from '../lib/user-friction.mjs'
import { summarizeZeroReply } from '../lib/zero-reply.mjs'

/** 真机样本：8-30 高霏，noise 前缀 + reqwest 断流 + 计费 JSON 尾巴。 */
const REAL_NETWORK_ERR =
  'grok exit 1: Memory flush started.\n' +
  'Memory flush skipped: flush model call failed: request error: error sending request for url (https://api.x.ai/v1/responses).\n' +
  'Internal error: {\n  "message": "reqwest error stream: error sending request for url (https://api.x.ai/v1/responses)",\n  "promptUsage": {\n    "inputTokens": 323509\n  }\n}'

test('classifyFailure：真机网络断流归 network', () => {
  assert.equal(classifyFailure(REAL_NETWORK_ERR), 'network')
  assert.equal(classifyFailure('request error: error sending request for url (https://api.x.ai/v1/responses)'), 'network')
})

test('classifyFailure：新类只从 task_error 分流，不抢既有四类', () => {
  // 这四条是存量断言的口径，network 上线后必须逐字不变。
  assert.equal(classifyFailure('Error: max turns exceeded'), 'max_turns')
  assert.equal(classifyFailure('request timeout after 600s'), 'timeout')
  assert.equal(classifyFailure('stopped by user'), 'stopped')
  // 负向锚：裸 errno 是 task_error 的既有行为。收进 network 会悄悄改掉
  // 存量摩擦统计口径——这条红了说明正则放太宽。
  assert.equal(classifyFailure('ECONNRESET'), 'task_error')
  assert.equal(classifyFailure('socket hang up'), 'task_error')
  assert.equal(classifyFailure(''), 'task_error')
})

test('FRICTION_KINDS 白名单必须含 network，否则记账时被静默改写成 task_error', () => {
  // appendUserFriction 用 FRICTION_KINDS.includes(kind) 做白名单，
  // 漏加的话 network 会被 else 分支吞回 task_error，全链零报错。
  assert.equal(FRICTION_KINDS.includes('network'), true)
})

test('isTransientNetworkError / isRetriableRunError：断流可重试，语义错不重试', () => {
  assert.equal(isTransientNetworkError(REAL_NETWORK_ERR), true)
  assert.equal(isRetriableRunError(REAL_NETWORK_ERR), true)
  assert.equal(isRetriableRunError(new Error('grok timeout after 900000ms')), true)
  assert.equal(isRetriableRunError({ isMaxTurns: true }), true)

  // 负向锚：会话冲突/额度/用户停 一律不该进重试闸门。
  // 尤其 already-in-use——它是**上一次失败的残留**，重试只会撞得更死。
  assert.equal(isTransientNetworkError('Session ID 5c51 is already in use'), false)
  assert.equal(isRetriableRunError('Session ID 5c51 is already in use'), false)
  assert.equal(isRetriableRunError('stopped by user'), false)
  assert.equal(isRetriableRunError('403 personal-team-blocked:spending-limit'), false)
})

test('presentTaskFailure：网络断流给人话，且不把原始噪声透给用户', () => {
  const r = presentTaskFailure(REAL_NETWORK_ERR)
  assert.equal(r.kind, 'network')
  // 用户不该看到这些技术噪声
  for (const leak of ['reqwest', 'Memory flush', 'api.x.ai', 'exit 1', 'promptUsage']) {
    assert.equal(r.body.includes(leak), false, `用户文案泄漏了技术噪声：${leak}`)
  }
  assert.match(r.body, /再发一次|拆成/)
  // 断流前的中间产出要留给用户——常常已经跑了十几分钟
  assert.equal(r.includePartial, true)
})

test('presentTaskFailure：既有分类不被 network 抢走（含 8-12 杨平那次额度耗尽）', () => {
  assert.equal(presentTaskFailure('403 personal-team-blocked:spending-limit').kind, 'provider_quota')
  assert.equal(presentTaskFailure('Session ID 5c51 is already in use').kind, 'session_conflict')
  // 负向锚：认不出来的错误必须仍落 generic 并原样回显，
  // 否则「什么都归成 network」也能让上面那条测试全绿。
  const g = presentTaskFailure('something nobody has ever seen')
  assert.equal(g.kind, 'generic')
  assert.equal(g.body, 'something nobody has ever seen')
})

test('summarizeZeroReply：owner 诊断行带 usage，且标出「白烧」', () => {
  // 真机样本：9-04 杨平，跑 8.2 分钟 / 32 步 / 产出 19587 token，用户拿到 0 字。
  const r = summarizeZeroReply({
    error: REAL_NETWORK_ERR,
    usage: { output: 19587, turns: 32 },
    durationMs: 492661,
    uid: 'u-01481f4a32',
    model: 'grok-4.6',
    engine: 'grok',
  })
  assert.equal(r.kind, 'network')
  assert.equal(r.outputTokens, 19587)
  assert.equal(r.turns, 32)
  assert.equal(r.wasted, true)
  assert.match(r.ownerText, /uid=u-01481f4a32/)
  assert.match(r.ownerText, /out_tok=19587/)
  assert.match(r.ownerText, /turns=32/)
  assert.match(r.ownerText, /WASTED/)
})

test('summarizeZeroReply：拿不到 usage 记 "-" 不编数；小产出不标 WASTED', () => {
  const none = summarizeZeroReply({ error: 'boom', usage: null, durationMs: null })
  assert.equal(none.outputTokens, null)
  assert.equal(none.turns, null)
  assert.equal(none.wasted, false)
  assert.match(none.ownerText, /out_tok=-/)
  assert.match(none.ownerText, /turns=-/)
  assert.equal(none.ownerText.includes('WASTED'), false)

  // 刚起步就挂：说「干了很多活」是撒谎，阈值必须挡住。
  const tiny = summarizeZeroReply({ error: 'boom', usage: { output: 12, turns: 1 }, durationMs: 3000 })
  assert.equal(tiny.wasted, false)
})

test('summarizeZeroReply：owner 行不得夹带任务正文（告警发去 owner 单聊）', () => {
  const secretish = 'grok exit 1: failed while reading 候选人简历-张三-身份证.pdf'
  const r = summarizeZeroReply({ error: secretish, uid: 'u-x' })
  // err 头部会带错误原文（截断到 160），但绝不该有 prompt/reply 字段进来：
  // 断言 ownerText 只由已知机制字段拼成。
  assert.equal(r.ownerText.startsWith('uid=u-x'), true)
  assert.equal(/prompt=|reply=|body=/.test(r.ownerText), false)
})

// ---------------------------------------------------------------------------
// 两个计费池的错误必须分开呈现（2026-09-05）。
//
// 真机实测：同一个 bot、同一条提示——
//   走 API key 通道  → 403 personal-team-blocked:spending-limit  （API credits）
//   走订阅 session   → 402 Grok Build usage balance exhausted     （订阅额度）
// 两条路各撞各的墙。此前分类器只认 403 那套关键词，402 落进 generic，
// 把一整段原始 JSON 甩给用户。
// ---------------------------------------------------------------------------

const ERR_402 =
  'grok exit 1: Internal error: {   "message": "API error (status 402 Payment Required): Grok Build usage balance exhausted",   "http_status": 402 }'
const ERR_403 =
  'grok exit 1: Internal error: {   "message": "API error (status 403 Forbidden): personal-team-blocked:spending-limit: You have run out of credits or need a Grok subscription." }'

test('402 订阅额度耗尽 → subscription_quota，且不泄漏原始 JSON', () => {
  const r = presentTaskFailure(ERR_402)
  assert.equal(r.kind, 'subscription_quota')
  for (const leak of ['402 Payment Required', 'http_status', 'Internal error', '{']) {
    assert.equal(r.body.includes(leak), false, `用户文案泄漏技术噪声：${leak}`)
  }
  assert.match(r.body, /订阅额度/)
  // 2026-09-05 实测 402 是周期性窗口（01:42 报错，02:10 未充值即恢复）——
  // 文案必须引导「稍后再试」，绝不能把用户支去续订白花钱。
  assert.match(r.body, /稍后|自动恢复/, '402 必须引导等待，不是续订')
  assert.equal(/需要.*续订/.test(r.body), false, '不得把续订当成唯一出路')
  assert.equal(r.includePartial, false)
})

test('403 API 额度耗尽 → provider_quota，措辞必须与订阅额度可区分', () => {
  const r = presentTaskFailure(ERR_403)
  assert.equal(r.kind, 'provider_quota')
  assert.match(r.body, /API 额度/, '403 是 API credits，不能再说成「订阅额度」')
})

test('负向锚：两族互不串台，且无关错误仍落 generic', () => {
  // 串台了就说明正则写太宽 —— 用户会被指向错误的充值入口。
  assert.notEqual(presentTaskFailure(ERR_402).kind, 'provider_quota')
  assert.notEqual(presentTaskFailure(ERR_403).kind, 'subscription_quota')
  assert.equal(presentTaskFailure('grok exit 1: totally unrelated boom').kind, 'generic')
})
