import test from 'node:test'
import assert from 'node:assert/strict'
import { createForegroundYieldController } from '../lib/foreground-yield-controller.mjs'
import { createSessionQueue } from '../lib/session-queue.mjs'

function deferred() {
  let resolve
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test('新任务可请求当前前台任务立即转后台，实际 work 仍占并发名额', async () => {
  const controller = createForegroundYieldController()
  const first = await controller.open('app:session', { yieldable: true, maxActive: 3 })
  assert.equal(controller.activeCount(), 1)
  assert.equal(controller.hasYieldable('app:session'), true)

  assert.equal(controller.request('app:session', 'new_task'), true)
  assert.deepEqual(await first.signal, { reason: 'new_task' })
  assert.equal(controller.request('app:session', 'again'), false)
  first.closeSignal()
  assert.equal(controller.activeCount(), 1, '转后台后实际任务未完成，仍占并发名额')

  const second = await controller.open('app:session', { yieldable: true, maxActive: 3 })
  assert.equal(controller.activeCount(), 2)
  first.finish()
  assert.equal(controller.activeCount(), 1)
  assert.equal(controller.request('app:session', 'third_task'), true)
  assert.deepEqual(await second.signal, { reason: 'third_task' })
  second.finish()
  assert.equal(controller.activeCount(), 0)
})

test('不可转后台任务参与并发计数，但不会被新消息强制释放', async () => {
  const controller = createForegroundYieldController()
  const lease = await controller.open('group:session', { yieldable: false, maxActive: 3 })
  assert.equal(controller.activeCount(), 1)
  assert.equal(controller.hasYieldable('group:session'), false)
  assert.equal(controller.request('group:session'), false)
  assert.equal(lease.finish(), true)
  assert.equal(lease.finish(), false)
  assert.equal(controller.activeCount(), 0)
})

test('真实 work 并发达到上限后，新任务等待容量而不是无限扩张', async () => {
  const controller = createForegroundYieldController()
  const first = await controller.open('a', { maxActive: 2 })
  const second = await controller.open('b', { maxActive: 2 })
  let thirdOpened = false
  const thirdPromise = controller.open('c', { maxActive: 2 }).then((lease) => {
    thirdOpened = true
    return lease
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(thirdOpened, false)
  assert.equal(controller.waitingCount(), 1)
  first.finish()
  const third = await thirdPromise
  assert.equal(thirdOpened, true)
  assert.equal(controller.activeCount(), 2)
  second.finish()
  third.finish()
  assert.equal(controller.activeCount(), 0)
})

test('同一会话前台任务被新任务移交后台后，后续任务可真实并发启动', async () => {
  const controller = createForegroundYieldController()
  const queue = createSessionQueue({ maxParallel: 3 })
  const firstWork = deferred()
  const firstStarted = deferred()
  const firstYielded = deferred()
  const secondStarted = deferred()
  const key = 'owner:direct-message'

  const firstJob = queue.enqueue(key, async () => {
    const lease = await controller.open(key, { yieldable: true, maxActive: 3 })
    firstStarted.resolve()
    void firstWork.promise.finally(() => lease.finish())
    await lease.signal
    lease.closeSignal()
    firstYielded.resolve()
  })

  await firstStarted.promise
  assert.equal(controller.request(key, 'new_task'), true)

  const secondJob = queue.enqueue(key, async () => {
    const lease = await controller.open(key, { yieldable: true, maxActive: 3 })
    secondStarted.resolve()
    lease.finish()
  })

  await firstYielded.promise
  await secondStarted.promise
  assert.equal(controller.activeCount(), 1, '旧任务仍在后台运行，第二任务已完成前台启动')
  assert.equal(queue.stats().totalDepth, 1, '第二任务不再等待旧任务真实完成')

  firstWork.resolve()
  await Promise.all([firstJob, secondJob, firstWork.promise])
  assert.equal(controller.activeCount(), 0)
  assert.equal(queue.stats().totalDepth, 0)
})
