// 权限缺口自助引导（2026-08-01）。
//
// 背景：某租户约日程连点三轮授权卡都没用——缺的权限应用侧压根没配，
// 而授权卡只能拿到「应用已配置权限」的子集。这个模块负责在那种情况下
// 把用户直接送到开发者后台，并给出按他实际缺口裁剪的导入 JSON。

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildConsoleGapOwnerCard,
  buildGuidance,
  buildImportJson,
  consoleUrl,
  domainLabel,
  renderGuidanceText,
  splitImportJsonByDomain,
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

// 2026-08-01 修正：这里原本断言「tenant 档给基线全量」，理由是 lark-cli 只能查
// user 档、平台无从得知 tenant 侧缺什么，宁可多给。真机实测推翻了它——
// 「缺 24 项 calendar」的场景生成了 24.3KB JSON，体积全是 tenant 那 668 项撑的，
// 而 sendCard 按 9000 字符切块，**被切开的 JSON 粘贴过去是残缺配置**。
// 现在按 user 缺口涉及的域收窄（同场景降到 1.9KB）。代价是用户下次用到别的域
// 可能要再跑一趟后台——但那时引导会再次触发并给出那个域，是可收敛的。
test('tenant 档按 user 缺口的域收窄——超出单卡容量的 JSON 等于没给', () => {
  const tenant = ['im:message:send_as_bot', 'docx:document:readonly']
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: MISSING, tenantScopes: tenant })
  // MISSING 只涉及 calendar/vc/im 三个域，docx 不该出现
  assert.deepEqual(g.importJson.scopes.tenant, ['im:message:send_as_bot'])
})

test('收窄不许漏：本次相关域的 tenant scope 一个都不能少', () => {
  // 收窄的风险是「窄过头」——把用户这次真正需要的 tenant 权限也滤掉了
  const tenant = [
    'calendar:calendar.event:create',
    'calendar:room:readonly',
    'vc:room:readonly',
    'hire:job:read', // 无关域，应被滤掉
  ]
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: MISSING, tenantScopes: tenant })
  assert.deepEqual(g.importJson.scopes.tenant, [
    'calendar:calendar.event:create',
    'calendar:room:readonly',
    'vc:room:readonly',
  ])
})

test('user 缺口为空时不收窄——调用方显式只要 tenant 档的场景', () => {
  const j = buildImportJson([], ['a:b:c', 'd:e:f'])
  assert.deepEqual(j.scopes.tenant, ['a:b:c', 'd:e:f'])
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

// ---- JSON 体积上限（2026-08-01 真机：新建 Bot 512 项里缺 510）----
// sendCard 按 9000 字符切块。JSON 被切开粘贴过去就是残缺配置，比不给更糟。

test('缺口在容量内 → 正常给 JSON', () => {
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: MISSING })
  assert.equal(g.oversized, false)
  assert.ok(g.importJson, '装得下就该给')
  assert.ok(g.jsonChars > 0)
})

function hugeMissing() {
  const out = []
  for (let d = 0; d < 42; d++) {
    for (let i = 0; i < 13; i++) out.push(`domain${d}:resource${i}:readonly`)
  }
  return out
}

test('缺口撑爆单卡 → JSON 照给，只换成文件通道', () => {
  // 真机形态：新建 Bot 应用侧只有 2 项，缺 510 项横跨 42 个域
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: hugeMissing() })
  assert.equal(g.deliverAsFile, true)
  assert.ok(g.importJson, 'JSON 永远要给到用户——超容量只改投递通道，不减内容')
  assert.equal(g.importJson.scopes.user.length, 546)
  assert.match(g.steps.join(' '), /文件/, '要说清 JSON 会以文件形式送达')
})

// 这条是安全断言，不是文案偏好：
// 「后台全选」会勾上 corehr / payroll / attendance / acs 等 11 个禁止域——
// 正是标准包特意排除的。曾经的 oversized 兜底就是这么建议的，等于让用户
// 先开一个隐私风险窗口，再让巡检去收拾。
test('任何情况下都不许建议「后台全选」', () => {
  for (const missing of [hugeMissing(), MISSING, ['calendar:room:readonly']]) {
    const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: missing })
    const text = renderGuidanceText(g)
    assert.doesNotMatch(text, /全选一次|全选最快/, '这会把人事/薪酬/门禁一起勾上')
    assert.doesNotMatch(g.steps.join(' '), /全选/)
  }
})

test('走文件时文案要说清文件在下一条，别让用户以为漏发了', () => {
  const text = renderGuidanceText(buildGuidance({ uid: 'u-x', appId: APP, missingInApp: hugeMissing() }))
  assert.doesNotMatch(text, /下面这段 JSON/, '内容不在卡里就不能说「下面」')
  assert.match(text, /文件/)
  assert.match(text, /别在后台用「全选」/, '要主动警告这个坑')
})

// ---- 文件发不出去时的降级：按域拆成多份完整 JSON ----

test('拆分后每一份都是可独立导入的完整 JSON', () => {
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: hugeMissing() })
  const parts = splitImportJsonByDomain(g.importJson, 8000)
  assert.ok(parts.length > 1, '这么大应该拆出多份')
  for (const p of parts) {
    assert.deepEqual(Object.keys(p.json), ['scopes'])
    assert.deepEqual(Object.keys(p.json.scopes).sort(), ['tenant', 'user'])
    assert.ok(p.json.scopes.user.length > 0)
    assert.equal(p.total, parts.length)
  }
})

