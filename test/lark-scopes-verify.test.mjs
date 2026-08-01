import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { evaluateScopes, describeScopes } from '../ops/verify-lark-scopes.mjs'
import {
  detectForbidden,
  resolveProfile,
  summarizeByDomain,
  loadBaseline,
  FORBIDDEN_DOMAINS,
} from '../ops/lark-scope-profiles.mjs'

const REQUIRED = [
  'calendar:calendar.event:create',
  'calendar:calendar.event:update',
  'calendar:calendar.event:read',
]

// lark-cli 会在 JSON 之前打一行进度提示，解析必须容忍它。
const SCOPES_PREFIX = 'Querying app scopes...\n\n'

function scopesJson(list) {
  return SCOPES_PREFIX + JSON.stringify({
    appId: 'cli_test',
    brand: 'feishu',
    tokenType: 'user',
    userScopes: list,
    count: list.length,
  })
}

function statusJson(scopeList, extra = {}) {
  return JSON.stringify({
    appId: 'cli_test',
    identities: {
      user: {
        status: 'ready',
        openId: 'ou_should_never_be_exposed',
        userName: '不该出现的名字',
        tokenStatus: 'ready',
        scope: scopeList.join(' '),
        ...extra,
      },
    },
  })
}

test('应用侧齐备且 token 齐备 → ok', () => {
  const r = evaluateScopes({
    uid: 'u-good',
    scopesText: scopesJson([...REQUIRED, 'im:message']),
    statusText: statusJson([...REQUIRED, 'im:message']),
    required: REQUIRED,
  })
  assert.equal(r.ok, true)
  assert.equal(r.reachable, true)
  assert.deepEqual(r.missingInApp, [])
  assert.deepEqual(r.grantableByReauth, [])
})

test('应用侧就没配 → 判 missingInApp，且不得误报成「重新授权可解决」', () => {
  // 这正是 2026-07-31 那个租户的真实形态：应用侧和 token 侧同时没有 calendar。
  // 关键在于不能建议用户去重点授权卡——点多少次都没用。
  const r = evaluateScopes({
    uid: 'u-bad',
    scopesText: scopesJson(['im:message', 'contact:user:search']),
    statusText: statusJson(['im:message', 'contact:user:search']),
    required: REQUIRED,
  })
  assert.equal(r.ok, false)
  assert.deepEqual(r.missingInApp, REQUIRED)
  assert.deepEqual(r.grantableByReauth, [], '应用侧没有的权限，不能算作重新授权能拿到')
})

test('应用侧有、token 没有 → 判 grantableByReauth（这种才该让用户重新授权）', () => {
  const r = evaluateScopes({
    uid: 'u-reauth',
    scopesText: scopesJson(REQUIRED),
    statusText: statusJson(['calendar:calendar.event:read']),
    required: REQUIRED,
  })
  assert.equal(r.ok, false)
  assert.deepEqual(r.missingInApp, [])
  assert.deepEqual(r.grantableByReauth, [
    'calendar:calendar.event:create',
    'calendar:calendar.event:update',
  ])
})

test('隐私底线：结果对象不得含 openId / userName / token 等原始字段', () => {
  const r = evaluateScopes({
    uid: 'u-priv',
    scopesText: scopesJson(REQUIRED),
    statusText: statusJson(REQUIRED),
    required: REQUIRED,
  })
  const dumped = JSON.stringify(r)
  assert.ok(!dumped.includes('ou_'), 'openId 不得进结果')
  assert.ok(!dumped.includes('不该出现的名字'), 'userName 不得进结果')
  assert.deepEqual(
    Object.keys(r).sort(),
    [
      'appId', 'appScopeCount', 'blockedByScopes', 'consoleUrl', 'forbidden',
      'grantableByReauth', 'missingByDomain', 'missingInApp', 'missingInToken',
      'ok', 'reachable', 'tokenScopeCount', 'tokenStatus', 'uid',
    ],
    '字段集合必须是白名单，新增字段需显式评估隐私影响',
  )
  // 2026-08-01 新增两字段的评估结论：
  //   blockedByScopes —— 纯 scope 名数组，无任何用户标识
  //   consoleUrl      —— 飞书给的申请页链接，含 clientID(appId)。appId 不是凭据
  //                      （需配 secret 才能用），且用户本来就要拿它去后台。
  //                      只取这一个字段，报文里的 log_id 等一概不带。
})

