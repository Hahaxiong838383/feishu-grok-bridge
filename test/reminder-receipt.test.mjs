import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveReminderFactLine } from '../lib/reminder-receipt.mjs'
import { hasReminderIntent } from '../lib/self-background-guard.mjs'

// 09-18 20:00 真机原句形态（改了名字）：有到点意图，Bot 调了工具被 400，回复只字未提。
const PROMPT_TIMED = '帮我在星期日早上9点钟给@某某发一个消息，提醒他：1. 寄充电器 2. 飞书发消息就可以了'
const FAILED_400 = {
  at: 1, action: 'create', ok: false,
  error: 'control /internal/schedule-action: 每人最多 20 个待触发的一次性提醒，本次没有创建；用 h-schedule list 查看',
}
const OK_CREATE = { at: 1, action: 'create', ok: true, id: 'once-abc', status: 'pending' }

test('正锚：调了工具被拒 → 附平台记录，且带上游原因（剥掉 control 前缀）', () => {
  const line = resolveReminderFactLine({ ledger: [FAILED_400], prompt: PROMPT_TIMED })
  assert.match(line, /^⚠️ 平台记录：本次调用了提醒工具但没有创建成功/)
  assert.match(line, /每人最多 20 个待触发的一次性提醒/)
  assert.doesNotMatch(line, /control \/internal/)
})

test('负锚：拿到 once- 回执 → 不附任何东西（哪怕之前失败过一次）', () => {
  assert.equal(resolveReminderFactLine({ ledger: [FAILED_400, OK_CREATE], prompt: PROMPT_TIMED }), '')
  assert.equal(resolveReminderFactLine({ ledger: [OK_CREATE], prompt: PROMPT_TIMED }), '')
})

test('没调用工具：有时间线索才附提示；「提醒我一下要点」这类不附', () => {
  assert.match(resolveReminderFactLine({ ledger: [], prompt: PROMPT_TIMED }), /没有创建任何持久提醒/)
  assert.match(resolveReminderFactLine({ ledger: [], prompt: '明天上午10点提醒我交周报' }), /没有创建任何持久提醒/)
  assert.match(resolveReminderFactLine({ ledger: [], prompt: '过 30 分钟提醒我看锅' }), /没有创建任何持久提醒/)
  assert.equal(resolveReminderFactLine({ ledger: [], prompt: '提醒我一下这份文档的三个要点' }), '')
  assert.equal(resolveReminderFactLine({ ledger: undefined, prompt: '提醒我注意什么' }), '')
})

test('无提醒意图 → 永远不附（哪怕账本里有失败）', () => {
  assert.equal(resolveReminderFactLine({ ledger: [FAILED_400], prompt: '把今天的日志总结一下' }), '')
  assert.equal(resolveReminderFactLine({ ledger: [FAILED_400], prompt: '' }), '')
  assert.equal(hasReminderIntent('把今天的日志总结一下'), false)
  assert.equal(hasReminderIntent(PROMPT_TIMED), true)
})

test('list / cancel 不算 create；只看 create 的成败', () => {
  const ledger = [
    { at: 1, action: 'list', ok: true },
    { at: 2, action: 'cancel', ok: true, id: 'once-old' },
  ]
  assert.match(resolveReminderFactLine({ ledger, prompt: PROMPT_TIMED }), /没有创建任何持久提醒/)
})