test('拆分不丢项、不重复——用户导完所有份 = 完整清单', () => {
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: hugeMissing() })
  const parts = splitImportJsonByDomain(g.importJson, 8000)
  const merged = parts.flatMap((p) => p.json.scopes.user).sort()
  assert.deepEqual(merged, [...g.importJson.scopes.user].sort(), '合起来必须等于原清单')
  assert.equal(new Set(merged).size, merged.length, '不许有重复项')
})

test('拆分边界落在域上——一个域不许被劈成两半', () => {
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: hugeMissing() })
  const parts = splitImportJsonByDomain(g.importJson, 8000)
  const seen = new Map()
  for (const p of parts) {
    for (const d of new Set(p.json.scopes.user.map((s) => s.split(':')[0]))) {
      assert.ok(!seen.has(d), `域 ${d} 出现在多份里，被劈开了`)
      seen.set(d, p.part)
    }
  }
})

test('通道标记必须和真实体积一致——两个方向都不许错', () => {
  // 标错任一方向都会出事：
  //   没标却超了 → JSON 被 sendText 按 3500 切碎，粘贴过去是残缺配置
  //   标了却没超 → 白白让用户去下载附件，明明贴一下就行
  // 门槛是 3400（盯 sendText 的 3500 切块留余量），不是 sendCard 的 9000——
  // 2026-08-11 真机：门槛曾是 8000，7174 字符的 JSON 切成 3 条后全部废掉。
  const cases = [
    MISSING,
    ['calendar:calendar.event:create'],
    Array.from({ length: 200 }, (_, i) => `calendar:r${i}:read`),
    Array.from({ length: 600 }, (_, i) => `domain${i % 40}:r${i}:read`),
  ]
  for (const missing of cases) {
    const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: missing, tenantScopes: missing })
    assert.ok(g.importJson, 'JSON 任何情况下都要给')
    const chars = JSON.stringify(g.importJson, null, 2).length
    if (g.deliverAsFile) {
      assert.ok(chars > 3400, `${missing.length} 项才 ${chars} 字符，装得下却标了走文件`)
    } else {
      assert.ok(chars <= 3400, `${missing.length} 项 ${chars} 字符超了单条文本容量却没标走文件`)
    }
  }
})

test('单条文本门槛必须低于 sendText 的 3500 切块线（防回归到 8000）', () => {
  // 5100 字节左右的缺口：旧门槛(8000)判「装得下」走 sendText 被切成两条，
  // 新门槛(3400)必须判走文件。这条测试锁的就是那次生产事故的形态。
  const missing = Array.from({ length: 110 }, (_, i) => `contact:resource${i}:readonly`)
  const g = buildGuidance({ uid: 'u-x', appId: APP, missingInApp: missing })
  const chars = JSON.stringify(g.importJson, null, 2).length
  assert.ok(chars > 3400 && chars < 8000, `构造尺寸失效：${chars} 字符不在 3400–8000 死亡区间`)
  assert.equal(g.deliverAsFile, true, '3400–8000 区间的 JSON 必须走文件，走 sendText 会被 3500 切块')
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

// ── owner 摘要卡（P2b 事件驱动化，2026-08-03）───────────────────────────

test('owner 摘要卡：正常缺口形态含谁/缺口汇总/appId/权限页', () => {
  const g = buildGuidance({ uid: 'u-abc', appId: APP, missingInApp: MISSING })
  const card = buildConsoleGapOwnerCard({ userName: '张三', uid: 'u-abc', appId: APP, guidance: g })
  assert.equal(card.template, 'orange')
  assert.match(card.body, /张三（u-abc）/)
  assert.match(card.body, new RegExp(APP))
  assert.match(card.body, /缺口：/)
  assert.ok(card.body.includes(String(g.missingCount)), '缺口项数必须出现在摘要里')
  assert.match(card.body, /权限页：https:\/\/open\.feishu\.cn\//)
  assert.match(card.body, /24 小时内只提醒一次/)
})

test('owner 摘要卡：探测被元权限挡住时要说清「连自查都查不出」', () => {
  const g = buildGuidance({
    uid: 'u-x', appId: APP, missingInApp: [],
    blockedByScopes: ['admin:app.info:readonly'],
  })
  const card = buildConsoleGapOwnerCard({ userName: '', uid: 'u-x', appId: APP, guidance: g })
  assert.match(card.body, /连权限自查都被挡住/)
  assert.match(card.body, /admin:app\.info:readonly/)
  // 没有 userName 时退回 uid，不出现「（」空括号
  assert.match(card.body, /\*\*u-x\*\*/)
})

test('owner 摘要卡：guidance 缺 url 时退化为后台搜索指引，不留空行', () => {
  const card = buildConsoleGapOwnerCard({
    userName: '李四', uid: 'u-y', appId: APP,
    guidance: { summary: '日历(3)', missingCount: 3, url: '', urlFallback: `开发者后台搜索应用 ${APP} → 权限管理` },
  })
  assert.match(card.body, /开发者后台搜索应用/)
  assert.ok(!card.body.includes('undefined'), '任何字段缺失都不得渲染出 undefined')
})