test('错误报文只提取白名单字段，不得夹带 log_id 等内部标识', () => {
  const errPayload = JSON.stringify({
    ok: false,
    error: {
      code: 99991672,
      console_url: 'https://open.feishu.cn/page/scope-apply?clientID=cli_x&scopes=admin%3Aapp.info%3Areadonly',
      missing_scopes: ['admin:app.info:readonly'],
      log_id: '20260801145704B37B7AC323847875C567',
      troubleshooter: 'https://open.feishu.cn/search?log_id=20260801145704B37B7AC323847875C567',
    },
  })
  const r = evaluateScopes({ uid: 'u-e', scopesText: errPayload, statusText: '', required: REQUIRED })
  assert.equal(r.reachable, false, '查不到就是查不到，不能因为拿到报文就算通')
  assert.ok(r.consoleUrl.includes('scope-apply'), '申请页链接要取到')
  assert.deepEqual(r.blockedByScopes, ['admin:app.info:readonly'])
  const dumped = JSON.stringify(r)
  assert.ok(!dumped.includes('20260801145704'), 'log_id 不得进结果')
  assert.ok(!dumped.includes('troubleshooter'), '排查链接不得进结果')
})

test('非官方域的 console_url 一律丢弃', () => {
  for (const bad of ['http://evil.com/x', 'https://open.feishu.cn.evil.com/x']) {
    const r = evaluateScopes({
      uid: 'u-e',
      scopesText: JSON.stringify({ ok: false, error: { console_url: bad } }),
      statusText: '',
      required: REQUIRED,
    })
    assert.equal(r.consoleUrl, null, `${bad} 应被拒绝`)
  }
  // 2026-08-01 新增 forbidden / missingByDomain 时按此断言要求逐个评估过：
  // 两者都只由 scope 名派生（域名 + 计数 + scope 名样本），不引入任何用户标识。
})

test('查询失败/未登录 → reachable=false，不能静默判成「齐备」', () => {
  // 空输出（CLI 报错或超时）时，两个集合都是空。
  // 若只看「required 是否都在集合里」会得出 missing=全部，但更该先告诉运维「查不到」。
  const r = evaluateScopes({ uid: 'u-dead', scopesText: '', statusText: '', required: REQUIRED })
  assert.equal(r.reachable, false)
  assert.equal(r.ok, false, '查不到绝不能算通过')
})

test('容忍 JSON 前的进度行与非 JSON 噪声', () => {
  const noisy = 'Querying app scopes...\n\nsome warning line\n' + JSON.stringify({
    appId: 'cli_test', userScopes: REQUIRED, count: 3,
  })
  const r = evaluateScopes({ uid: 'u-noise', scopesText: noisy, statusText: statusJson(REQUIRED), required: REQUIRED })
  assert.equal(r.appScopeCount, 3)
  assert.equal(r.ok, true)
})

test('自定义必备清单生效', () => {
  const r = evaluateScopes({
    uid: 'u-custom',
    scopesText: scopesJson(['im:message']),
    statusText: statusJson(['im:message']),
    required: ['im:message'],
  })
  assert.equal(r.ok, true)
})

// ---- 标准包与越权域（2026-08-01） ----

test('持有人事/薪酬域 → 判越权，且必备权限齐备也不能算 ok', () => {
  // 这是三个租户的真实形态：全选模板把 corehr/payroll 一起勾了进来，
  // 而必备权限恰好也是齐的。若 ok 只看 required，这类 App 会被报成「✅ 齐备」。
  const withHr = [...REQUIRED, 'corehr:compensation_archive:write', 'payroll:payment_details:read']
  const r = evaluateScopes({
    uid: 'u-hr',
    scopesText: scopesJson(withHr),
    statusText: statusJson(withHr),
    required: REQUIRED,
  })
  assert.deepEqual(r.missingInApp, [], '必备权限确实齐备')
  assert.equal(r.ok, false, '必备齐备但持有禁止域，仍不能判 ok')
  assert.deepEqual(r.forbidden.map((f) => f.domain).sort(), ['corehr', 'payroll'])
})

