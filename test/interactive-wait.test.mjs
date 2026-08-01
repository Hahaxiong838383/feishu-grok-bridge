import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createOutputPublisher,
  extractUserActionRequest,
  inferLarkAuthorization,
} from '../lib/interactive-wait.mjs'

test('识别 901 秒真机根因并提取可送达的授权动作', () => {
  const samples = [
    'lark-cli 还没配置，我需要先发起飞书应用授权。https://open.feishu.cn/page/cli?user_code=ABCD-EFGH',
    '准备执行 lark-cli config init --new，请打开 https://open.feishu.cn/page/cli?user_code=IJKL-MNOP&from=cli 完成授权',
  ]
  for (const sample of samples) {
    const request = extractUserActionRequest(sample)
    assert.equal(request.kind, 'feishu_cli_auth')
    assert.equal(request.url, '')
    assert.equal(request.detectedLegacyUrl, true)
    assert.match(request.message, /当前机器人/)
    assert.equal(request.recommend, true)
  }
})

test('普通 Kimi 输出不误杀', () => {
  for (const sample of ['正在读取文件', '已完成通讯录数据整理', 'OAuth 设计方案如下']) {
    assert.equal(extractUserActionRequest(sample), null)
  }
})

test('识别新版当前 Bot 直授权地址', () => {
  const request = extractUserActionRequest(
    'lark-cli 需要用户身份授权：https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=flow&user_code=ABCD-EFGH',
  )
  assert.equal(request.kind, 'feishu_cli_auth')
  assert.match(request.url, /^https:\/\/accounts\.feishu\.cn\/oauth\/v1\/device\/verify\?/)
})

test('从 lark-cli 命令与错误提示推断其他业务域和精确 scope', () => {
  assert.deepEqual(
    inferLarkAuthorization('lark-cli calendar +list --as user，需要 lark-cli auth login --domain calendar,task'),
    { domains: ['calendar', 'task'], scopes: [], recommend: false },
  )
  assert.deepEqual(
    inferLarkAuthorization('missing required scope: wiki:wiki:readonly；run lark-cli auth login --scope "wiki:wiki:readonly"'),
    { domains: [], scopes: ['wiki:wiki:readonly'], recommend: false },
  )
  assert.deepEqual(
    inferLarkAuthorization('需要访问多维表格，请完成授权'),
    { domains: ['base'], scopes: [], recommend: false },
  )
})

test('授权动作只推一次，stdout 进度可持续更新', async () => {
  const progress = []
  const actions = []
  const publish = createOutputPublisher({
    onProgress: (text) => progress.push(text),
    onUserActionRequired: (request) => actions.push(request),
  })
  publish('正在查询')
  publish('正在查询\n请打开 https://open.feishu.cn/page/cli?user_code=ABCD-EFGH，lark-cli 未配置需授权')
  publish('重复输出 https://open.feishu.cn/page/cli?user_code=ABCD-EFGH，lark-cli 未配置需授权')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(progress.length, 3)
  assert.equal(actions.length, 1)
  assert.equal(actions[0].kind, 'feishu_cli_auth')
})


// ── 域名/scope 白名单（2026-07-31 真机事故：产品专家撞墙但拿不到授权卡）────────
// 根因：域名是从 Bot 的**自然语言正文**里正则抠出来的，措辞一变就带脏字，
// broker 拿它去调 CLI → exit 2 → 起不了流 → 用户只看到一张没按钮的通用提示。
test('措辞带 markdown/中文标点时，域名仍要抠干净', () => {
  const cases = [
    '执行 lark-cli auth login --domain slides 获得 device_code',
    '执行 \`lark-cli auth login --domain slides\` 获得device_code',
    '已启动slides域user授权流程（lark-cli auth login --domain slides）。',
    '已启动（auth login --domain slides）。又 \`auth login --domain slides\` 拿到 url',
  ]
  for (const text of cases) {
    const plan = inferLarkAuthorization(text)
    assert.deepEqual(plan.domains, ['slides'], `脏值没削干净: ${text.slice(0, 30)}`)
    assert.equal(plan.recommend, false)
  }
})

test('认不出的域名要丢掉并退回 --recommend，绝不把脏值送进 CLI', () => {
  const plan = inferLarkAuthorization('auth login --domain notarealdomain')
  assert.deepEqual(plan.domains, [])
  assert.equal(plan.recommend, true, '认不出就该退回 recommend，而不是带着脏值去调 CLI')
})

test('scope 也要过形状校验', () => {
  assert.deepEqual(
    inferLarkAuthorization('auth login --scope "slides:presentation:read"').scopes,
    ['slides:presentation:read'],
  )
  assert.deepEqual(inferLarkAuthorization('auth login --scope 这不是scope）。').scopes, [])
})

// ---- 授权墙的域推断要看整个任务的输出，不只是墙那一段（2026-08-01 真机）----
// grok 明明先跑了 `lark-cli calendar +agenda`，撞墙时卡上却是 mode=recommend、
// 域为空，于是引导甩出全部 374 项缺口，而不是日历那 24 项。原因是授权墙那段
// 输出（tail 6000）里只有 device code，说明「要什么权限」的调用在更前面。

test('域从累积上下文推断——墙那一段只有 device code', () => {
  const context = [
    '$ lark-cli calendar +agenda --start 2026-08-03 --end 2026-08-10',
    'Error: permission denied',
  ].join('\n')
  const wall =
    'Open https://accounts.feishu.cn/oauth/v1/device/verify?user_code=ABCD1234 to authorize'
  const withCtx = extractUserActionRequest(wall, { context })
  assert.deepEqual(withCtx.domains, ['calendar'], '有上下文时应推出 calendar')
  assert.equal(withCtx.recommend, false, '推出域了就不该再退回 recommend')

  const without = extractUserActionRequest(wall)
  assert.deepEqual(without.domains, [], '没有上下文时推不出——这正是修复前的形态')
  assert.equal(without.recommend, true)
})

test('累积上下文里的脏域名仍要被白名单挡掉', () => {
  // 上下文变大 = 抠到脏值的机会也变大，白名单不能因此松掉
  const context = 'lark-cli slides`）。 something\nlark-cli calendar +agenda'
  const wall = 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=X1'
  const req = extractUserActionRequest(wall, { context })
  assert.ok(req.domains.includes('calendar'))
  assert.ok(!req.domains.some((d) => /[^a-z_]/.test(d)), `脏域名漏进来了：${req.domains}`)
})

test('publisher 跨块累积——域出现在第一块，墙出现在第三块', async () => {
  let captured = null
  const publish = createOutputPublisher({
    onUserActionRequired: (r) => { captured = r },
  })
  publish('$ lark-cli calendar +agenda --start 2026-08-03\n', '')
  publish('fetching...\n', '')
  publish('https://accounts.feishu.cn/oauth/v1/device/verify?user_code=ZZ9\n', '')
  await new Promise((r) => setTimeout(r, 0))
  assert.ok(captured, '应触发授权请求')
  assert.deepEqual(captured.domains, ['calendar'], '第一块里的域必须还记得')
})
