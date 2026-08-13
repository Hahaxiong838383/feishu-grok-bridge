// grok 引擎「URL + API key」绑定（v1.48.0）
//
// 这一组里 SSRF 是唯一新增的安全面，所以判据按「每个拒绝配一个必须放行的锚」写：
// 一个「什么都拒绝」的实现能让全部拒绝断言通过，而那正是最容易写出来的实现
// （[[feedback_truncated_output_negative_conclusion]]）。每个 assert 拒绝的
// 场景旁边都留着一个必须 ok:true 的正例。
//
// 模型发现用假 fetch，但**响应体抄真网关的形状**（data:[{id,created}]，混合
// grok-* 与 gpt-*）——真机 2026-08-08 实测该网关 26 个模型里只有 7 个是 grok-*。

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  diffModelIds,
  discoverEndpointModels,
  endpointBindingAllowed,
  ipIsBlocked,
  normalizeContextWindow,
  resolveEndpointGate,
  resolveEndpointModel,
  validateEndpointUrl,
} from '../lib/grok-endpoint.mjs'

/** 假 DNS：域名 → 地址列表。没登记的域名当解析失败。 */
function fakeResolver(map) {
  return {
    lookup: async (host) => {
      if (!(host in map)) throw new Error('ENOTFOUND')
      return map[host].map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
    },
  }
}

const PUBLIC_DNS = fakeResolver({ 'api.example.com': ['203.0.113.10'] })

test('SSRF · 内网与保留网段的字面地址一律拒绝，公网地址必须放行', async () => {
  const blocked = [
    'https://127.0.0.1/v1',
    'https://10.1.2.3/v1',
    'https://172.16.0.9/v1',
    'https://192.168.1.1/v1',
    'https://169.254.169.254/v1', // 云元数据
    'https://100.64.0.1/v1', // CGNAT
    'https://0.0.0.0/v1',
    'https://[::1]/v1',
    'https://[fc00::1]/v1',
    'https://[fe80::1]/v1',
    'https://[::ffff:127.0.0.1]/v1', // IPv4-mapped 绕过
    // ⚠️ 上面那条经 new URL() 会被规范化成下面这个十六进制形态——**这才是校验
    // 函数真正拿到手的字符串**。第一版判据写的是点分十进制正则，对规范化后的
    // 形态永远不匹配，于是放行了 127.0.0.1。两种形态都必须留在用例里。
    'https://[::ffff:7f00:1]/v1',
    'https://[::ffff:a00:1]/v1', // = ::ffff:10.0.0.1
    'https://[64:ff9b::7f00:1]/v1', // NAT64 内嵌 127.0.0.1
    'https://[::]/v1',
  ]
  for (const url of blocked) {
    const r = await validateEndpointUrl(url, { resolver: PUBLIC_DNS })
    assert.equal(r.ok, false, `${url} 应该被拒绝`)
    assert.match(r.error, /内网|保留网段/, `${url} 的拒绝理由要说清楚`)
  }
  // 正例锚：公网 v4 字面量、公网 v6 字面量、公网域名都必须通过，
  // 否则上面 15 条全绿也可能只是因为「什么都拒绝」
  const okIp = await validateEndpointUrl('https://203.0.113.10/v1', { resolver: PUBLIC_DNS })
  assert.equal(okIp.ok, true, '公网字面 IP 必须放行')
  const okV6 = await validateEndpointUrl('https://[2001:db8::1]/v1', { resolver: PUBLIC_DNS })
  assert.equal(okV6.ok, true, '公网 IPv6 必须放行')
  const okMapped = await validateEndpointUrl('https://[::ffff:cb00:710a]/v1', { resolver: PUBLIC_DNS })
  assert.equal(okMapped.ok, true, 'IPv4-mapped 到公网地址(203.0.113.10)必须放行')
  const okHost = await validateEndpointUrl('https://api.example.com/v1', { resolver: PUBLIC_DNS })
  assert.equal(okHost.ok, true, '公网域名必须放行')
})

