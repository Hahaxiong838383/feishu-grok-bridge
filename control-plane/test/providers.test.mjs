/**
 * Phase B · provider 注册表（v1.17.0）。
 *
 * 锁三件事：①引擎白名单跟着注册表走，恶意值必须兜回 grok；②apikey 型
 * provider 的执行面契约字段（envVar/ompModel）一个都不能少——执行面不自持
 * 第二份注册表，这里缺字段 = 沙箱注入静默失效；③subscribe-key 端点的
 * key 永不回显。
 *
 * 跑：node --test test/providers.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { ENGINES, PROVIDERS, apikeyProviders, sanitizeEngine } from '../lib/providers.mjs'
import { createSessions } from '../lib/session.mjs'

test('引擎白名单 = 注册表键集合，恶意/未知值兜回 grok', () => {
  assert.deepEqual(ENGINES, ['xai', 'kimi', 'zhipu', 'minimax'])
  assert.equal(sanitizeEngine('zhipu'), 'zhipu')
  assert.equal(sanitizeEngine('minimax'), 'minimax')
  assert.equal(sanitizeEngine('grok'), 'grok')
  assert.equal(sanitizeEngine('__proto__'), 'grok')
  assert.equal(sanitizeEngine(''), 'grok')
  assert.equal(sanitizeEngine(undefined), 'grok')
})

test('apikey 型 provider 的执行面契约字段齐全（spike 实测值）', () => {
  const aps = apikeyProviders()
  assert.equal(aps.length, 2)
  for (const p of aps) {
    // v1.19.0：模型动态发现，注册表只留 ompProvider（omp 侧 provider id）
    // 与 fallbackModel（厂商 models 端点不可用时的兜底）
    for (const f of ['keyUrl', 'validateBaseUrl', 'validateModel', 'envVar', 'ompProvider', 'fallbackModel']) {
      assert.ok(p[f], `${p.id} 缺 ${f}`)
    }
    assert.match(p.keyUrl, /^https:\/\//)
    assert.match(p.validateBaseUrl, /^https:\/\//)
    // ompProvider 是裸 provider id（拼接时才组全路径），不该带斜杠
    assert.ok(!p.ompProvider.includes('/'), `${p.id} 的 ompProvider 不该是全路径`)
    assert.ok(!p.fallbackModel.includes('/'), `${p.id} 的 fallbackModel 不该是全路径`)
  }
  // env var 名来自 omp stream.ts 的映射表，改错=沙箱里 provider 静默不激活
  assert.equal(PROVIDERS.zhipu.envVar, 'ZHIPU_API_KEY')
  assert.equal(PROVIDERS.minimax.envVar, 'MINIMAX_CODE_CN_API_KEY')
})

test('device 型不带 apikey 契约字段（防有人误在 xai 上配 envVar 走错通道）', () => {
  for (const id of ['xai', 'kimi']) {
    assert.equal(PROVIDERS[id].authType, 'device')
    assert.ok(!PROVIDERS[id].envVar, `${id} 不该有 envVar`)
  }
})

test('dashboard 绑定卡按注册表渲染四家 + apikey 行带粘贴框与官方获取链接', async () => {
  const { dashboardPage } = await import('../lib/html.mjs')
  const html = dashboardPage(
    { uid: 'u1', engine: 'zhipu', appId: 'cli_1', xai: {}, kimi: {} },
    { mySkills: [], sharedSkills: [] },
  )
  for (const label of ['xAI SuperGrok', 'Kimi Code', '智谱 GLM Coding Plan', 'MiniMax Coding Plan']) {
    assert.ok(html.includes(label), `绑定卡缺 ${label}`)
  }
  assert.ok(html.includes('keybox_zhipu') && html.includes('keybox_minimax'), '缺粘贴框')
  assert.ok(html.includes(PROVIDERS.zhipu.keyUrl), '缺智谱获取 key 链接')
  assert.ok(html.includes('function keySubmit'), '缺提交函数')
  // 引擎 radio 四值 + 顶栏 badge 按当前引擎显示
  assert.ok(html.includes(`onchange="setEngine('minimax')"`), '引擎选项缺 minimax')
  assert.ok(html.includes('GLM（智谱） 引擎'), '顶栏 badge 没显示当前引擎')
})

test('模型下拉：动态列表渲染、默认自动最新、无列表时说明来源', async () => {
  const { dashboardPage } = await import('../lib/html.mjs')
  const withModels = dashboardPage(
    { uid: 'u1', engine: 'minimax', appId: 'cli_1', xai: {}, kimi: {} },
    {
      mySkills: [],
      sharedSkills: [],
      subs: {
        minimax: {
          bound: true,
          models: [{ id: 'MiniMax-M3', created: 3 }, { id: 'MiniMax-M2.1', created: 1 }],
        },
      },
    },
  )
  // M3 在 knownBadDefaults（omp 内联 think 剥离缺陷）→ 自动档降到 M2.1，
  // 但 M3 仍在下拉里可手选（知情选择）
  assert.ok(withModels.includes('自动 · 最新（MiniMax-M2.1）'), '自动档没跳过已知异常模型')
  assert.match(withModels, />MiniMax-M3</, 'M3 不该从手选列表消失')
  assert.match(withModels, /setEngineModel\('minimax'/, '缺模型保存调用')
  assert.ok(withModels.includes('function setEngineModel'), '缺保存函数')
  // 无列表（还没绑定/发现失败）→ 给来源说明，不渲染空下拉
  const noList = dashboardPage(
    { uid: 'u1', engine: 'zhipu', appId: 'cli_1', xai: {}, kimi: {} },
    { mySkills: [], sharedSkills: [], subs: {} },
  )
  assert.ok(noList.includes('绑定订阅后读取厂商最新列表'), '无列表时缺说明')
  // device 型引擎不渲染模型下拉（模型由各家 CLI 自管）
  const grok = dashboardPage(
    { uid: 'u1', engine: 'grok', appId: 'cli_1', xai: {}, kimi: {} },
    { mySkills: [], sharedSkills: [], subs: {} },
  )
  // 函数定义无条件在主 script 里，断 UI 调用点（onchange）才准
  assert.ok(!grok.includes(`onchange="setEngineModel`), 'device 型不该有模型下拉')
})

test('subscribe-key 端点：验活失败才拒、key 永不回显、engine 端点走白名单', async () => {
  const src = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const ep = src.match(/p === '\/api\/subscribe-key'[\s\S]*?\n        \}/)[0]
  assert.ok(/authType !== 'apikey'/.test(ep), '没挡住 device 型走粘贴通道')
  assert.ok(/vault\.merge/.test(ep), 'key 没进 vault')
  // 响应体里只允许 ok/warn/error——key 作为**变量**（简写属性 / 值引用）出现
  // 即回显泄露。注意别匹配错误文案里的"key"字样（第一版就误伤了中文提示语）。
  for (const m of ep.matchAll(/json\(res, \d+, \{([^}]*)\}/g)) {
    assert.ok(
      !/(?:^|[,{]\s*)key\s*[,}:]|:\s*key\b/.test(m[1]),
      `subscribe-key 响应体疑似回显 key 变量：${m[1].trim()}`,
    )
  }
  const eng = src.match(/p === '\/api\/engine'[\s\S]*?\n        \}/)[0]
  assert.ok(/ENGINES\.includes/.test(eng), '/api/engine 没走注册表白名单')
})

test('模型状态端点只返回当前用户的白名单目录，供新用户页面自动补齐下拉', async () => {
  const src = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(src, /req\.method === 'GET' && p === '\/api\/model-state'/)
  const endpoint = src.match(/p === '\/api\/model-state'[\s\S]*?\n        \}/)?.[0] || ''
  assert.match(endpoint, /user\.grokModelsAvailable/)
  assert.match(endpoint, /user\.grokModelsDefault/)
  assert.match(endpoint, /user\.grokModelsAt/)
  assert.match(endpoint, /slice\(0, 20\)/)
  assert.doesNotMatch(endpoint, /store\.list\(/)
})

/**
 * 上面那条只读源码文本，恒真——它在 `/api/model-state` 100% HTTP 500 的那版
 * 照样全绿。真因是端点引用了 `/internal/context-report` 处理块里的局部 `const cap`，
 * 跨块 = ReferenceError，**只在这条路由被真正请求时**才炸：`node --check` 过、
 * 源码断言过、全量 179/179 过，接口一次也没被调用过。
 *
 * 所以这条必须真起服务、真发请求。qrcode 是 control-plane 唯一外部依赖且只在
 * 二维码路由里用，这里用 loader 钩子存根掉，装没装依赖都能跑（跳过 = 「通过」
 * 和「没执行」长一样）。
 */
