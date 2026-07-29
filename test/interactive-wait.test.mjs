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
