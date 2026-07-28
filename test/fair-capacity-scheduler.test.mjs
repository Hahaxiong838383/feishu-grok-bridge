import test from 'node:test'
import assert from 'node:assert/strict'

import { createFairCapacityScheduler, parseWeightMap } from '../lib/fair-capacity-scheduler.mjs'

test('容量释放显式唤醒等待者，且优先服务尚未获得容量的 App', async () => {
  let clock = 1_000
  const scheduler = createFairCapacityScheduler({ maxActive: 1, now: () => clock })
  const active = Symbol('active')
  await scheduler.acquire(active, { appKey: 'a', engine: 'grok', sessionKey: 'a-1' })

  const order = []
  const a2 = Symbol('a2')
  const b1 = Symbol('b1')
  const waitA = scheduler.acquire(a2, { appKey: 'a', engine: 'grok', sessionKey: 'a-2' }).then(() => order.push('a'))
  clock += 25
  const waitB = scheduler.acquire(b1, { appKey: 'b', engine: 'grok', sessionKey: 'b-1' }).then(() => order.push('b'))

  clock += 75
  scheduler.release(active)
  await waitB
  assert.deepEqual(order, ['b'])
  scheduler.release(b1)
  await waitA
  assert.deepEqual(order, ['b', 'a'])
  scheduler.release(a2)
  assert.equal(scheduler.snapshot().waiting, 0)
})

test('同 App 内优先服务较少的引擎与会话，健康快照不暴露 App/会话标识', async () => {
  const scheduler = createFairCapacityScheduler({ maxActive: 1 })
  const first = Symbol('first')
  await scheduler.acquire(first, { appKey: 'tenant-secret', engine: 'grok', sessionKey: 's1' })

  const order = []
  const grokAgain = Symbol('grok-again')
  const kimi = Symbol('kimi')
  const p1 = scheduler.acquire(grokAgain, { appKey: 'tenant-secret', engine: 'grok', sessionKey: 's1' }).then(() => order.push('grok'))
  const p2 = scheduler.acquire(kimi, { appKey: 'tenant-secret', engine: 'kimi', sessionKey: 's2' }).then(() => order.push('kimi'))
  scheduler.release(first)
  await p2
  scheduler.release(kimi)
  await p1
  scheduler.release(grokAgain)
  assert.deepEqual(order, ['kimi', 'grok'])
  assert.doesNotMatch(JSON.stringify(scheduler.snapshot()), /tenant-secret|s1|s2/)
})

test('权重解析仅接受正数并封顶', () => {
  assert.deepEqual([...parseWeightMap('a:2,b:0,c:500,d:x')], [
    ['a', 2],
    ['b', 1],
    ['c', 100],
    ['d', 1],
  ])
})