test('模型状态端点真跑：隔离实例发真请求，鉴权、隔离与 20 项上限都认响应体', async () => {
  const serverPath = new URL('../server.mjs', import.meta.url).pathname
  const dir = await mkdtemp(path.join(os.tmpdir(), 'h-model-state-'))
  const dataDir = path.join(dir, 'data')
  await mkdir(dataDir, { recursive: true })

  const many = Array.from({ length: 40 }, (_, i) => `grok-probe-${i}`)
  await writeFile(
    path.join(dataDir, 'users.json'),
    JSON.stringify({
      users: {
        'u-hasmodels': {
          uid: 'u-hasmodels', name: '已同步', engine: 'xai', status: 'active', appId: 'cli_a',
          grokModel: 'grok-4.5',
          grokModelsAvailable: ['grok-4.5', 'grok-4.3', 'grok-3'],
          grokModelsDefault: 'grok-4.5',
          grokModelsAt: '2026-08-05T06:08:00.000Z',
        },
        'u-newuser': {
          uid: 'u-newuser', name: '新用户', engine: 'xai', status: 'active', appId: 'cli_b',
        },
        'u-overflow': {
          uid: 'u-overflow', name: '超量', engine: 'xai', status: 'active', appId: 'cli_c',
          grokModelsAvailable: many,
        },
      },
      persons: {},
    }),
  )

  // qrcode 存根：server.mjs 顶层 import 它，但只有二维码路由会调用。
  const stub = path.join(dir, 'stub-qrcode.mjs')
  await writeFile(stub, "export default { toDataURL: async () => 'data:,' }\n")
  const hook = path.join(dir, 'loader.mjs')
  await writeFile(hook, `
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
register(pathToFileURL(${JSON.stringify(path.join(dir, 'resolve-hook.mjs'))}))
`)
  await writeFile(path.join(dir, 'resolve-hook.mjs'), `
export async function resolve(specifier, context, next) {
  if (specifier === 'qrcode') return { url: ${JSON.stringify(new URL(`file://${dir}/stub-qrcode.mjs`).href)}, shortCircuit: true }
  return next(specifier, context)
}
`)

  const port = await new Promise((done) => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port: p } = probe.address()
      probe.close(() => done(p))
    })
  })
  const SESSION_SECRET = 'test-session-secret-0123456789abcdefgh'
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['--import', hook, serverPath], {
    env: {
      ...process.env,
      PORT: String(port), HOST: '127.0.0.1', BASE_URL: base, DATA_DIR: dataDir,
      SERVICE_TOKEN: 'test-service-token-0123456789abcdefgh',
      SESSION_SECRET,
      VAULT_KEY_FILE: path.join(dataDir, '.vault-key'),
      ADMIN_PASSWORD: 'test-admin',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stdout.on('data', (b) => { stderr += b })
  child.stderr.on('data', (b) => { stderr += b })

  try {
    let up = false
    for (let i = 0; i < 120 && !up; i += 1) {
      if (child.exitCode !== null) break
      try { await fetch(base, { signal: AbortSignal.timeout(500) }); up = true } catch { await new Promise((r) => setTimeout(r, 100)) }
    }
    assert.ok(up, `控制面没起来（这条测试的前提失败，不是端点通过）：${stderr.slice(-800)}`)

    const sessions = createSessions({ secret: SESSION_SECRET, baseUrl: base })
    const cli = base + '/admin/api/grok-cli'
    const site = base + '/internal/grok-cli/dev198'
    const operator = { Cookie: sessions.issueAdminCookie(), 'Content-Type': 'application/json', 'X-H-Admin-Action': 'grok-cli' }
    const worker = { Authorization: 'Bearer test-service-token-0123456789abcdefgh', 'Content-Type': 'application/json' }
    const post = (url, headers, payload) => fetch(url, {method:'POST', headers, body:JSON.stringify(payload)})
    assert.equal((await fetch(cli)).status, 401)
    assert.equal((await post(site, {}, {})).status, 401)
    assert.equal((await post(cli, operator, { action:'check' })).status, 409)
    const facts = { current:'1.0.92', sandbox:'1.0.92', previous:'1.0.89' }
    assert.equal((await post(site, worker, facts)).status, 200)
    assert.equal((await post(cli, { Cookie: operator.Cookie }, {action:'check'})).status, 403)
    assert.equal((await post(cli, operator, { action:'install', target:'bad version' })).status, 409)
    const issued = await post(cli, operator, { action:'rollback' })
    assert.equal(issued.status, 202)
    const {job} = await issued.json()
    assert.equal(job.target, '1.0.89')
    assert.equal((await post(cli, operator, { action:'check' })).status, 409)
    assert.equal((await post(site, worker, {...facts,id:'wrong',phase:'done'})).status, 409)
    assert.equal((await post(site, worker, {...facts,id:job.id,phase:'done'})).status, 200)
    assert.equal((await (await fetch(cli,{headers:operator})).json()).job.phase, 'done')
    const call = async (uid) => {
      const res = await fetch(`${base}/api/model-state`, {
        headers: uid ? { Cookie: sessions.issueCookie(uid) } : {},
      })
      return { status: res.status, body: await res.json() }
    }

    // 锚：未登录必须 401。它同时证明请求真的到达了这段代码。
    assert.equal((await call(null)).status, 401)

    const hit = await call('u-hasmodels')
    assert.equal(hit.status, 200, `端点没跑起来：${JSON.stringify(hit.body)} / ${stderr.slice(-400)}`)
    assert.equal(hit.body.ok, true)
    assert.equal(hit.body.engine, 'xai')
    assert.deepEqual(hit.body.available, ['grok-4.5', 'grok-4.3', 'grok-3'])
    assert.equal(hit.body.current, 'grok-4.5')
    assert.equal(hit.body.updatedAt, '2026-08-05T06:08:00.000Z')

    // 新用户：必须是「成功但列表空」，不能是错误——页面据此继续轮询。
    const fresh = await call('u-newuser')
    assert.equal(fresh.status, 200)
    assert.deepEqual(fresh.body.available, [])
    // 平台兜底默认值（2026-09-04：grok-4.5 → grok-4.6）。注意上面 `hit` 那组
    // 断的是 fixture 自带的 grok-4.5 且**刻意不跟着改**——两组一起看才能证明
    // 这次只动了「没配过的人拿什么」，没波及「配过的人拿什么」。
    assert.equal(fresh.body.defaultModel, 'grok-4.7')
    // 隔离：新用户看不到别人的目录。
    assert.equal(fresh.body.current, '')

    const over = await call('u-overflow')
    assert.equal(over.status, 200)
    assert.equal(over.body.available.length, 20)

    assert.doesNotMatch(stderr, /is not defined/, `服务端抛了 ReferenceError：${stderr.slice(-400)}`)
  } finally {
    child.kill('SIGKILL')
  }
})