test('detectForbidden 按域聚合并给出人话原因', () => {
  const hits = detectForbidden([
    'corehr:employee:read',
    'corehr:leaves:read',
    'payroll:payment_details:read',
    'im:message', // 正常域不该被误报
  ])
  assert.equal(hits.length, 2)
  assert.equal(hits[0].domain, 'corehr', '按命中数降序')
  assert.equal(hits[0].count, 2)
  assert.ok(hits[0].why.length > 0, '必须带人话原因，否则运维看不懂该不该处理')
  assert.ok(!JSON.stringify(hits).includes('im:message'))
})

test('正常租户不触发越权告警（防止把所有人都标红）', () => {
  assert.deepEqual(detectForbidden(['im:message', 'calendar:calendar.event:create', 'base:app:read']), [])
})

test('禁止域清单覆盖 owner 自己都没有的那几类', () => {
  // owner 基线里 corehr/payroll/security_and_compliance/mdm 均为 0——
  // 租户持有它们只可能来自全选模板，不是业务需要。
  for (const d of ['corehr', 'payroll', 'security_and_compliance', 'mdm']) {
    assert.ok(d in FORBIDDEN_DOMAINS, `${d} 必须在禁止域清单里`)
  }
})

test('tenant-standard profile 能解析出非空清单，且不含任何禁止域', () => {
  const scopes = resolveProfile('tenant-standard')
  assert.ok(scopes.length > 200, `标准包应有两百多个 scope，实得 ${scopes.length}`)
  assert.deepEqual(detectForbidden(scopes), [], '标准包自身绝不能夹带禁止域')
})

test('标准包含川哥拍板要给的 contact/mail/vc，以及订会议室要的 room', () => {
  const scopes = new Set(resolveProfile('tenant-standard'))
  // 2026-08-01 拍板：公司内部同事，这三类都给，先把权限范围拉齐。
  assert.ok(scopes.has('contact:user.email:readonly'), 'contact 邮箱')
  assert.ok(scopes.has('contact:user.phone:readonly'), 'contact 手机号')
  assert.ok(scopes.has('mail:user_mailbox.message:send'), 'mail 发信')
  assert.ok(scopes.has('vc:reserve'), 'vc 预定')
  // 订会议室缺这两个就查不到房间——租户此前普遍缺失
  assert.ok(scopes.has('calendar:room:readonly'), '会议室查询')
  assert.ok(scopes.has('vc:room:readonly'), '视频会议室查询')
})

test('未知 profile 直接抛错，不静默退默认', () => {
  // 打错字若退回默认清单，会得到一份「全绿」报告——最危险的假阴性。
  assert.throws(() => resolveProfile('tenant-standrd'), /未知 profile/)
})

test('meeting-room profile 比 calendar-min 多出会议室相关权限', () => {
  const min = new Set(resolveProfile('calendar-min'))
  const room = new Set(resolveProfile('meeting-room'))
  for (const s of min) assert.ok(room.has(s), `meeting-room 应包含 calendar-min 的 ${s}`)
  assert.ok(room.size > min.size)
  assert.ok(room.has('calendar:room:readonly'))
})

test('基线数据文件不得含 appId / openId / 租户绝对路径', () => {
  const b = loadBaseline()
  // 两档都要扫，别只扫 user 档就宣布干净
  const dumped = JSON.stringify(b.scopes) + JSON.stringify(b.byDomain) + JSON.stringify(b.tenant)
  assert.ok(!/cli_[a-z0-9]{10,}/.test(dumped), 'appId 不得入库')
  assert.ok(!/ou_[a-z0-9]{20,}/.test(dumped), 'openId 不得入库')
  assert.ok(!dumped.includes('/srv/h-platform'), '租户绝对路径不得入库')
  // 锚：确认上面三条不是在空字符串上跑的
  assert.ok(dumped.length > 5000, `扫描面必须非空，实得 ${dumped.length} 字符`)
})

