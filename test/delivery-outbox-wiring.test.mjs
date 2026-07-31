import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

const bridge = await fs.readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')

test('三条终态送达共用 durable outbox 边界', () => {
  assert.match(bridge, /async function runDurableDelivery\(/)
  assert.match(bridge, /kind: 'success',[\s\S]{0,1000}terminalEvent: completionEvent/)
  assert.match(bridge, /kind: 'auth_retry_success',[\s\S]{0,800}terminalEvent: retryTerminal/)
  assert.match(bridge, /kind: stopped \? 'cancelled' : 'failed',[\s\S]{0,900}throwPending: false/)
  assert.match(
    bridge,
    /deliveryOutbox\.enqueue[\s\S]{0,900}taskJournal\.event\('delivery_started'[\s\S]{0,900}deliveryOutbox\.attempt/,
  )
  assert.match(
    bridge,
    /deliveryOutbox\.attempt[\s\S]{0,900}taskJournal\.event\('delivery_acked'[\s\S]{0,400}taskJournal\.event\(terminalEvent\.type/,
  )
  assert.equal((bridge.match(/await taskJournal\.event\(terminalEvent\.type/g) || []).length, 1)
  assert.doesNotMatch(bridge, /await taskJournal\.event\((?:completionEvent|retryTerminal|retryFailure|failureTerminal)\.type/)
})

test('启动和周期重试都会重放 pending，health 只暴露聚合', () => {
  assert.match(bridge, /void replayPendingDeliveries\(\)/)
  assert.match(bridge, /setInterval\(\(\) => \{[\s\S]{0,300}replayPendingDeliveries/)
  assert.match(bridge, /replayPendingDeliveriesInflight/)
  assert.match(bridge, /deliveryOutbox: deliveryOutbox\.snapshot\(\)/)
  assert.match(bridge, /recoveryPlanner\.recoverTerminalEvents\(/)
  assert.doesNotMatch(bridge, /deliveryOutbox:\s*\{[^}]*uid/)
})

test('送达 pending 不得转写 task_failed 或重复发送失败卡', () => {
  assert.match(
    bridge,
    /if \(err\?\.code === 'DELIVERY_PENDING'\) \{[\s\S]{0,400}dedupe\.commit\(id\)[\s\S]{0,100}return/,
  )
})
