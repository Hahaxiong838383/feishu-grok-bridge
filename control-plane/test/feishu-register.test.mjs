/**
 * 注册链接参数拼装单测（纯函数，不打网络）。
 *
 * 这些参数决定用户扫码后**落地页长什么样、会不会覆盖掉他别的 App**，
 * 拼错了在真机上表现为"看起来正常但没生效"，所以逐条锁死。
 *
 * 跑：node --test test/feishu-register.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import {
  buildQrUrl,
  encodeAddons,
  decodeAddons,
  addonsRev,
  H_ADDONS,
  H_ADDONS_REV,
  H_ADDON_EVENTS,
} from '../lib/feishu-register.mjs'

const BASE = 'https://accounts.feishu.cn/page/launcher?user_code=ABCD-1234'

test('addons 编码可逆，且字符集 URL-safe', () => {
  const blob = encodeAddons(H_ADDONS)
  assert.deepEqual(decodeAddons(blob), H_ADDONS)
  assert.match(blob, /^[A-Za-z0-9_-]+$/, '只能含 A-Z a-z 0-9 - _，不得有 + / =')
})

test('addons 编码管线与官方 SDK 一致（JSON→gzip→base64→URL-safe→去补位）', () => {
  const expected = zlib
    .gzipSync(Buffer.from(JSON.stringify(H_ADDONS), 'utf8'))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  assert.equal(encodeAddons(H_ADDONS), expected)
})

test('进会话事件在 addons 里（存量用户靠它补订阅）', () => {
  assert.ok(H_ADDON_EVENTS.includes('im.chat.access_event.bot_p2p_chat_entered_v1'))
  assert.deepEqual(H_ADDONS.events.items.tenant, H_ADDON_EVENTS)
})

test('原有 user_code 不能被冲掉', () => {
  const u = new URL(buildQrUrl(BASE, {}))
  assert.equal(u.searchParams.get('user_code'), 'ABCD-1234')
})

test('SDK 标识三件套齐备', () => {
  const u = new URL(buildQrUrl(BASE, { source: 'h-platform' }))
  assert.equal(u.searchParams.get('from'), 'sdk')
  assert.equal(u.searchParams.get('tp'), 'sdk')
  assert.equal(u.searchParams.get('source'), 'node-sdk/h-platform')
})

test('createOnly 只在显式为 true 时出现', () => {
  assert.equal(new URL(buildQrUrl(BASE, { createOnly: true })).searchParams.get('createOnly'), 'true')
  assert.equal(new URL(buildQrUrl(BASE, {})).searchParams.get('createOnly'), null)
  assert.equal(new URL(buildQrUrl(BASE, { createOnly: false })).searchParams.get('createOnly'), null)
})

test('增量授权模式用 clientID（不是 app_id）', () => {
  const u = new URL(buildQrUrl(BASE, { appId: 'cli_abc123' }))
  assert.equal(u.searchParams.get('clientID'), 'cli_abc123')
  assert.equal(u.searchParams.get('app_id'), null)
})

test('createOnly 与 appId 互斥，直接抛而不是交给落地页兜', () => {
  assert.throws(
    () => buildQrUrl(BASE, { createOnly: true, appId: 'cli_abc' }),
    /互斥/,
  )
})

test('appPreset：多头像 append 不覆盖，超 6 个抛', () => {
  const u = new URL(buildQrUrl(BASE, { appPreset: { avatar: ['https://a/1.png', 'https://a/2.png'] } }))
  assert.deepEqual(u.searchParams.getAll('avatar'), ['https://a/1.png', 'https://a/2.png'])
  assert.throws(
    () => buildQrUrl(BASE, { appPreset: { avatar: Array(7).fill('https://a/x.png') } }),
    /最多 6 个/,
  )
  assert.throws(() => buildQrUrl(BASE, { appPreset: { avatar: [''] } }), /非空字符串/)
})

test('appPreset：name/desc 支持 {user} 占位符且被正确转义', () => {
  const u = new URL(buildQrUrl(BASE, { appPreset: { name: '{user} 的助手', desc: 'a&b=c' } }))
  assert.equal(u.searchParams.get('name'), '{user} 的助手')
  assert.equal(u.searchParams.get('desc'), 'a&b=c')
})

// ── addons 指纹（补授权判定的依据，H-P6）──────────────────────────────

test('指纹随 addons 内容变化：加一个事件订阅就必须是新指纹', () => {
  const before = addonsRev({ events: { items: { tenant: ['a.b.c'] } } })
  const after = addonsRev({ events: { items: { tenant: ['a.b.c', 'd.e.f'] } } })
  assert.notEqual(before, after, '内容变了指纹没变 = 存量用户永远收不到补授权提醒')
})

test('同样的内容指纹稳定（否则每次重启都会把所有人标成待补授权）', () => {
  assert.equal(addonsRev(H_ADDONS), addonsRev(H_ADDONS))
  assert.equal(H_ADDONS_REV, addonsRev(H_ADDONS))
})

test('没带 addons 时给一个可区分的值，不能和真指纹撞上', () => {
  assert.equal(addonsRev(null), 'none')
  assert.notEqual(addonsRev(H_ADDONS), 'none')
})

test('指纹够短能进 JSON 记录，且只含十六进制', () => {
  assert.match(H_ADDONS_REV, /^[0-9a-f]{12}$/)
})
