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
