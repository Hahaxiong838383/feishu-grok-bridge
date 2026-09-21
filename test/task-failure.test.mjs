import test from 'node:test'
import assert from 'node:assert/strict'
import { presentTaskFailure } from '../lib/task-failure.mjs'

test('lark-cli 用户授权错误不再把内部 JSON 和路径发给用户', () => {
  const out = presentTaskFailure(
    'kimi exit 1: --user-ids: "me" requires a logged-in user with a resolvable open_id',
    'lark-cli auth qrcode unsafe output path /tmp/feishu_auth_qrcode.png',
  )
  assert.equal(out.kind, 'feishu_cli_auth')
  assert.equal(out.includePartial, false)
  assert.match(out.body, /单独完成一次用户身份授权/)
  assert.match(out.body, /当前机器人主动生成专属授权卡/)
  assert.match(out.body, /只申请当前任务所需权限/)
  assert.match(out.body, /不需要重新发送/)
  assert.doesNotMatch(out.body, /通讯录/)
  assert.doesNotMatch(out.body, /open_id|\/tmp|invalid_argument/)
})

test('Kimi provider 401 不再误导用户反复重新绑定', () => {
  // 2026-08-12 起判据认引擎前缀：不带前缀的 401 不再默认算 Kimi（见下面的中性文案用例）
  const out = presentTaskFailure('kimi exit 1: provider.auth_error: 401 The API Key appears to be invalid')
  assert.equal(out.kind, 'provider_auth')
  assert.equal(out.includePartial, false)
  assert.match(out.body, /Kimi/)
  assert.match(out.body, /直接重试原任务/)
  assert.match(out.body, /明确显示“需重绑”/)
  assert.doesNotMatch(out.body, /凭据已失效/)
})

test('grok 自定义接口 401 按 grok 线路出文案，不再冒充 Kimi', () => {
  // 2026-08-12 Kathy 实例真实样本：CPA 网关侧换了 key，她 vault 里的旧 key 被拒
  const out = presentTaskFailure(
    'grok exit 1: Internal error: "Unauthorized (401) from [redacted-url] Invalid API key\n  Model: grok-4.5\n  Auth: ApiKey"',
  )
  assert.equal(out.kind, 'provider_auth')
  assert.equal(out.includePartial, false)
  assert.match(out.body, /自定义接口地址/)
  assert.match(out.body, /重新填/)
  assert.doesNotMatch(out.body, /Kimi/i)
})

test('显式 context.engine 优先于文本前缀', () => {
  const out = presentTaskFailure('provider.auth_error: 401', '', { engine: 'grok' })
  assert.equal(out.kind, 'provider_auth')
  assert.match(out.body, /Grok/)
  assert.doesNotMatch(out.body, /Kimi/i)
})

test('认不出引擎的 401 用中性文案，不点名任何一家', () => {
  const out = presentTaskFailure('provider.auth_error: 401 The API Key appears to be invalid')
  assert.equal(out.kind, 'provider_auth')
  assert.match(out.body, /直接重试原任务/)
  assert.doesNotMatch(out.body, /Kimi|Grok/i)
})

test('grok 订阅额度耗尽给专属提示，不再落进 401 或会话冲突家族', () => {
  // 2026-08-12 杨平实例真实形态：403 personal-team-blocked:spending-limit
  const out = presentTaskFailure(
    'grok exit 1: Internal error: {"error":{"code":403,"message":"personal-team-blocked:spending-limit"}}',
  )
  assert.equal(out.kind, 'provider_quota')
  assert.equal(out.includePartial, false)
  assert.match(out.body, /额度已用完/)
  assert.match(out.body, /平台配置无需变动/)
  assert.doesNotMatch(out.body, /Kimi/i)
})

test('额度耗尽优先于 401：同一条报错里两个码并存时不误判成鉴权', () => {
  const out = presentTaskFailure('grok exit 1: 401 unauthorized after 403 personal-team-blocked:spending-limit')
  assert.equal(out.kind, 'provider_quota')
})

test('Grok 会话占用不向用户泄露内部 session ID', () => {
  const out = presentTaskFailure(
    'grok exit 1: Error: Session ID 6b1cad21-be25-49e3-8c87-4609dd935b04 is already in use.',
  )
  assert.equal(out.kind, 'session_conflict')
  assert.equal(out.includePartial, false)
  assert.match(out.body, /不需要重新绑定/)
  assert.doesNotMatch(out.body, /6b1cad21|session id|already in use/i)
})

test('普通错误保留既有展示语义', () => {
  const out = presentTaskFailure('ECONNRESET', '已经完成一半')
  assert.deepEqual(out, { kind: 'generic', body: 'ECONNRESET', includePartial: true })
})

test('egress_down：派发前被拦下的任务，文案要说清「没发出去、没消耗」，且排在 network 之前', () => {
  const r = presentTaskFailure('runner rpc rejected: 出口链路探测连续失败（H_EGRESS_DOWN）')
  assert.equal(r.kind, 'egress_down')
  assert.equal(r.includePartial, false)
  assert.match(r.body, /没有发出去|没有任何消耗/)
  // 负锚：普通断流仍走 network，不被新分支抢走
  const n = presentTaskFailure('grok exit 1: error sending request for url (https://x)')
  assert.equal(n.kind, 'network')
})

// —— 2026-09-21 · 控制面短断：grok 原文「Not signed in」不得原样甩给用户 ——
test('grok「Not signed in… grok login --device-code」→ control_unreachable，文案不教用户登录', () => {
  const out = presentTaskFailure(
    'grok exit 1: Not signed in. To authenticate without a browser, run:\n  grok login --device-code\n\nAlternatively, set the XAI_API_KEY environment variable or run `grok login` on a machine with a browser.',
  )
  assert.equal(out.kind, 'control_unreachable')
  assert.equal(out.includePartial, false)
  assert.doesNotMatch(out.body, /login|device-code|XAI_API_KEY/i)
  assert.match(out.body, /没有发出去/)
})

test('runner fail-fast 标记 H_CONTROL_UNREACHABLE → 同一分类', () => {
  const out = presentTaskFailure('平台暂时连不上控制面，没拿到模型凭据（H_CONTROL_UNREACHABLE），本次任务未发出')
  assert.equal(out.kind, 'control_unreachable')
})

test('负锚：真 401 仍是 provider_auth，不被 control_unreachable 抢走', () => {
  const out = presentTaskFailure('grok exit 1: provider.auth_error: 401 The API Key appears to be invalid')
  assert.equal(out.kind, 'provider_auth')
})
