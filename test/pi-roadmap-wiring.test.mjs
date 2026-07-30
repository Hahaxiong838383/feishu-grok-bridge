import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

test('Bridge 主路径统一经过 follow-up、Runner RPC、SQLite 与 Kimi shadow', async () => {
  const source = await fs.readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
  assert.match(source, /createSqliteEventStore\(/)
  assert.match(source, /createTaskSessionLog\(\{[\s\S]*?eventStore: durableEventStore/)
  assert.match(source, /createDeliveryOutbox\(\{[\s\S]*?eventStore: durableEventStore/)
  assert.match(source, /createDurableFollowUpQueue\(\{/)
  assert.match(source, /followUpQueue\.enqueue\(deliveryScope/)
  assert.match(source, /followUpQueue\.markApplied\(deliveryScope/)
  assert.match(source, /followUpQueue\.ack\(deliveryScope/)
  assert.match(source, /runnerRpc\.call\(/)
  assert.match(source, /createRunnerWorkerClient\(/)
  assert.match(source, /createProactiveAcceptanceRunner\(/)
  assert.match(source, /runProactiveTask/)
  assert.match(source, /runnerTaskId: taskJournal\.taskId/)
  assert.match(source, /kimiShadow\.run\(\{/)
  assert.doesNotMatch(source, /runnerRpc:\s*Object\.fromEntries/, 'health 不得按 appId 暴露 RPC 状态')
})

test('Native Kimi shadow 模块没有任何飞书送达依赖', async () => {
  const source = await fs.readFile(new URL('../lib/kimi-native-shadow.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /sendCard|sendText|sendReply|lark|feishu/i)
})

test('durable 私有运行态目录不会进入 Git', async () => {
  const source = await fs.readFile(new URL('../.gitignore', import.meta.url), 'utf8')
  for (const directory of [
    'workspace/.state/',
    'workspace/.delivery-outbox/',
    'workspace/.follow-ups/',
    'workspace/.runner-rpc/',
    'workspace/.runner-worker/',
  ]) {
    assert.match(source, new RegExp(`^${directory.replaceAll('.', '\\.')}$`, 'm'))
  }
})
