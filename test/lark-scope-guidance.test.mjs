// 权限缺口自助引导（2026-08-01）。
//
// 背景：某租户约日程连点三轮授权卡都没用——缺的权限应用侧压根没配，
// 而授权卡只能拿到「应用已配置权限」的子集。这个模块负责在那种情况下
// 把用户直接送到开发者后台，并给出按他实际缺口裁剪的导入 JSON。

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildGuidance,
  buildImportJson,
  consoleUrl,
  domainLabel,
  renderGuidanceText,
} from '../lib/lark-scope-guidance.mjs'

const APP = 'cli_aae1f1703278dbdf'
const MISSING = [
  'calendar:calendar.event:create',
  'calendar:calendar.event:update',
  'calendar:calendar.event:read',
  'calendar:room:readonly',
  'vc:room:readonly',
  'im:message:send_as_bot',
]

test('应用侧不缺 → 返回 null，不能把用户往后台赶', () => {
  // 这种情况是 token 没拿到，该走授权卡；送去后台是白跑一趟。
  assert.equal(buildGuidance({ uid: 'u-x', appId: APP, missingInApp: [] }), null)
  assert.equal(buildGuidance({ uid: 'u-x', appId: APP }), null)
})

test('生成直达链接', () => {
  assert.equal(consoleUrl(APP), `https://open.feishu.cn/app/${APP}/auth`)
})

test('appId 不合法时不给链接，也不能拼出个 404 送用户过去', () => {
  for (const bad of ['', null, undefined, 'not-an-app', 'cli_../../evil', 'cli_ 空格']) {
    assert.equal(consoleUrl(bad), null, `${bad} 不该拼出链接`)
  }
  const g = buildGuidance({ uid: 'u-x', appId: 'bogus', missingInApp: MISSING })
  assert.equal(g.url, null)
  assert.match(g.urlFallback, /开发者后台/, '没链接也要告诉用户怎么找')
})

test('导入 JSON 只含用户实际缺的项，不发全量', () => {
  // 给全量等于让用户自己在几百项里找差异。
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: MISSING })
  assert.deepEqual(g.importJson.scopes.user, [...MISSING].sort())
  assert.equal(g.importJson.scopes.user.length, 6)
})

test('tenant 档给基线全量——平台无从得知用户 tenant 侧缺什么', () => {
  // lark-cli 只能查 user 档（tokenType: user）。宁可多给，别让用户再跑一趟后台。
  const tenant = ['im:message:send_as_bot', 'docx:document:readonly']
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: MISSING, tenantScopes: tenant })
  assert.deepEqual(g.importJson.scopes.tenant, [...tenant].sort())
})

test('导入 JSON 结构符合飞书批量导入格式', () => {
  const j = buildImportJson(['a:b:c'], ['d:e:f'])
  assert.deepEqual(Object.keys(j), ['scopes'])
  assert.deepEqual(Object.keys(j.scopes).sort(), ['tenant', 'user'])
  // 去重且排序，两次生成结果必须一致（用户可能反复触发）
  assert.deepEqual(buildImportJson(['x:y', 'x:y']).scopes.user, ['x:y'])
})

test('按域聚合并降序，说人话不甩 scope 名', () => {
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: MISSING })
  assert.equal(g.domains[0].domain, 'calendar', '缺得最多的排最前')
  assert.equal(g.domains[0].count, 4)
  assert.equal(g.domains[0].label, '日历与日程')
  assert.match(g.summary, /日历与日程\(4\)/)
})

test('域太多时截断，但必须说出总数——否则用户以为就这几项', () => {
  const many = []
  for (const d of ['im', 'calendar', 'contact', 'mail', 'vc', 'docs', 'base', 'task', 'wiki']) {
    many.push(`${d}:x:read`)
  }
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: many, maxDomains: 3 })
  assert.equal(g.domainCount, 9)
  assert.match(g.summary, /等 9 个权限域/, '截断了就要说清共有多少')
})

test('未知域退回原名，不能显示 undefined', () => {
  assert.equal(domainLabel('some_new_domain'), 'some_new_domain')
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: ['brandnew:thing:read'] })
  assert.ok(!g.summary.includes('undefined'))
})

test('渲染文案：说清「点授权卡没用」，且不含任何凭据', () => {
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: MISSING })
  const text = renderGuidanceText(g)
  // 用户最容易走的弯路就是继续点授权卡，必须挡在前面
  assert.match(text, /点授权卡没用/)
  assert.match(text, /管理员审批/, '审批省不掉，别让用户以为提交完就好了')
  assert.ok(text.includes(g.url))
  // 隐私：这段话会发进飞书会话
  assert.ok(!/ou_[a-z0-9]{16,}/.test(text), 'open_id 不得出现')
  assert.ok(!/Bearer|token|secret/i.test(text), '凭据字样不得出现')
})

test('渲染空引导不炸', () => {
  assert.equal(renderGuidanceText(null), '')
})

// ---- 探测被元权限挡住（2026-08-01 真实形态）----
// 川哥在后台撤权后，连 `lark-cli auth scopes` 都返回 99991672：
// missing_scopes=[admin:app.info:readonly, application:application:self_manage]
// 此时 missingInApp 必然为空——平台连"缺什么"都查不出来。

test('探测被挡住 → 仍要出引导，不能因为 missingInApp 为空就沉默', () => {
  const g = buildGuidance({
    uid: 'u-x',
    appId: APP,
    missingInApp: [], // 查都查不了，自然是空
    blockedByScopes: ['admin:app.info:readonly', 'application:application:self_manage'],
  })
  assert.ok(g, '这种状态最需要引导，绝不能返回 null')
  assert.deepEqual(g.blockedByScopes, ['admin:app.info:readonly', 'application:application:self_manage'])
})

test('优先用飞书报文给的链接——它带预填 scope，比自拼的准', () => {
  const feishu = 'https://open.feishu.cn/page/scope-apply?clientID=cli_x&scopes=admin%3Aapp.info%3Areadonly'
  const g = buildGuidance({
    uid: 'u-x', appId: APP, missingInApp: MISSING, feishuConsoleUrl: feishu,
  })
  assert.equal(g.url, feishu, '有飞书给的就不该用自拼的')
})

test('飞书链接非法/非官方域 → 退回自拼，不能把用户送去外部地址', () => {
  for (const bad of ['http://evil.com/x', 'https://open.feishu.cn.evil.com/x', '', null, 123]) {
    const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: MISSING, feishuConsoleUrl: bad })
    assert.equal(g.url, `https://open.feishu.cn/app/${APP}/auth`, `${bad} 应被拒绝`)
  }
})

test('被挡住时的文案要先讲清「我连缺什么都查不到」', () => {
  const g = buildGuidance({
    uid: 'u-x', appId: APP, missingInApp: [],
    blockedByScopes: ['admin:app.info:readonly'],
  })
  const text = renderGuidanceText(g)
  assert.match(text, /连"你缺哪些权限"我都查不出来/)
  assert.match(text, /admin:app\.info:readonly/, '必须点名要补哪几项')
  assert.ok(!/ou_[a-z0-9]{16,}/.test(text))
})