test('SSRF · 域名解析出的每一个地址都要查，不能只看第一个', async () => {
  // 一个同时返回公网和内网 A 记录的域名：只查 addrs[0] 的实现会放行它
  const mixed = fakeResolver({ 'evil.example.com': ['203.0.113.10', '127.0.0.1'] })
  const r = await validateEndpointUrl('https://evil.example.com/v1', { resolver: mixed })
  assert.equal(r.ok, false, '公网+内网混合解析必须拒绝')
  // 正例锚：全公网的多地址域名要放行，证明上面不是「多地址就拒」
  const many = fakeResolver({ 'ok.example.com': ['203.0.113.10', '198.51.100.7'] })
  const good = await validateEndpointUrl('https://ok.example.com/v1', { resolver: many })
  assert.equal(good.ok, true, '多个公网地址应该放行')
})

test('SSRF · 协议与地址形状', async () => {
  const http = await validateEndpointUrl('http://api.example.com/v1', { resolver: PUBLIC_DNS })
  assert.equal(http.ok, false)
  assert.match(http.error, /https/)

  const creds = await validateEndpointUrl('https://u:p@api.example.com/v1', { resolver: PUBLIC_DNS })
  assert.equal(creds.ok, false, '地址里带凭据要拒绝')

  const query = await validateEndpointUrl('https://api.example.com/v1?k=1', { resolver: PUBLIC_DNS })
  assert.equal(query.ok, false, '带 query 的地址要拒绝')

  const bad = await validateEndpointUrl('不是地址', { resolver: PUBLIC_DNS })
  assert.equal(bad.ok, false)

  const dead = await validateEndpointUrl('https://nx.example.com/v1', { resolver: PUBLIC_DNS })
  assert.equal(dead.ok, false, '解析不出来的域名要拒绝')
})

test('URL 归一：去掉结尾斜杠，避免拼出 //models', async () => {
  const r = await validateEndpointUrl('https://api.example.com/v1///', { resolver: PUBLIC_DNS })
  assert.equal(r.ok, true)
  assert.equal(r.url, 'https://api.example.com/v1')
  const bare = await validateEndpointUrl('https://api.example.com', { resolver: PUBLIC_DNS })
  assert.equal(bare.url, 'https://api.example.com')
})

test('ipIsBlocked 对非 IP 返回 null（调用方据此决定要不要做 DNS）', () => {
  assert.equal(ipIsBlocked('api.example.com'), null)
  assert.equal(ipIsBlocked('127.0.0.1'), true)
  assert.equal(ipIsBlocked('203.0.113.10'), false)
})

test('灰度门：默认谁都不开，且没有任何自动放开路径', () => {
  assert.deepEqual(resolveEndpointGate({}).mode, 'none')
  assert.equal(resolveEndpointGate({}).reason, 'no-allowlist')
  // 空串、只有逗号空格 —— 全都收敛到 none，不是「空 = 全量」
  assert.equal(resolveEndpointGate({ H_GROK_ENDPOINT_BINDING_UIDS: '' }).mode, 'none')
  assert.equal(resolveEndpointGate({ H_GROK_ENDPOINT_BINDING_UIDS: ' , , ' }).mode, 'none')
  // 显式关掉，即便名单在也不开
  assert.equal(
    resolveEndpointGate({ H_GROK_ENDPOINT_BINDING: '0', H_GROK_ENDPOINT_BINDING_UIDS: 'u-1' }).mode,
    'none',
  )
  // 正例锚：名单与 all 必须真的能开，否则上面全绿只是因为「永远返回 none」
  const list = resolveEndpointGate({ H_GROK_ENDPOINT_BINDING_UIDS: 'u-1, u-2' })
  assert.equal(list.mode, 'list')
  assert.deepEqual(list.uids, ['u-1', 'u-2'])
  assert.equal(resolveEndpointGate({ H_GROK_ENDPOINT_BINDING_UIDS: 'all' }).mode, 'all')
})

test('灰度门 · 按 uid 判定', () => {
  const none = resolveEndpointGate({})
  assert.equal(endpointBindingAllowed(none, 'u-1'), false)
  const list = resolveEndpointGate({ H_GROK_ENDPOINT_BINDING_UIDS: 'u-1' })
  assert.equal(endpointBindingAllowed(list, 'u-1'), true)
  assert.equal(endpointBindingAllowed(list, 'u-2'), false, '名单外的人不能开')
  const all = resolveEndpointGate({ H_GROK_ENDPOINT_BINDING_UIDS: 'all' })
  assert.equal(endpointBindingAllowed(all, 'u-9'), true)
})

