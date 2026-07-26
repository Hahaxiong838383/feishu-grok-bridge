/**
 * v1.13.1 · 开通链接的「允许选已有应用」开关。
 *
 * 背景：v1.9.0 给注册二维码加了 `createOnly=true`，落地页会**隐藏「选择已有
 * 应用」**——防的是用户误选自己别的 App，被本流程的 addons 覆盖配置。副作用是
 * 「把一个已存在、平台还不认识的 Bot 接进来」也一起被挡死了（既有的
 * register-upgrade 走不通：它要求 appId 已在 botStore 里托管）。
 *
 * 这里锁三件事：
 *  1. **默认必须是只能新建** —— 防护不能因为加了开关就悄悄没了；
 *  2. 开关**签在 token 里**，不是前端传的字段 —— 否则改个请求体就绕过防护；
 *  3. createOnly 与 appId 互斥要真的抛错，别指望落地页兜底。
 *
 * 跑：node --test test/register-link.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildQrUrl } from '../lib/feishu-register.mjs'
import { createSessions } from '../lib/session.mjs'

const BASE = 'https://accounts.feishu.cn/open-apis/verify?user_code=AAAA-BBBB'
const sessions = createSessions({ secret: 'x'.repeat(64), baseUrl: 'https://example.test' })

/** 复刻 registerBegin 里那行计算，测的是真实生产取值而不是我手填的参数。 */
const asRegisterBegin = (opts = {}) => {
  const wantAppId = String(opts.appId || '')
  return {
    createOnly: wantAppId ? false : opts.createOnly !== false,
    appId: wantAppId,
  }
}
const canPickExisting = (opts) =>
  new URL(buildQrUrl(BASE, asRegisterBegin(opts))).searchParams.get('createOnly') !== 'true'

test('默认开通链接只能新建 App（v1.9.0 的防护不能丢）', () => {
  assert.equal(canPickExisting({}), false)
  assert.equal(canPickExisting({ createOnly: undefined }), false)
})

test('显式关掉 createOnly 才能选已有 App', () => {
  assert.equal(canPickExisting({ createOnly: false }), true)
})

test('增量授权（带 appId）强制关掉 createOnly —— 两者互斥', () => {
  assert.equal(canPickExisting({ appId: 'cli_abc123' }), true)
  const u = new URL(buildQrUrl(BASE, asRegisterBegin({ appId: 'cli_abc123' })))
  assert.equal(u.searchParams.get('clientID'), 'cli_abc123')
  // 同时给两个是调用方写错了，必须抛，不能让落地页去猜哪个优先
  assert.throws(() => buildQrUrl(BASE, { createOnly: true, appId: 'cli_abc123' }), /互斥/)
})

test('「允许选已有」签在 token 里，默认不带', () => {
  const plain = sessions.issueRegisterLink({ engine: 'grok' })
  assert.equal(sessions.verifyRegisterToken(plain.token).existing, false)

  const relaxed = sessions.issueRegisterLink({ engine: 'grok', existing: true })
  assert.equal(sessions.verifyRegisterToken(relaxed.token).existing, true)
})

test('改 token 里的开关会让签名校验失败（前端绕不过去）', () => {
  const plain = sessions.issueRegisterLink({ engine: 'grok' })
  const [payload, mac] = plain.token.split('.')
  const body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  body.x = 1 // 手动开开关
  const forged = `${Buffer.from(JSON.stringify(body)).toString('base64url')}.${mac}`
  assert.equal(sessions.verifyRegisterToken(forged), false, '篡改后的 token 竟然通过了校验')
})

test('乱码 / 过期 token 一律拒绝', () => {
  assert.equal(sessions.verifyRegisterToken('invalid'), false)
  assert.equal(sessions.verifyRegisterToken(''), false)
  const expired = sessions.issueRegisterLink({ engine: 'grok', existing: true, ttlMs: -1 })
  assert.equal(sessions.verifyRegisterToken(expired.token), false, '过期 token 竟然还能用')
})
