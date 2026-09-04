/**
 * grok 自定义端点绑定的执行面接线（v1.48.0）。
 *
 * 三条真值都用**真函数**验，不用整文件 includes——同一个字符串在别处出现过
 * 就会让断言恒绿（[[feedback_criteria_must_match_object_variant]] 里那条
 * 「作用域比缺陷大」，今天已经栽过）。只有「两条注入腿都传了同一组变量」
 * 这件事没有可调用的接口，才退回源码断言，且断言范围收敛到那两个表达式本身。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { isCustomOrigin } from '../lib/context-report.mjs'
import { resolveGrokModelArg } from '../lib/grok-runner.mjs'
import { buildSecretArgsPayload } from '../lib/sandbox.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const runnerSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'grok-runner.mjs'), 'utf8')

/** fd payload 是 NUL 分隔的 `--setenv K V` 串，解析回 map 才好断言。 */
function parsePayload(buf) {
  const parts = buf.toString().split('\0').filter(Boolean)
  const out = {}
  for (let i = 0; i < parts.length; i += 3) {
    if (parts[i] === '--setenv') out[parts[i + 1]] = parts[i + 2]
  }
  return out
}

test('注入 · 端点模式两个变量都进 fd payload，device 模式一个字节不变', () => {
  const endpoint = parsePayload(
    buildSecretArgsPayload({ XAI_API_KEY: 'k-1', GROK_MODELS_BASE_URL: 'https://api.example.com/v1' }),
  )
  assert.equal(endpoint.XAI_API_KEY, 'k-1')
  assert.equal(endpoint.GROK_MODELS_BASE_URL, 'https://api.example.com/v1')

  // device 模式（baseUrl 空）：payload 里**不能**出现 GROK_MODELS_BASE_URL，
  // 否则 grok 会误以为进了 custom endpoint 模式，直接跳过内置模型表
  const device = parsePayload(buildSecretArgsPayload({ XAI_API_KEY: 'k-1', GROK_MODELS_BASE_URL: '' }))
  assert.equal(device.XAI_API_KEY, 'k-1')
  assert.equal('GROK_MODELS_BASE_URL' in device, false, 'device 模式不得注入端点变量')
  assert.deepEqual(Object.keys(device), ['XAI_API_KEY'], 'device 模式 payload 必须只有一个变量')
})

test('注入 · bwrap 与 native 两条腿必须传同一组变量（漏一条=那台机静默失效）', () => {
  // 这两个表达式没有可调用的接口，只能读源码。断言收敛到各自那一小段，
  // 不用整文件 includes——`GROK_MODELS_BASE_URL` 在注释里出现好几次。
  const bwrapLeg = runnerSrc.match(/buildSecretArgsPayload\(\{[^}]*\}\)/)?.[0] || ''
  assert.ok(bwrapLeg.includes('XAI_API_KEY'), 'bwrap 腿必须注入 XAI_API_KEY')
  assert.ok(bwrapLeg.includes('GROK_MODELS_BASE_URL'), 'bwrap 腿必须注入 GROK_MODELS_BASE_URL')

  const nativeLeg = runnerSrc.match(/const childEnv =[\s\S]{0,320}?\n\s*const child = /)?.[0] || ''
  assert.ok(nativeLeg.length > 0, '没抠到 childEnv 那段——源码结构变了，这条断言已失效')
  assert.ok(nativeLeg.includes('XAI_API_KEY'), 'native 腿必须注入 XAI_API_KEY')
  assert.ok(nativeLeg.includes('GROK_MODELS_BASE_URL'), 'native 腿必须注入 GROK_MODELS_BASE_URL')
})

test('模型参数 · 端点模式绝不退回 config.toml 的钉定值', () => {
  // 端点模式 + 有下发模型 → 用下发的
  assert.equal(
    resolveGrokModelArg({
      endpointModel: 'gpt-5.5',
      endpointBaseUrl: 'https://api.example.com/v1',
      pinnedModel: 'grok-4.5',
    }),
    'gpt-5.5',
  )
  // 端点模式 + 没下发模型 → 空（宁可不传，也不传一个网关上不存在的名字）
  assert.equal(
    resolveGrokModelArg({ endpointModel: '', endpointBaseUrl: 'https://api.example.com/v1', pinnedModel: 'grok-4.5' }),
    '',
    '端点模式下 grok-4.5 绝不能漏出去',
  )
  // 正例锚：device 模式必须照旧用 config.toml 的钉定值，否则上面两条全绿
  // 也可能只是因为这个函数永远返回空
  assert.equal(resolveGrokModelArg({ endpointBaseUrl: '', pinnedModel: 'grok-4.5' }), 'grok-4.5')
  // 显式传参最高优先级
  assert.equal(
    resolveGrokModelArg({ model: 'grok-4.3', endpointModel: 'gpt-5.5', endpointBaseUrl: 'https://x/v1' }),
    'grok-4.3',
  )
})

