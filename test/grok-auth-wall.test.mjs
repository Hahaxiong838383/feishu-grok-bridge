/**
 * grok-runner 授权墙接线回归（2026-07-30，川哥拍板补齐 grok 侧）。
 *
 * 不起真 grok：静态断言接线存在 + interactive-wait 检测器对 grok 场景
 * 真实输出形态（AI 专家 18:30 实录）能识别。kimi 侧同款接线已有生产验证。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { createOutputPublisher, extractUserActionRequest } from '../lib/interactive-wait.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'grok-runner.mjs'), 'utf8')

test('grok-runner 接线断言：publisher/回调透传/撞墙不硬续', () => {
  assert.match(source, /createOutputPublisher\(/, 'grok-runner 必须创建 output publisher')
  assert.match(source, /onUserActionRequired = null/, 'runGrok 必须接收 onUserActionRequired')
  assert.match(source, /userActionRequested = true/, '撞墙标记必须存在')
  assert.match(source, /publishOutput\(stdout, stderr\)/, 'stdout/stderr 都要过 publisher')
  // 撞墙后 resumeContinue 不得硬续
  assert.match(source, /userActionRequested\) \{/, 'resumeContinue 必须有撞墙守卫')
  assert.match(source, /完成授权后平台会自动续跑/, '撞墙降级文案必须承诺自动续跑')
})

test('检测器识别 AI 专家实录形态：device verify URL + user_code', () => {
  const realShape =
    '需川哥在浏览器打开 https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=OIqNh-YYdw&user_code=ZHLH-5KDM 并完成授权（推荐权限含 calendar:calendar.event:create）'
  const req = extractUserActionRequest(realShape)
  assert.ok(req, '真实输出形态必须被识别')
  assert.equal(req.kind, 'feishu_cli_auth')
})

test('无 URL 的纯报错文本不触发（fail-closed：检测要求真实授权 URL 证据，kimi 同款语义）', () => {
  const errShape =
    '执行 lark-cli calendar +room-find 报错：need_user_authorization (user: )，hint: run: lark-cli auth login to re-authorize，需要授权 scope calendar:calendar.free_busy:read'
  assert.equal(extractUserActionRequest(errShape), null, '无 URL 证据不得触发授权流')
})

test('publisher 跨块单发：同一任务多次输出只发一次授权请求', () => {
  const seen = []
  const publish = createOutputPublisher({
    onProgress: null,
    onUserActionRequired: (req) => seen.push(req),
  })
  const wall =
    'lark-cli 未配置授权，请打开 https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=Fx1&user_code=AAAA-BBBB 完成授权'
  publish(wall)
  publish(wall + '\n更多输出')
  publish(wall + '\n再多一块')
  assert.equal(seen.length, 1, '授权请求必须单发')
})