test('基线两档的证据等级必须写在数据里', () => {
  // user 档是 lark-cli 实测的，tenant 档只是申请配置——lark-cli 查不到 tenant 档。
  // 混着放会让读的人以为都经过验证，据此下的结论就是错的。
  const b = loadBaseline()
  assert.match(b.user.evidence, /已验证/)
  assert.match(b.tenant.evidence, /未验证/)
  assert.ok(b.tenant.total > 0 && b.user.total > 0)
  // 顶层 scopes 指 user 档（profiles.resolve 依赖），不能悄悄变成两档合并
  assert.deepEqual(b.scopes, b.user.scopes, '顶层 scopes 必须等于 user 档')
})

test('基线两档都不得含禁止域', () => {
  const b = loadBaseline()
  assert.deepEqual(detectForbidden(b.scopes), [], 'user 档混入禁止域')
  assert.deepEqual(detectForbidden(b.tenant.scopes), [], 'tenant 档混入禁止域')
  // 锚：确认 detectForbidden 在这批数据上是能工作的
  assert.equal(detectForbidden([...b.scopes, 'corehr:employee:read']).length, 1)
})

test('长清单必须按域压缩，不能平铺刷屏', () => {
  // 真机第一版就栽在这：按标准包对标时「待重新授权」有 150+ 项，平铺后占满整屏，
  // 而末段全是 read/readonly 这类无区分度的后缀，等于没有信息。
  const many = [
    ...Array.from({ length: 20 }, (_, i) => `calendar:x${i}:readonly`),
    ...Array.from({ length: 12 }, (_, i) => `mail:y${i}:read`),
  ]
  const out = describeScopes(many)
  assert.equal(out, 'calendar×20 mail×12')
  assert.ok(out.length < 40, `摘要必须短，实得 ${out.length} 字符`)
})

test('短清单仍平铺具体名字（calendar-min 那种精确场景要看得见是哪个）', () => {
  assert.equal(
    describeScopes(['calendar:calendar.event:create', 'calendar:calendar.event:update']),
    'create,update',
  )
})

test('summarizeByDomain 按域降序聚合', () => {
  const s = summarizeByDomain(['calendar:a', 'calendar:b', 'calendar:c', 'mail:x', 'mail:y', 'vc:z'])
  assert.deepEqual(s, [
    { domain: 'calendar', count: 3 },
    { domain: 'mail', count: 2 },
    { domain: 'vc', count: 1 },
  ])
})

// 巡检输出不许被静默截断（2026-08-01 实测）。
//
// verify-lark-scopes 结尾用 process.exit(code)。stdout 是**管道**时写入是异步的，
// process.exit 会丢掉未 flush 的部分——11 个租户的 --json 恰好在 65503 字节
// （64KB 缓冲）处被腰斩，而退出码仍是正常的 1（「有租户不达标」）。
// 下游 JSON.parse 才报 Unterminated string。
//
// 最危险的地方在于：**被截断的巡检结果和正常结束长得一模一样**，
// 「没发现问题」和「没读完数据」无法区分。重定向到文件时不触发
// （文件写入同步），所以只在管道场景暴露——而管道正是脚本化调用的常态。

test('主入口用 exitCode 而非 process.exit——否则大输出走管道会被腰斩', async () => {
  const src = await fs.readFile(new URL('../ops/verify-lark-scopes.mjs', import.meta.url), 'utf8')
  const tail = src.slice(-1200)
  assert.match(tail, /process\.exitCode = code/)
  assert.doesNotMatch(tail, /\.then\(\(code\) => process\.exit\(code\)\)/)
})

test('大输出经管道必须完整——64KB 是曾经的腰斩点', async () => {
  // 用一个真的会超过 64KB 的输出验证：光断言「有输出」测不出截断，
  // 必须断言**尾部完整**（能 JSON.parse 才算读完）。
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const run = promisify(execFile)
  const script = `
    const big = { items: Array.from({ length: 4000 }, (_, i) => 'scope:resource' + i + ':readonly') }
    console.log(JSON.stringify(big, null, 2))
    process.exitCode = 1
  `
  const { stdout } = await run(process.execPath, ['-e', script]).catch((e) => ({ stdout: e.stdout || '' }))
  assert.ok(stdout.length > 65_536, `样本必须超过 64KB 才测得到截断，实际 ${stdout.length}`)
  const parsed = JSON.parse(stdout) // 截断了这里就抛
  assert.equal(parsed.items.length, 4000, '尾部丢失说明仍在截断')
})