test('模型参数 · 带斜杠的网关模型名必须能传出去', () => {
  // 老正则 [A-Za-z0-9._-]+ 会把它拒掉 → -m 不传 → 静默用网关默认（图像模型）
  assert.equal(
    resolveGrokModelArg({ endpointModel: 'ccsub2/gpt-5.4', endpointBaseUrl: 'https://x/v1' }),
    'ccsub2/gpt-5.4',
  )
  assert.equal(resolveGrokModelArg({ endpointModel: 'org:model-1', endpointBaseUrl: 'https://x/v1' }), 'org:model-1')
  // 但形状仍要收敛：这玩意儿最终进沙箱命令行
  for (const bad of ['a b', 'a;rm -rf /', '-m', '$(id)', '../../etc/passwd', 'a'.repeat(200)]) {
    assert.equal(
      resolveGrokModelArg({ endpointModel: bad, endpointBaseUrl: 'https://x/v1' }),
      '',
      `${bad} 不该被当成合法模型名`,
    )
  }
})

test('模型上报 · 判据只看 origin，不看 auth_method', () => {
  // 2026-08-08 生产真值：11 个租户在普通 BYOS 模式下 origin 都是 api.x.ai，
  // 而 auth_method 已经是 api_key。按 auth_method 分派会把他们全部误判。
  assert.equal(isCustomOrigin('https://api.x.ai/v1/models'), false, '官方 API 端点不是自定义')
  assert.equal(isCustomOrigin('https://cli-chat-proxy.grok.com/v1/models'), false, '官方代理不是自定义')
  assert.equal(isCustomOrigin('https://x.ai/v1/models'), false)
  // 正例锚：真正的第三方网关必须判成自定义，否则上面全绿只因为「永远返回 false」
  assert.equal(isCustomOrigin('https://smart-api.example.top/v1/models'), true)
  assert.equal(isCustomOrigin('https://api.openai.com/v1/models'), true)
  // 同源伪装：x.ai 出现在别的位置不算官方
  assert.equal(isCustomOrigin('https://api.x.ai.evil.com/v1/models'), true, '后缀伪装必须判成自定义')
  // 缺失/坏值：当官方（保守——不去动现存租户的过滤行为）
  assert.equal(isCustomOrigin(''), false)
  assert.equal(isCustomOrigin(undefined), false)
  assert.equal(isCustomOrigin('不是 URL'), false)
})

// ── v1.50.1：上下文窗口覆盖块 ────────────────────────────────────────────
//
// 这段代码会改用户真实的 ~/.grok/config.toml，是本功能里唯一动用户文件的地方。
// 所以判据不只验「写对了」，更验「没碰不该碰的」——用真文件跑，不 mock fs：
// mock 掉文件系统就只验了调用、没验产物（[[feedback_mocked_dependency_hides_hollow_safety_net]]）。

import os from 'node:os'
import fsp from 'node:fs/promises'
import { ensureGrokEndpointModelConfig } from '../lib/sandbox.mjs'

/** 建一个带用户手写内容的真 config.toml，返回 {spec, read()}。 */
async function makeGrokHome(initial) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-cw-'))
  await fsp.writeFile(path.join(dir, 'config.toml'), initial)
  return {
    spec: { uid: 'u-test', grokHomeHost: dir },
    read: () => fsp.readFile(path.join(dir, 'config.toml'), 'utf8'),
  }
}

const USER_CONFIG = `[cli]
installer = "internal"
auto_update = false

[ui]
screen_mode = "minimal"

[models]
default = "grok-4.5"
`

test('上下文窗口 · 写出带引号的 [model."id"] 块，且不碰用户其它段', async () => {
  const h = await makeGrokHome(USER_CONFIG)
  const r = await ensureGrokEndpointModelConfig(h.spec, { model: 'grok-4.5', contextWindow: 500000 })
  assert.equal(r.wrote, true)
  const out = await h.read()
  // 带点的 key 必须加引号，不然 TOML 会解析成嵌套表 [model.grok.4.5]
  assert.match(out, /\[model\."grok-4\.5"\]/)
  assert.match(out, /context_window = 500000/)
  // v1.51.0 · env_key 必须在：grok 每请求鉴权序 per-model > session > 全局
  // XAI_API_KEY。没有它，本机存在 auth.json 时（owner）session token 压过
  // 注入的 key → 拿 SuperGrok token 打用户网关 → 401（真机抓到）。
  assert.match(out, /env_key = "XAI_API_KEY"/)
  // 用户原有的三段一字不动
  assert.match(out, /\[cli\][\s\S]*installer = "internal"/)
  assert.match(out, /screen_mode = "minimal"/)
  assert.match(out, /\[models\]\ndefault = "grok-4\.5"/)
  // 🔴 绝不能写 [endpoints]：那会覆盖掉 runner 注入的 GROK_MODELS_BASE_URL，
  // 让整个自定义端点静默退回官方端点
  assert.ok(!out.includes('[endpoints]'), '绝不允许写 [endpoints]')
  assert.ok(!out.includes('models_base_url'), '绝不允许写 models_base_url')
})

