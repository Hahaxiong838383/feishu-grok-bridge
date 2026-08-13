/**
 * F5.4 · 登录滑动续期测试（2026-07-28，「隔天登不上」治本）。
 *
 * 锁四件事：
 *  ① 新签 cookie 不续（防每次请求都 Set-Cookie）
 *  ② 距签发超 1 小时（用短 TTL 模拟）→ 换发全额 30 天新 cookie，uid 不变
 *  ③ 过期/伪造 cookie 绝不续（先验签后换发）
 *  ④ 管理员 hadm 同语义（7 天滑动）
 *  ⑤ Ontology hont 独立签名、滑动续期且不能冒充 hadm
 *
 * 跑：node --test control-plane/test/session-renewal.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessions } from '../lib/session.mjs'

const SECRET = 's'.repeat(40)
const mk = () => createSessions({ secret: SECRET, baseUrl: 'https://x.test' })
// Set-Cookie 串 → Cookie 请求头（取 name=value 段）
const asHeader = (setCookie) => String(setCookie).split(';')[0]

test('① 新签 hsid 不续期', () => {
  const s = mk()
  const fresh = s.issueCookie('u-1')
  assert.equal(s.verifyCookie(asHeader(fresh)), 'u-1')
  assert.equal(s.renewCookie(asHeader(fresh)), null, '刚签的不该续')
})

test('② 老 hsid → 换发全额 30 天新 cookie，uid 不变', () => {
  const s = mk()
  // 60 秒 TTL 模拟「快过期的老 cookie」：剩余 << 30天-1小时 → 必续
  const old = s.issueCookie('u-2', 60_000)
  const renewed = s.renewCookie(asHeader(old))
  assert.ok(renewed, '老 cookie 必须续')
  assert.equal(s.verifyCookie(asHeader(renewed)), 'u-2', '续期不换身份')
  assert.match(renewed, /Max-Age=2592000/, '新 cookie 是全额 30 天')
  assert.match(renewed, /HttpOnly; Secure; SameSite=Lax/, '安全属性不丢')
  assert.equal(s.renewCookie(asHeader(renewed)), null, '刚续过的不再续')
})

test('③ 过期/伪造 hsid 绝不续', () => {
  const s = mk()
  const dead = s.issueCookie('u-3', -1000)
  assert.equal(s.verifyCookie(asHeader(dead)), null, '过期必须失效')
  assert.equal(s.renewCookie(asHeader(dead)), null, '过期绝不复活')
  const forged = asHeader(s.issueCookie('u-3', 60_000)).replace(/hsid=..../, 'hsid=AAAA')
  assert.equal(s.renewCookie(forged), null, '伪造绝不续')
  assert.equal(s.renewCookie('hsid=garbage'), null)
  assert.equal(s.renewCookie(''), null)
})

test('④ hadm 管理员同语义：7 天滑动', () => {
  const s = mk()
  const fresh = s.issueAdminCookie()
  assert.equal(s.verifyAdminCookie(asHeader(fresh)), true)
  assert.equal(s.renewAdminCookie(asHeader(fresh)), null, '刚签的不续')
  const old = s.issueAdminCookie(60_000)
  const renewed = s.renewAdminCookie(asHeader(old))
  assert.ok(renewed, '老 hadm 必须续')
  assert.match(renewed, /Max-Age=604800/, '全额 7 天')
  assert.equal(s.verifyAdminCookie(asHeader(renewed)), true)
  const dead = s.issueAdminCookie(-1000)
  assert.equal(s.verifyAdminCookie(asHeader(dead)), false)
  assert.equal(s.renewAdminCookie(asHeader(dead)), null, '过期绝不复活')
})

test('⑤ hont Ontology 会话独立于 H 管理员会话', () => {
  const s = mk()
  const fresh = s.issueOntologyCookie()
  assert.equal(s.verifyOntologyCookie(asHeader(fresh)), true)
  assert.equal(s.verifyAdminCookie(asHeader(fresh)), false, 'Ontology Cookie 不能冒充管理员')
  assert.match(fresh, /^hont=/)
  assert.match(fresh, /Path=\/admin/)
  assert.equal(s.renewOntologyCookie(asHeader(fresh)), null, '刚签的不续')
  const old = s.issueOntologyCookie(60_000)
  const renewed = s.renewOntologyCookie(asHeader(old))
  assert.ok(renewed, '老 hont 必须续')
  assert.match(renewed, /Max-Age=604800/)
  assert.equal(s.verifyOntologyCookie(asHeader(renewed)), true)
  const admin = s.issueAdminCookie()
  assert.equal(s.verifyOntologyCookie(asHeader(admin)), false, '管理员 Cookie 不伪装成 hont')
})