/** 抄真网关的响应形状：混合 grok-* / gpt-* / 带斜杠前缀的 id。 */
function modelsResponse(ids) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ data: ids.map((id, i) => ({ id, created: 1000 + i })) }),
  }
}

test('模型发现 · 非 grok 模型必须全部保留（川哥定：任意 OpenAI 兼容网关）', async () => {
  const ids = ['grok-4.5', 'gpt-5.5', 'ccsub2/gpt-5.4', 'claude-opus-4-6', 'grok-3-mini']
  const r = await discoverEndpointModels('https://api.example.com/v1', 'k', {
    fetchImpl: async () => modelsResponse(ids),
  })
  assert.equal(r.ok, true)
  assert.equal(r.models.length, ids.length, '一个都不许丢')
  const got = r.models.map((m) => m.id).sort()
  assert.deepEqual(got, [...ids].sort())
  // 真机实测过的反例：老的 /^grok-\d/ 过滤器会把这批砍到只剩 2 个
  const survivingOldFilter = ids.filter((id) => /^grok-\d/.test(id))
  assert.ok(survivingOldFilter.length < ids.length, '这组样本必须能暴露旧过滤器的问题')
})

test('模型发现 · 排序按 created 倒序（最新在前），条数封顶', async () => {
  const r = await discoverEndpointModels('https://api.example.com/v1', 'k', {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: 'old', created: 1 }, { id: 'new', created: 99 }] }),
    }),
  })
  assert.deepEqual(r.models.map((m) => m.id), ['new', 'old'])

  const many = Array.from({ length: 150 }, (_, i) => `m-${i}`)
  const capped = await discoverEndpointModels('https://api.example.com/v1', 'k', {
    fetchImpl: async () => modelsResponse(many),
  })
  assert.equal(capped.models.length, 100)
})

test('模型发现 · 不跟随重定向（跟了就等于前面的 IP 校验白做）', async () => {
  let sawRedirectOption = null
  await discoverEndpointModels('https://api.example.com/v1', 'k', {
    fetchImpl: async (_url, opts) => {
      sawRedirectOption = opts.redirect
      return modelsResponse(['grok-4.5'])
    },
  })
  assert.equal(sawRedirectOption, 'error')
})

test('模型发现 · 失败分类，且不回显上游响应体', async () => {
  const un = await discoverEndpointModels('https://api.example.com/v1', 'k', {
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
  })
  assert.equal(un.ok, false)
  assert.equal(un.kind, 'unauthorized')

  const secret = 'INTERNAL-SERVICE-BANNER-9f2a'
  const http = await discoverEndpointModels('https://api.example.com/v1', 'k', {
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => secret, json: async () => ({}) }),
  })
  assert.equal(http.ok, false)
  assert.ok(!http.error.includes(secret), '上游响应体不能进错误信息（否则就是 SSRF 读取原语）')

  const notJson = await discoverEndpointModels('https://api.example.com/v1', 'k', {
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('nope') } }),
  })
  assert.equal(notJson.kind, 'shape')

  const empty = await discoverEndpointModels('https://api.example.com/v1', 'k', {
    fetchImpl: async () => modelsResponse([]),
  })
  assert.equal(empty.kind, 'empty')

  const down = await discoverEndpointModels('https://api.example.com/v1', 'k', {
    fetchImpl: async () => { throw new Error('ECONNREFUSED') },
  })
  assert.equal(down.kind, 'network')
})

test('模型钉定 · 自定义端点绝不兜底 grok-4.5（实测自动默认会选到图像模型）', () => {
  const pool = [{ id: 'gpt-5.5' }, { id: 'grok-3-mini' }]
  // 不在池里 → null，让上层报错要求重选；绝不能返回 grok-4.5
  assert.equal(resolveEndpointModel('grok-4.5', pool), null)
  assert.equal(resolveEndpointModel('', pool), null, '空选择不许自动挑一个')
  assert.equal(resolveEndpointModel(null, pool), null)
  // 正例锚：池里有的必须能选中，否则上面全绿只是因为「永远返回 null」
  assert.equal(resolveEndpointModel('gpt-5.5', pool), 'gpt-5.5')
  assert.equal(resolveEndpointModel('grok-3-mini', pool), 'grok-3-mini')
  // 字符串数组形态也要认（存量 sub state 里存的是 {id} 对象，下发时是字符串）
  assert.equal(resolveEndpointModel('gpt-5.5', ['gpt-5.5']), 'gpt-5.5')
})

