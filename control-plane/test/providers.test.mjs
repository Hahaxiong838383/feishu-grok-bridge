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
import { readFile } from 'node:fs/promises'
import { ENGINES, PROVIDERS, apikeyProviders, sanitizeEngine } from '../lib/providers.mjs'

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
    for (const f of ['keyUrl', 'validateBaseUrl', 'validateModel', 'envVar', 'ompModel']) {
      assert.ok(p[f], `${p.id} 缺 ${f}`)
    }
    assert.match(p.keyUrl, /^https:\/\//)
    assert.match(p.validateBaseUrl, /^https:\/\//)
    // ompModel 必须是 provider/model 完整路径——短名会被 omp 模糊匹配到别家
    assert.match(p.ompModel, /^[a-z-]+\/.+/, `${p.id} 的 ompModel 不是完整路径`)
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
