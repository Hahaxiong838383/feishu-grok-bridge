import test from 'node:test'
import assert from 'node:assert/strict'
import { rootCauseOfRetry } from '../lib/grok-runner.mjs'
import { accountProbeHint } from '../lib/xai-account-probe.mjs'
import { presentTaskFailure } from '../lib/task-failure.mjs'

const UNKNOWN_MODEL = () =>
  new Error(`grok exit 1: Couldn't set model 'grok-4.6': Invalid params: "unknown model id".`)
const ALREADY_IN_USE = () =>
  new Error('grok exit 1: Error: Error: Session ID 58c6fd6b-c1d5-45a7-9170-b399cc9e7d24 is already in use.')

test('同 sid 重试撞占用时，抛根因而不是那个占用', () => {
  const first = UNKNOWN_MODEL()
  const second = ALREADY_IN_USE()
  assert.equal(rootCauseOfRetry(first, second), first)
})

test('负向锚：第一次本身就是会话冲突时，第二次才是新信息', () => {
  const first = ALREADY_IN_USE()
  const second = new Error('grok exit 1: provider.auth_error: 401')
  assert.equal(rootCauseOfRetry(first, second), second, '不能反过来盖掉真正的新错误')
})

test('负向锚：第二次不是占用类错误时，一律抛第二次', () => {
  const first = UNKNOWN_MODEL()
  const second = new Error('grok exit 1: some other real failure')
  assert.equal(rootCauseOfRetry(first, second), second)
})

test('负向锚：两次都是占用时抛第二次（行为不变）', () => {
  const first = ALREADY_IN_USE()
  const second = ALREADY_IN_USE()
  assert.equal(rootCauseOfRetry(first, second), second)
})

test('没有第一个错误时直接返回第二个', () => {
  const second = ALREADY_IN_USE()
  assert.equal(rootCauseOfRetry(null, second), second)
  assert.equal(rootCauseOfRetry(undefined, second), second)
})

test('exit 143 也算占用类（isSessionConflictError 的另一形态）', () => {
  const first = UNKNOWN_MODEL()
  const second = new Error('grok exit 143: ')
  assert.equal(rootCauseOfRetry(first, second), first)
})

// ——— 整条链：resume 路径下用户最终看到什么 ———

test('resume 路径全链：额度耗尽 → 用户看到额度卡片，而不是「会话仍在收尾」', () => {
  // 第一次 resume 失败，close handler 已把账号探针结论追加进 message
  const first = new Error(
    `grok exit 1: Couldn't set model 'grok-4.6': Invalid params: "unknown model id".\n` +
      accountProbeHint({ httpCode: 403, errorCode: 'personal-team-blocked:spending-limit' }),
  )
  // 第二次同 sid 重试撞占用
  const second = ALREADY_IN_USE()

  const real = rootCauseOfRetry(first, second)
  const card = presentTaskFailure(String(real.message), '', { engine: 'grok' })

  assert.equal(card.kind, 'provider_quota')
  assert.match(card.body, /额度已用完/)
  assert.doesNotMatch(card.body, /会话仍在收尾/)
})

test('回归锚：真正的会话冲突仍然出会话冲突卡片，没被这次改动误伤', () => {
  const only = ALREADY_IN_USE()
  const card = presentTaskFailure(String(only.message), '', { engine: 'grok' })
  assert.equal(card.kind, 'session_conflict')
  assert.match(card.body, /会话仍在收尾/)
})