// ── v1.50.1：上下文窗口 ──────────────────────────────────────────────────
//
// 网关的 /models 不返回窗口大小，grok 在自定义端点模式下会落到兜底 256000。
// 用户填错要**明确拒绝**，不能静默改成默认——「我填了 500000 但它按 256000 跑」
// 这种失败没有任何外部信号，只表现为「它怎么老忘事」。

test('上下文窗口 · 空值合法（= 用引擎兜底），非法值必须拒绝而不是静默取默认', () => {
  for (const empty of ['', '   ', null, undefined]) {
    const r = normalizeContextWindow(empty)
    assert.equal(r.ok, true, `${JSON.stringify(empty)} 应视为「不设置」`)
    assert.equal(r.value, 0)
  }
  for (const bad of ['abc', '50万', '1e6', '-1', '3.5', '500_000', '999', '2000001', ' 12 34 ']) {
    const r = normalizeContextWindow(bad)
    assert.equal(r.ok, false, `${bad} 必须被拒绝`)
    assert.ok(r.error && r.error.length > 0, `${bad} 要给出可读的拒绝理由`)
  }
  // 正例锚：合法值必须原样通过，否则上面全绿也可能只是因为「什么都拒绝」
  assert.deepEqual(normalizeContextWindow('500000'), { ok: true, value: 500000 })
  assert.deepEqual(normalizeContextWindow(500000), { ok: true, value: 500000 })
  assert.deepEqual(normalizeContextWindow('1000'), { ok: true, value: 1000 })
  assert.deepEqual(normalizeContextWindow(' 262144 '), { ok: true, value: 262144 })
})

// ── v1.62.0 · 订阅 ⇄ 自定义接口 一键切换 ─────────────────────────────
// 守护重点：切换**只改 mode**——fields 里出现任何别的键（baseUrl/models/…）
// 都算破坏「配置双保留」拍板。负向每条都配一个必须放行的正例锚。

import { resolveChannelSwitch } from '../lib/grok-endpoint.mjs'

const FULL_CREDS = {
  xai: { refresh_token: 'r', access_token: 'a' },
  xaiEndpoint: { api_key: 'k'.repeat(12), base_url: 'https://api.example.com/v1' },
}
const EP_STATE = { mode: '', models: [{ id: 'grok-4.5' }], baseUrl: 'https://api.example.com/v1' }

test('切换 · 双凭据在场时两个方向都放行，且 fields 只含 mode', () => {
  const toEp = resolveChannelSwitch({ target: 'endpoint', creds: FULL_CREDS, subState: EP_STATE })
  assert.equal(toEp.ok, true)
  assert.deepEqual(toEp.fields, { mode: 'endpoint' }) // 只有 mode——多一个键都不行
  const toSub = resolveChannelSwitch({ target: 'subscription', creds: FULL_CREDS, subState: { ...EP_STATE, mode: 'endpoint' } })
  assert.equal(toSub.ok, true)
  assert.deepEqual(toSub.fields, { mode: '' })
})

test('切换 · 缺对应凭据必须拒绝（解绑过端点 / 从没绑过订阅）', () => {
  // 端点凭据被 clear 置 null → 切端点拒绝
  const noEp = resolveChannelSwitch({
    target: 'endpoint',
    creds: { xai: FULL_CREDS.xai, xaiEndpoint: null },
    subState: EP_STATE,
  })
  assert.equal(noEp.ok, false)
  assert.match(noEp.error, /先在「自定义接口地址」里绑定/)
  // 端点模型列表为空（旧数据被清）→ 也拒绝，不许切进一个跑不了的状态
  const noModels = resolveChannelSwitch({ target: 'endpoint', creds: FULL_CREDS, subState: { mode: '', models: [] } })
  assert.equal(noModels.ok, false)
  // 订阅凭据不存在 → 切订阅拒绝
  const noSub = resolveChannelSwitch({ target: 'subscription', creds: { xaiEndpoint: FULL_CREDS.xaiEndpoint }, subState: EP_STATE })
  assert.equal(noSub.ok, false)
  assert.match(noSub.error, /还没有绑定 grok 订阅/)
  // 未知目标
  assert.equal(resolveChannelSwitch({ target: 'both', creds: FULL_CREDS, subState: EP_STATE }).ok, false)
  // 正例锚：同样的 creds/subState 在合法 target 下必须放行
  assert.equal(resolveChannelSwitch({ target: 'subscription', creds: FULL_CREDS, subState: EP_STATE }).ok, true)
})

