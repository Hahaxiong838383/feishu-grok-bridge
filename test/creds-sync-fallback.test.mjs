/**
 * 2026-09-21 · 控制面短断时的凭据兜底（内存内 last-good，不落盘）。
 * 真机：公司出口封 HK 356s → creds fetch failed → 无 key 起 grok → 用户看到「Not signed in」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { credsStaleTtlMs, isControlTransportError, makeCredentialSync } from '../lib/control-client.mjs'

function fakeClient(script) {
  let i = 0
  return {
    enabled: true,
    async fetchCreds() {
      const step = script[Math.min(i, script.length - 1)]
      i += 1
      if (step instanceof Error) throw step
      return step
    },
  }
}
const GROK_OK = { xai: { access: 'k-1', mode: 'endpoint', base_url: 'https://gw.example/v1', model: 'grok-4.6' } }
const FETCH_FAIL = Object.assign(new Error('fetch failed'), {})

test('拿到过一次 → 断网时沿用缓存，标 stale，key 相同', async () => {
  const logs = []
  let now = 1_000_000
  const sync = makeCredentialSync({
    client: fakeClient([GROK_OK, FETCH_FAIL, FETCH_FAIL]),
    spec: {}, engine: 'grok', uid: 'u-a', log: (...a) => logs.push(a.join(' ')), now: () => now,
  })
  const first = await sync()
  assert.equal(first.ok, true); assert.equal(first.stale, false); assert.equal(first.xaiApiKey, 'k-1')
  now += 30 * 60_000
  const second = await sync()
  assert.equal(second.ok, true, JSON.stringify(second))
  assert.equal(second.stale, true)
  assert.equal(second.xaiApiKey, 'k-1')
  assert.equal(second.xaiBaseUrl, 'https://gw.example/v1')
  assert.ok(logs.some((l) => l.includes('creds sync stale-fallback')), logs.join('\n'))
})

test('从没拿到过 → 断网就是断网：ok=false 且 transport=true（runner 据此 fail-fast）', async () => {
  const sync = makeCredentialSync({ client: fakeClient([FETCH_FAIL]), spec: {}, engine: 'grok', uid: 'u-b' })
  const r = await sync()
  assert.equal(r.ok, false); assert.equal(r.transport, true); assert.match(r.error, /fetch failed/)
})

test('缓存超过 TTL（默认 2h）→ 不再兜底', async () => {
  let now = 0
  const sync = makeCredentialSync({ client: fakeClient([GROK_OK, FETCH_FAIL]), spec: {}, engine: 'grok', uid: 'u-c', now: () => now })
  await sync()
  now = credsStaleTtlMs() + 1
  const r = await sync()
  assert.equal(r.ok, false); assert.equal(r.transport, true)
})

test('device 型令牌：缓存的 access 已过期 → 不兜底（拿过期 token 只会 401）', async () => {
  const logs = []
  let now = Date.parse('2026-09-21T03:00:00Z')
  const device = { xai: { access: 'tok', mode: 'device', expires_at: '2026-09-21T03:30:00Z' } }
  const sync = makeCredentialSync({ client: fakeClient([device, FETCH_FAIL]), spec: {}, engine: 'grok', uid: 'u-d', log: (...a) => logs.push(a.join(' ')), now: () => now })
  const first = await sync(); assert.equal(first.ok, true)
  now = Date.parse('2026-09-21T03:31:00Z')
  const r = await sync()
  assert.equal(r.ok, false)
  assert.ok(logs.some((l) => l.includes('creds sync stale-expired')))
})

test('业务 4xx（控制面明确说没绑定）不是 transport：照旧 no_xai_binding，不走兜底', async () => {
  const sync = makeCredentialSync({ client: fakeClient([GROK_OK, { xai: null }]), spec: {}, engine: 'grok', uid: 'u-e' })
  await sync()
  const r = await sync()
  assert.equal(r.ok, false); assert.equal(r.error, 'no_xai_binding'); assert.equal(r.transport, undefined)
})

test('Grok 仍持有 access 时也原样传递重绑标记，缺失或类型错误不当作 false', async () => {
  const flags = [false, true, undefined, 'false']
  const sync = makeCredentialSync({ client: fakeClient(flags.map(flag => ({ ...GROK_OK, xaiNeedRebind: flag }))), spec: {}, engine: 'grok', uid: 'test.reader' })
  for (const expected of [false, true, null, null]) {
    const result = await sync()
    assert.equal(result.ok, true)
    assert.equal(result.xaiNeedRebind, expected)
  }
})

test('isControlTransportError：连接层/超时/5xx 算，业务错误不算', () => {
  for (const m of ['fetch failed', 'The operation was aborted due to timeout', 'control /internal/creds/u: HTTP 502', 'read ECONNRESET', 'getaddrinfo EAI_AGAIN ai.kidshub.cn']) {
    assert.equal(isControlTransportError(m), true, m)
  }
  for (const m of ['control /internal/creds/u: HTTP 404', 'no_xai_binding', 'control /internal/creds/u: 用户尚未激活 Bot', '']) {
    assert.equal(isControlTransportError(m), false, m)
  }
})