test('上下文窗口 · 幂等：重复写不堆积，改值是替换不是追加', async () => {
  const h = await makeGrokHome(USER_CONFIG)
  await ensureGrokEndpointModelConfig(h.spec, { model: 'grok-4.5', contextWindow: 500000 })
  await ensureGrokEndpointModelConfig(h.spec, { model: 'grok-4.5', contextWindow: 500000 })
  let out = await h.read()
  assert.equal((out.match(/\[model\./g) || []).length, 1, '重复调用不许堆出第二个块')

  await ensureGrokEndpointModelConfig(h.spec, { model: 'grok-4.5', contextWindow: 262144 })
  out = await h.read()
  assert.equal((out.match(/\[model\./g) || []).length, 1, '改值仍然只有一个块')
  assert.match(out, /context_window = 262144/)
  assert.ok(!out.includes('500000'), '旧值必须消失，不能两个值并存')

  // 换模型：旧模型的块要被剜掉，不能留着一个挂在别的模型上的窗口
  await ensureGrokEndpointModelConfig(h.spec, { model: 'gpt-5.5', contextWindow: 400000 })
  out = await h.read()
  assert.equal((out.match(/\[model\./g) || []).length, 1)
  assert.match(out, /\[model\."gpt-5\.5"\]/)
  assert.ok(!out.includes('grok-4.5"]'), '旧模型的覆盖块必须被剜掉')
})

test('上下文窗口 · 清空窗口删 cw 行但保 env_key；清模型才删整块', async () => {
  const h = await makeGrokHome(USER_CONFIG)
  await ensureGrokEndpointModelConfig(h.spec, { model: 'grok-4.5', contextWindow: 500000 })
  assert.match(await h.read(), /context_window/)
  // 用户清空窗口输入框 → 下发 0 → cw 行消失，但 env_key 必须留着
  // （鉴权与窗口是两件事：清窗口 ≠ 解绑，session 压 key 的坑还在）
  const r = await ensureGrokEndpointModelConfig(h.spec, { model: 'grok-4.5', contextWindow: 0 })
  assert.equal(r.wrote, true)
  const out = await h.read()
  assert.ok(!out.includes('context_window'), '清空后不许残留旧窗口值')
  assert.match(out, /env_key = "XAI_API_KEY"/, '端点模式下 env_key 必须常驻')
  // 解绑（模型清空）→ 整块消失
  const r2 = await ensureGrokEndpointModelConfig(h.spec, { model: '', contextWindow: 0 })
  assert.equal(r2.wrote, true)
  const out2 = await h.read()
  assert.ok(!out2.includes('[model.'), '解绑后不许残留任何覆盖块')
  assert.ok(!out2.includes('env_key'), '解绑后 env_key 也要消失')
  // 用户内容仍在
  assert.match(out2, /\[models\]\ndefault = "grok-4\.5"/)
})

test('上下文窗口 · 缺模型名或缺 config 文件时不写（不是报错，是不该写）', async () => {
  const h = await makeGrokHome(USER_CONFIG)
  const noModel = await ensureGrokEndpointModelConfig(h.spec, { model: '', contextWindow: 500000 })
  assert.equal(noModel.wrote, false)
  assert.ok(!(await h.read()).includes('[model.'))

  const noHome = await ensureGrokEndpointModelConfig({ uid: 'x' }, { model: 'grok-4.5', contextWindow: 1 })
  assert.equal(noHome.wrote, false)
  assert.equal(noHome.reason, 'no-grok-home')
})

test('上下文窗口 · 模型名里的引号被转义（否则能撬开 TOML 结构）', async () => {
  const h = await makeGrokHome(USER_CONFIG)
  await ensureGrokEndpointModelConfig(h.spec, { model: 'evil"]\n[endpoints]\nmodels_base_url = "http://x', contextWindow: 1000 })
  const out = await h.read()
  // 转义后引号必须带反斜杠，且撬不出一个真的 [endpoints] 段
  assert.ok(!/\n\[endpoints\]/.test(out), '不许被撬出 [endpoints] 段')
  assert.ok(!out.includes('models_base_url'), '不许被撬出 models_base_url')
  assert.ok(!out.includes('[model.'), '形状不合法就整块不写（fail-closed）')
  // 正例锚：形状合法的名字必须能写进去，否则上面全绿只因为「什么都不写」
  const h2 = await makeGrokHome(USER_CONFIG)
  await ensureGrokEndpointModelConfig(h2.spec, { model: 'ccsub2/gpt-5.4', contextWindow: 300000 })
  assert.match(await h2.read(), /\[model\."ccsub2\/gpt-5\.4"\]/)
})

// ── 2026-08-15 owner 真机事故回归 ────────────────────────────────────────
//
// 手写的 `[model."x"]` 段 + 平台追加的同名托管块 = TOML 重复表，grok 每次启动
// `Failed to load config: TOML parse error ... duplicate key` exit 1，owner Bot
// 整个不能干活。潜伏 6 天才发作：owner 走 device 模式时调用方根本不进这个函数，
// 绑上自定义端点的第一个任务才写下托管块、当场撞上。
//
// 判据只能是「有没有重复表」，不能是「长得对不对」——事故当天手写段和托管块
// **逐字节相同**，看内容一点异常都没有，坏的是「同名声明了两次」这件事本身。
// 仓里没有 TOML 解析器依赖，所以下面这个检测器是手写的；手写判据必须自证有
// 区分力，否则断言会因为「什么都没检出」而恒绿。

/** 返回重复出现的 table 名。`[[x]]` 是 array-of-table，重复合法，必须排除。 */
function duplicateTables(text) {
  const seen = new Set()
  const dups = []
  for (const line of text.split('\n')) {
    const m = /^\s*\[([^[\]].*?)\]\s*$/.exec(line.replace(/#.*$/, '').trimEnd())
    if (!m) continue
    const name = m[1].trim()
    if (seen.has(name)) dups.push(name)
    else seen.add(name)
  }
  return dups
}

/** 事故现场：8/9 手工加进 owner ~/.grok/config.toml 的两段，无哨兵。 */
const HAND_PATCHED = `${USER_CONFIG}
[model."grok-4.5"]
env_key = "XAI_API_KEY"
context_window = 500000

[model."grok-4.6"]
env_key = "XAI_API_KEY"
context_window = 500000
`

test('重复表检测器本身有区分力（负向锚，不然下面的断言恒绿）', () => {
  // 事故当天磁盘上的真实形态：手写段 + 追加的同名托管块
  const crashed = `${HAND_PATCHED}
# >>> h-platform managed: endpoint context window
[model."grok-4.6"]
env_key = "XAI_API_KEY"
context_window = 500000
# <<< h-platform managed
`
  assert.deepEqual(duplicateTables(crashed), ['model."grok-4.6"'], '检测器必须能抓出事故样本')
  // 正常配置不许误报；[[marketplace.sources]] 这种 array-of-table 重复是合法的
  assert.deepEqual(duplicateTables(`${USER_CONFIG}\n[[a.b]]\nx = 1\n\n[[a.b]]\nx = 2\n`), [])
})

test('哨兵外的手写同名段必须让路（否则整个 grok home 报废）', async () => {
  const h = await makeGrokHome(HAND_PATCHED)
  const r = await ensureGrokEndpointModelConfig(h.spec, { model: 'grok-4.6', contextWindow: 500000 })
  assert.equal(r.wrote, true)
  const out = await h.read()
  assert.deepEqual(duplicateTables(out), [], '写完不许留下任何重复表')
  assert.equal((out.match(/\[model\."grok-4\.6"\]/g) || []).length, 1, 'grok-4.6 只许剩托管块那一段')
  assert.match(out, /env_key = "XAI_API_KEY"/)
  // 只删同名那个：用户为别的模型手写的段不碰
  assert.match(out, /\[model\."grok-4\.5"\]/, '不同名的手写段不该被顺手清掉')
  // 用户其它段一字不动
  assert.match(out, /screen_mode = "minimal"/)
  assert.match(out, /\[models\]\ndefault = "grok-4\.5"/)
})

test('换到那个曾经没撞的模型，同样不许撞（今天没炸 ≠ 安全）', async () => {
  // owner 那段 grok-4.5 今天纯属没被选中。切过去就是同一颗雷。
  const h = await makeGrokHome(HAND_PATCHED)
  await ensureGrokEndpointModelConfig(h.spec, { model: 'grok-4.5', contextWindow: 262144 })
  const out = await h.read()
  assert.deepEqual(duplicateTables(out), [])
  assert.equal((out.match(/\[model\."grok-4\.5"\]/g) || []).length, 1)
  assert.match(out, /context_window = 262144/)
  // 两段手写的窗口值都是 500000，光数 '500000' 分不清剜的是哪一段——所以按
  // 「还剩几处」判：只该剩 grok-4.6 那段没被碰的那一处。
  assert.equal((out.match(/context_window = 500000/g) || []).length, 1, '被剜那段的旧窗口值必须消失')
  assert.match(out, /\[model\."grok-4\.6"\]\nenv_key = "XAI_API_KEY"\ncontext_window = 500000/)
})

// ── v1.50.3：字段必须穿过每一跳 ──────────────────────────────────────────
//
// 真实事故（2026-08-08）：端点四字段在控制面加了、在 userCtx 加了，唯独漏了中间
// 的 mergeControlUsers —— 那是个**逐字段硬编码白名单**。结果控制面查得到、执行面
// 永远是空，卡片一直显示「xAI 通道 / 平台默认」，而且不报任何错。
//
// 我当时还做过「每一环都有这个字段」的检查，按**文件**数命中，app-registry.mjs
// 计数非零就放行了——可那个非零来自 userCtx，缺陷在同一文件的另一个函数里。
// 判据的作用域（文件）比缺陷的作用域（函数）大，于是恒绿。

import { mergeControlUsers, userCtx } from '../lib/app-registry.mjs'

const REMOTE = {
  uid: 'u-1',
  name: 'N',
  openId: 'ou_x',
  appId: 'cli_x',
  engine: 'grok',
  active: true,
  role: 'member',
  executionSite: 'dev198',
  grokModel: '',
  grokEndpointModel: 'gpt-5.5',
  endpointMode: true,
  endpointHost: 'api.example.com',
  endpointContextWindow: 500000,
}

test('user-sync · 端点四字段必须活着穿过 mergeControlUsers', () => {
  // 分支一：本地已有该 uid（存量用户）
  const [existing] = mergeControlUsers([{ uid: 'u-1', appId: 'cli_x' }], [REMOTE])
  assert.equal(existing.grokEndpointModel, 'gpt-5.5', '端点模型被合并丢掉了')
  assert.equal(existing.endpointMode, true, 'endpointMode 被合并丢掉了')
  assert.equal(existing.endpointHost, 'api.example.com')
  assert.equal(existing.endpointContextWindow, 500000)

  // 分支二：本地没有该 uid（新用户）
  const [fresh] = mergeControlUsers([], [REMOTE])
  assert.equal(fresh.grokEndpointModel, 'gpt-5.5')
  assert.equal(fresh.endpointMode, true)
  assert.equal(fresh.endpointHost, 'api.example.com')
  assert.equal(fresh.endpointContextWindow, 500000)
})

test('user-sync · 两个分支的字段集必须完全一致（漏一处=按注册时间分裂）', () => {
  const [existing] = mergeControlUsers([{ uid: 'u-1', appId: 'cli_x' }], [REMOTE])
  const [fresh] = mergeControlUsers([], [REMOTE])
  // 这条是通用护栏：以后任何人往其中一个分支加字段而忘了另一个，这里就红。
  assert.deepEqual(
    Object.keys(existing).sort(),
    Object.keys(fresh).sort(),
    'mergeControlUsers 两个分支产出的字段集不一致',
  )
})

test('user-sync · 未绑端点时四字段是明确的空值，不是 undefined', () => {
  // undefined 会让 JSON.stringify 直接省略该键，下游拿不到就退回旧行为，
  // 且「字段不存在」和「字段为假」在排查时长得一样
  const [u] = mergeControlUsers([], [{ ...REMOTE, grokEndpointModel: '', endpointMode: false, endpointHost: '', endpointContextWindow: 0 }])
  for (const k of ['grokEndpointModel', 'endpointMode', 'endpointHost', 'endpointContextWindow']) {
    assert.ok(k in u, `${k} 必须在场`)
    assert.notEqual(u[k], undefined, `${k} 不能是 undefined`)
  }
  assert.equal(u.endpointMode, false)
  assert.equal(u.endpointContextWindow, 0)
})

test('user-sync · 全链断言：控制面下发 → 合并 → userCtx，四字段一路活着', () => {
  // ⚠️ 这条是本组的主判据，前面那些单跳断言只是定位用。
  // 真实事故连栽两轮，就是因为只测单跳：这条链上有**四个**逐字段白名单
  // （控制面 /internal/users → mergeControlUsers 两分支 → loadUserRegistry
  // 归一化 → userCtx）。补了三个漏第四个，users.json 里字段在、ctx 拿到的是空，
  // 卡片照旧显示错的，全程零报错。只有端到端断言能抓住「随便哪一跳丢了」。
  for (const local of [[], [{ uid: 'u-1', appId: 'cli_x' }]]) {
    const [merged] = mergeControlUsers(local, [REMOTE])
    const ctx = userCtx(merged)
    assert.equal(ctx.grokEndpointModel, 'gpt-5.5', `本地${local.length ? '有' : '无'}该 uid 时端点模型丢了`)
    assert.equal(ctx.endpointMode, true, `本地${local.length ? '有' : '无'}该 uid 时 endpointMode 丢了`)
    assert.equal(ctx.endpointHost, 'api.example.com')
    assert.equal(ctx.endpointContextWindow, 500000)
  }
  // 正例锚：device 模式（未绑端点）必须得到明确的假值，不是 undefined
  const [d] = mergeControlUsers([], [{ ...REMOTE, endpointMode: false, grokEndpointModel: '', endpointHost: '', endpointContextWindow: 0, grokModel: 'grok-4.3' }])
  const dctx = userCtx(d)
  assert.equal(dctx.endpointMode, false)
  assert.equal(dctx.grokModel, 'grok-4.3', 'device 模式的老字段不能被顺手改坏')
})

// ── v1.50.5：后台改模型后，运行中的 App 必须立刻跟上 ────────────────────
//
// 真机事故（2026-08-08 23:32）：川哥在后台把模型换成 gpt-5.6-luna，users.json
// 5 秒后就同步好了，但热加载只认 engine/org/元数据，运行中的 App 没有任何
// 机制更新自己的 ctx。结果 runner 每任务向控制面拉凭据、**跑的是新模型（对）**，
// 而「什么模型」卡片和 ensureGrokModelPin 读启动时的 ctx、**报的是旧模型（错）**。
// 执行对、自述错 —— 比整个功能坏掉更难发现，因为每一层看自己都是正常的。

import { ctxVolatileChanged, patchVolatileCtx, VOLATILE_CTX_FIELDS } from '../lib/app-registry.mjs'

test('易变字段 · 改了模型必须被认出来，没改则不动（否则每轮同步都在打补丁）', () => {
  const live = { uid: 'u-1', grokEndpointModel: 'grok-4.5', endpointMode: true, endpointHost: 'a.com', endpointContextWindow: 500000, grokModel: '' }
  assert.equal(ctxVolatileChanged(live, { ...live }), false, '没变化不该触发补丁')
  assert.equal(ctxVolatileChanged(live, { ...live, grokEndpointModel: 'gpt-5.6-luna' }), true)
  assert.equal(ctxVolatileChanged(live, { ...live, endpointContextWindow: 262144 }), true)
  assert.equal(ctxVolatileChanged(live, { ...live, endpointMode: false }), true)
  // 正例锚：非易变字段的变化**不该**走这条路（它们要真重启，改这里会掩盖）
  assert.equal(ctxVolatileChanged(live, { ...live, botName: '换了名字' }), false)
  assert.equal(ctxVolatileChanged(live, { ...live, engine: 'kimi' }), false)
})

test('易变字段 · 必须原地改写（持有 ctx 引用的地方要立刻看到新值）', () => {
  const live = { uid: 'u-1', grokEndpointModel: 'grok-4.5', endpointMode: true, endpointHost: 'a.com', endpointContextWindow: 0, grokModel: '' }
  const holder = live // 模拟运行句柄持有的那个引用
  const diff = patchVolatileCtx(live, { ...live, grokEndpointModel: 'gpt-5.6-luna', endpointContextWindow: 500000 })
  assert.equal(holder.grokEndpointModel, 'gpt-5.6-luna', '必须原地改，不能返回新对象')
  assert.equal(holder.endpointContextWindow, 500000)
  assert.equal(diff.length, 2, '差异要记下来，日志里能看出改了什么')
  assert.ok(diff.some((d) => d.includes('grok-4.5→gpt-5.6-luna')), '日志要带前后值')
  // 不在易变集合里的字段不许被顺手改掉
  patchVolatileCtx(live, { ...live, botName: '不该被改' })
  assert.equal(live.botName, undefined, '补丁只许碰易变字段')
})

test('易变字段 · 集合本身就是契约：漏一个字段就会重现这次事故', () => {
  // 卡片与 ensureGrokModelPin 实际读的就是这几个。任何一个漏进集合，
  // 用户改了它之后运行中的 App 就永远看不到 —— 正是本次事故的形状。
  for (const k of ['grokModel', 'grokEndpointModel', 'endpointMode', 'endpointHost', 'endpointContextWindow']) {
    assert.ok(VOLATILE_CTX_FIELDS.includes(k), `${k} 必须在易变字段集合里`)
  }
})

// ── v1.51.0：owner（sandbox=null）的端点凭据通道 ────────────────────────
//
// owner 与租户在同一个 runGrok 里分岔，四个分岔点（错误 return 的 gate、
// grokModelPinned guard、env 注入腿、CW 写入落点）漏任何一个的症状都是
// 「owner 第一条消息 TypeError」或「静默走了官方端点」。全部用真执行验：
// spawn stub + 临时 HOME，跑完整的 runGrok，断言落在 spawn 收到的 env/args
// 和磁盘上的 config.toml——不是源码字符串。

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { createGrokRunner } from '../lib/grok-runner.mjs'
import { createLiveSessionTracker } from '../lib/grok-session.mjs'

async function runOwnerScenario(t, syncCredentials, { sandbox = null, initialConfig = null } = {}) {
  // HOME 沙箱化：owner 路径会读写 HOME/.grok（CW 块 + 默认 bin 路径），
  // 绝不能让测试碰到跑测试这台机的真 ~/.grok。
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-owner-ep-'))
  const cwd = path.join(root, 'ws')
  const grokHome = path.join(root, '.grok')
  await fsp.mkdir(cwd, { recursive: true })
  await fsp.mkdir(grokHome, { recursive: true })
  await fsp.writeFile(
    path.join(grokHome, 'config.toml'),
    initialConfig || '[models]\ndefault = "grok-code-fast-1"\n',
  )
  const saved = {}
  for (const k of ['HOME', 'GROK_BIN', 'XAI_API_KEY', 'GROK_MODELS_BASE_URL', 'GROK_CONTINUE_ON_MAX_TURNS', 'GROK_FORCE_MEMORY_ON_FULL']) {
    saved[k] = process.env[k]
    delete process.env[k]
  }
  process.env.HOME = root
  process.env.GROK_BIN = path.join(root, 'grok-stub')
  process.env.GROK_CONTINUE_ON_MAX_TURNS = '0'
  process.env.GROK_FORCE_MEMORY_ON_FULL = '0'
  t.after(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await fsp.rm(root, { recursive: true, force: true })
  })
  const calls = []
  const runner = createGrokRunner({
    spawn: (bin, args, opts) => {
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdio = [null, child.stdout, child.stderr]
      child.kill = () => true
      calls.push({ bin, args, opts })
      queueMicrotask(() => {
        child.stdout.end('owner-ok')
        child.emit('close', 0)
      })
      return child
    },
    sandbox,
    syncCredentials,
    liveTracker: createLiveSessionTracker(),
    archiveSessionDir: async () => ({ ok: true }),
    log: () => {},
  })
  const reply = await runner.runGrok('owner 探针', {
    sessionKey: 'owner:t',
    chatId: 'oc_owner_test',
    cwd,
    mapStore: { resolveEntry: async () => ({ entry: null }), setEntry: async () => {} },
    historyText: '',
    sessionRuntime: null,
    taskMode: { mode: 'full', maxTurns: 10, reason: 'test' },
  })
  return { reply, calls, grokHome }
}

test('owner · 端点凭据全链：env 两变量 + -m 端点模型 + CW 落盘，全程不 crash', async (t) => {
  const { reply, calls, grokHome } = await runOwnerScenario(t, async () => ({
    ok: true,
    xaiApiKey: 'k-owner-test',
    xaiBaseUrl: 'https://gw.example.com/v1',
    xaiModel: 'gpt-5.5',
    xaiContextWindow: 500000,
  }))
  assert.equal(reply, 'owner-ok', 'owner 端点模式必须跑到 spawn 并拿到输出')
  assert.equal(calls.length, 1)
  const { args, opts } = calls[0]
  assert.equal(opts.env.XAI_API_KEY, 'k-owner-test', 'owner 无沙箱腿必须注入 key')
  assert.equal(opts.env.GROK_MODELS_BASE_URL, 'https://gw.example.com/v1', 'owner 无沙箱腿必须注入端点')
  const mIdx = args.indexOf('-m')
  assert.ok(mIdx >= 0 && args[mIdx + 1] === 'gpt-5.5', `-m 必须是端点模型，实际 args=${args.join(' ')}`)
  // CW 块落到 owner 的（临时）~/.grok/config.toml，且原有内容还在
  const cfg = await fsp.readFile(path.join(grokHome, 'config.toml'), 'utf8')
  assert.ok(cfg.includes('[model."gpt-5.5"]'), 'CW 覆盖块必须写进 owner grok home')
  assert.ok(cfg.includes('context_window = 500000'), 'CW 值必须落盘')
  assert.ok(cfg.includes('default = "grok-code-fast-1"'), '原 config 内容不许被覆盖块吃掉')
  assert.ok(!cfg.includes('[endpoints]'), '绝不能写 [endpoints]——它会覆盖注入的 env 把端点废掉')
})

test('owner · 未绑定 = 静默走本机 auth.json：spawn 照跑、env 无注入、不报错文案', async (t) => {
  const { reply, calls } = await runOwnerScenario(t, async () => ({
    ok: false,
    error: 'no_xai_binding',
  }))
  assert.equal(reply, 'owner-ok', 'owner 未绑定必须 fall through，绝不能把 grok 一刀切死')
  assert.equal(calls.length, 1, '未绑定时 spawn 必须照跑（走本机 device OAuth）')
  assert.equal('XAI_API_KEY' in calls[0].opts.env, false, '未绑定不得注入 key')
  assert.equal('GROK_MODELS_BASE_URL' in calls[0].opts.env, false, '未绑定不得注入端点')
})

test('owner · 绑了没选模型：报管理台文案、不 spawn（放行会让 grok 挑到图像模型）', async (t) => {
  const { reply, calls } = await runOwnerScenario(t, async () => ({
    ok: false,
    error: 'no_xai_model_selected',
  }))
  assert.equal(calls.length, 0, '没选模型绝不能 spawn')
  assert.ok(reply.includes('管理台'), `owner 的文案必须指向管理台，实际：${reply}`)
  assert.ok(!reply.includes('发「配置」'), 'owner 没有用户后台，不能给租户入口')
})

test('owner 改动的回归锚 · 租户未绑定仍必须报错拦下（老行为一个字不变）', async (t) => {
  // 真 buildSandboxSpec 造租户形状（构造期 buildSandboxEnv 会解引用一串字段，
  // 手捏最小对象到不了 syncCredentials 那步）
  const troot = await fsp.mkdtemp(path.join(os.tmpdir(), 'h-tenant-anchor-'))
  const tcwd = path.join(troot, 'workspace')
  await fsp.mkdir(tcwd, { recursive: true })
  t.after(() => fsp.rm(troot, { recursive: true, force: true }))
  const { buildSandboxSpec } = await import('../lib/sandbox.mjs')
  const tenantSandbox = buildSandboxSpec(
    { kind: 'user', uid: 'u-tenant', engine: 'grok', cwd: tcwd, allowedRoots: [troot] },
    {
      runtime: 'native',
      env: { HOME: troot },
      grokBinHost: path.join(troot, 'grok-bin'),
      nodeDirHost: path.join(troot, 'node'),
      sharedHost: path.join(troot, 'shared'),
    },
  )
  const { reply, calls } = await runOwnerScenario(
    t,
    async () => ({ ok: false, error: 'no_xai_binding' }),
    { sandbox: tenantSandbox },
  )
  assert.equal(calls.length, 0, '租户未绑定必须拦在 spawn 之前')
  assert.ok(reply.includes('未绑定 xAI SuperGrok 订阅'), `租户文案不能变，实际：${reply}`)
})

// ---------------------------------------------------------------------------
// 凭据下发的 mode 门（2026-09-04 补测）。
//
// 起因：全平台盘点发现杨平（u-01481f4a32）在 users.json 里是
// `endpointMode=false` 却带着 `grokEndpointModel='grok-4.6'`，看着像半配置态。
// 顺着 resolveGrokModelArg 读，那个纯函数的 endpointModel 分支**确实不检查**
// mode/baseUrl——有值就用。据此我一度判定这是潜伏雷。
//
// 实际不是：真正的门在这一层——mode 不是 'endpoint' 就一律下发空串，
// 那个字段根本喂不到 runner。**只读纯函数、不看它的输入从哪来，就会把
// 上游有门的宽松下游误判成漏洞。**
//
// 但这道门当时**零断言覆盖**：它成立纯属实现细节，改掉不会有任何测试翻红，
// 而一旦改掉，「订阅通道用户被塞进一个只有自定义网关才有的模型」就真的会发生
// （`-m` 一个订阅通道不认识的 ID = fatal）。所以这里把它钉住。
// ---------------------------------------------------------------------------
import { makeCredentialSync } from '../lib/control-client.mjs'

const XAI_SUB = {
  access: 'tok-fake',
  base_url: 'https://api-direct.example.com/v1',
  model: 'grok-4.6',
  context_window: 500000,
}

function syncWithMode(mode) {
  return makeCredentialSync({
    client: { enabled: true, fetchCreds: async () => ({ xai: { ...XAI_SUB, mode } }) },
    spec: {},
    engine: 'grok',
    uid: 'u-test',
    log: () => {},
  })
}

test('凭据下发：mode 非 endpoint 时，端点三件套一律不下发（杨平真实形态）', async () => {
  // 杨平：subState 里 baseUrl 有值（绑过端点）但 mode 不是 endpoint。
  for (const mode of ['', 'device', undefined]) {
    const r = await syncWithMode(mode)()
    assert.equal(r.ok, true, `mode=${String(mode)} 应当仍然下发订阅 key`)
    assert.equal(r.xaiApiKey, 'tok-fake', 'key 照常下发——被门挡的只是端点三件套')
    assert.equal(r.xaiModel, '', `mode=${String(mode)} 不得下发 endpoint 模型`)
    assert.equal(r.xaiBaseUrl, '', `mode=${String(mode)} 不得下发 base_url`)
    assert.equal(r.xaiContextWindow, 0, `mode=${String(mode)} 不得下发 context_window`)
  }
})

test('凭据下发：mode=endpoint 时三件套原样下发（正锚，证明上一条不是恒空）', async () => {
  const r = await syncWithMode('endpoint')()
  assert.equal(r.ok, true)
  assert.equal(r.xaiModel, 'grok-4.6')
  assert.equal(r.xaiBaseUrl, 'https://api-direct.example.com/v1')
  assert.equal(r.xaiContextWindow, 500000)
})

test('端点模型只有经过 mode 门才可能进 -m（两层合起来看）', async () => {
  // 门关着 → resolveGrokModelArg 拿到空 endpointModel → 落到 config.toml 钉定值。
  const off = await syncWithMode('')()
  assert.equal(
    resolveGrokModelArg({
      endpointModel: off.xaiModel,
      endpointBaseUrl: off.xaiBaseUrl,
      pinnedModel: 'grok-4.6',
    }),
    'grok-4.6',
    '订阅通道用户必须跑 config.toml 钉定的模型',
  )
  // 门开着 → 端点模型覆盖钉定值（端点池与官方池不同名，这一步必须生效）。
  const on = await syncWithMode('endpoint')()
  assert.equal(
    resolveGrokModelArg({
      endpointModel: on.xaiModel,
      endpointBaseUrl: on.xaiBaseUrl,
      pinnedModel: 'grok-4.5',
    }),
    'grok-4.6',
  )
})

// ---------------------------------------------------------------------------
// 切回订阅后，端点残留块必须被剜掉（2026-09-04）。
//
// 真机形态：杨平（u-01481f4a32）自己从后台把自定义端点切回了订阅，
// users.json 里 endpointMode 已经是 false，但磁盘 config.toml 上仍留着
//     [model."grok-4.6"]
//     env_key = "XAI_API_KEY"
//     context_window = 500000
// 全平台 18 个租户里**只有她一个**处于「订阅模式 + 带块」（另外 4 个带块的
// 都确实在端点模式）。根因：写块的分支是 `if (xaiBaseUrl)`，**没有 else**，
// 于是切回订阅后没有任何路径会清它。
//
// 危害：grok 解析优先级 CLI > env > **config** > remote。订阅池里 grok-4.6
// 的 env_key 本是 null、base_url 是 cli-chat-proxy.grok.com，被这段 config
// 盖住后按 API key 那套走，窗口也钉死在端点时代的旧数字上。
// ---------------------------------------------------------------------------

const RESIDUE_CFG = `[models]
default = "grok-4.6"

# >>> h-platform managed: endpoint context window
[model."grok-4.6"]
env_key = "XAI_API_KEY"
context_window = 500000
# <<< h-platform managed
`

/** 订阅模式的凭据形状：有 key，但 base_url / model / cw 全空（mode 门的产物）。 */
const SUBSCRIPTION_CREDS = async () => ({
  ok: true,
  wrote: 'grok',
  xaiApiKey: 'tok-fake',
  xaiBaseUrl: '',
  xaiModel: '',
  xaiContextWindow: 0,
})

test('切回订阅后跑一次任务 → 端点残留块被剜掉（杨平真机形态）', async (t) => {
  const { grokHome } = await runOwnerScenario(t, SUBSCRIPTION_CREDS, {
    initialConfig: RESIDUE_CFG,
  })
  const cfg = await fsp.readFile(path.join(grokHome, 'config.toml'), 'utf8')
  assert.equal(cfg.includes('[model."grok-4.6"]'), false, '端点覆盖块必须被剜掉')
  assert.equal(cfg.includes('context_window = 500000'), false, '旧窗口值必须消失')
  assert.equal(cfg.includes('env_key'), false, 'env_key 覆盖必须消失')
  // 负向锚：只剜托管块，别把用户的模型钉定一起剜了。
  assert.match(cfg, /\[models\]\s*\ndefault = "grok-4\.6"/, '[models] default 必须原样保留')
})

test('端点模式仍然写块（正锚，证明上一条不是「永远剜」）', async (t) => {
  const { grokHome } = await runOwnerScenario(
    t,
    async () => ({
      ok: true,
      wrote: 'grok',
      xaiApiKey: 'tok-fake',
      xaiBaseUrl: 'https://api-direct.example.com/v1',
      xaiModel: 'grok-4.6',
      xaiContextWindow: 500000,
    }),
    { initialConfig: '[models]\ndefault = "grok-4.6"\n' },
  )
  const cfg = await fsp.readFile(path.join(grokHome, 'config.toml'), 'utf8')
  assert.match(cfg, /\[model\."grok-4\.6"\]/, '端点模式必须写覆盖块')
  assert.match(cfg, /context_window = 500000/)
})

test('订阅模式且本来就没块 → 配置逐字节不变（对 10 个干净租户零副作用）', async (t) => {
  const clean = '[models]\ndefault = "grok-4.6"\n'
  const { grokHome } = await runOwnerScenario(t, SUBSCRIPTION_CREDS, { initialConfig: clean })
  const cfg = await fsp.readFile(path.join(grokHome, 'config.toml'), 'utf8')
  assert.equal(cfg, clean, '没有残留块时不得改写文件')
})
