import test from 'node:test'
import assert from 'node:assert/strict'
import { createOutputPublisher, extractUserActionRequest } from '../lib/interactive-wait.mjs'

test('识别 901 秒真机根因并提取可送达的授权动作', () => {
  const samples = [
    'lark-cli 还没配置，我需要先发起飞书应用授权。https://open.feishu.cn/page/cli?user_code=ABCD-EFGH',
    '准备执行 lark-cli config init --new，请打开 https://open.feishu.cn/page/cli?user_code=IJKL-MNOP&from=cli 完成授权',
  ]
  for (const sample of samples) {
    const request = extractUserActionRequest(sample)
    assert.equal(request.kind, 'feishu_cli_auth')
    assert.match(request.url, /^https:\/\/open\.feishu\.cn\/page\/cli\?user_code=/)
    assert.match(request.message, /后台任务会继续执行/)
  }
})

test('普通 Kimi 输出不误杀', () => {
  for (const sample of ['正在读取文件', '已完成通讯录数据整理', 'OAuth 设计方案如下']) {
    assert.equal(extractUserActionRequest(sample), null)
  }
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