// ── v1.64.0 · 模型列表刷新的差异判定 ──────────────────────────────
//
// 判据按「每个阴性配一个阳性锚」写：`dropped:false` 有三种成因（模型还在 /
// 没选过 / 判定压根没跑），一个 `return {dropped:false}` 的空实现能让所有
// 阴性断言通过。所以每处 false 旁边都钉一个必须 true 的对照。
// 真实形状取自 2026-08-13 CPA 生产：绑定当天 26 个模型，网关后来加了 grok-4.6。

/** 抄生产形状：混排 {id,created} 对象与裸 string，两种都得吃。 */
const BEFORE_26 = ['grok-4.5', 'grok-4.3', 'gpt-5.5', 'grok-imagine-image']
const AFTER_27 = [
  { id: 'grok-4.5', created: 1 },
  { id: 'grok-4.6', created: 9 },
  { id: 'grok-4.3', created: 1 },
  { id: 'gpt-5.5', created: 1 },
  { id: 'grok-imagine-image', created: 1 },
]

test('刷新差异 · 网关新增 grok-4.6 → added 命中且 removed 为空', () => {
  const d = diffModelIds(BEFORE_26, AFTER_27, 'grok-4.5')
  assert.deepEqual(d.added, ['grok-4.6'], '新增的模型必须被认出来')
  // 阳性锚：removed 为空是真的「没删」，不是判定没跑 —— 下一个用例证明它会动
  assert.deepEqual(d.removed, [])
  assert.equal(d.total, 5)
  // 已选模型还在池子里 → 不能报 dropped（报了会把用户的选择白白清掉）
  assert.equal(d.dropped, false)
})

test('刷新差异 · 已选模型被网关下架 → dropped=true（对照：还在时必须 false）', () => {
  const after = AFTER_27.filter((m) => m.id !== 'grok-4.5')
  const gone = diffModelIds(BEFORE_26, after, 'grok-4.5')
  assert.equal(gone.dropped, true, '已选模型不在新列表里必须报 dropped')
  assert.deepEqual(gone.removed, ['grok-4.5'], 'removed 必须真的会动，否则上一条的空数组没有意义')
  // 同一份 after，换一个仍在池子里的已选 → 必须 false
  const stay = diffModelIds(BEFORE_26, after, 'gpt-5.5')
  assert.equal(stay.dropped, false)
})

test('刷新差异 · 没选过 ≠ 被下架（空 picked 一律 false）', () => {
  // 「从没选过」和「选的被下架了」是两种要对用户说不同话的状态，
  // 混成一个信号就没法解释到底发生了什么
  assert.equal(diffModelIds(BEFORE_26, AFTER_27, '').dropped, false)
  assert.equal(diffModelIds(BEFORE_26, AFTER_27, undefined).dropped, false)
  assert.equal(diffModelIds(BEFORE_26, AFTER_27, '   ').dropped, false)
  // 阳性锚：同一份数据里，真的选了个不存在的名字就必须 true
  assert.equal(diffModelIds(BEFORE_26, AFTER_27, 'grok-9').dropped, true)
})

test('刷新差异 · 空/脏输入不炸，且不谎报新增', () => {
  assert.deepEqual(diffModelIds(null, null, '').added, [])
  assert.deepEqual(diffModelIds(undefined, [], 'x').removed, [])
  // 列表里混进 null / 没有 id 的对象 → 过滤掉，不能变成一个空字符串模型
  const dirty = diffModelIds(['a'], [{ id: 'a' }, null, { created: 3 }, 'b'], 'a')
  assert.deepEqual(dirty.added, ['b'])
  assert.equal(dirty.total, 2)
})

test('刷新差异 · 首次绑定后无变化 → added/removed 双空（沉默成功也要能验）', () => {
  const same = diffModelIds(AFTER_27, AFTER_27, 'grok-4.6')
  assert.deepEqual(same.added, [])
  assert.deepEqual(same.removed, [])
  assert.equal(same.dropped, false)
  assert.equal(same.total, 5)
})
