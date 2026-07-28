/**
 * F5 后台任务注册表测试。
 *
 * 锁四件事：
 *  ① 句柄生命周期：register→running，end→ended（幂等），stopByHandle→stopped
 *     且只杀自己的 child（**轮询绝不杀任务** 的另一半：停 A 不碰 B）。
 *  ② child 级停止标记：stopByHandle 给 child 打 hStopRequested——runner close
 *     判定靠它走「⏹ 已停止」交付。
 *  ③ 落盘 + 重启恢复：已结束历史重新进面板；register 没 end 的 → orphaned，
 *     且恢复幂等（不重报）。
 *  ④ listByChat 纯读：调用前后任务状态零变化。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createBackgroundRegistry, fmtElapsed } from '../lib/background-tasks.mjs'

function fakeChild() {
  const c = new EventEmitter()
  c.killed = []
  c.kill = (sig) => c.killed.push(sig)
  return c
}

async function mkRegistry() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bg-reg-'))
  await fs.mkdir(path.join(root, 'u1'), { recursive: true })
  return { reg: createBackgroundRegistry({ usersRoot: root }), root }
}

test('生命周期：register→end 幂等；stopByHandle 只杀自己的 child', async () => {
  const { reg } = await mkRegistry()
  const hA = await reg.register({ uid: 'u1', chatId: 'oc_1', sessionKey: 'sk', prompt: 'A 任务' })
  const hB = await reg.register({ uid: 'u1', chatId: 'oc_1', sessionKey: 'sk', prompt: 'B 任务' })
  assert.notEqual(hA, hB)
  const childA = fakeChild()
  const childB = fakeChild()
  reg.attachChildren(hA, [childA])
  reg.attachChildren(hB, [childB])

  const r = await reg.stopByHandle(hA)
  assert.equal(r.ok, true)
  assert.equal(childA.hStopRequested, true, 'child 级停止标记是 runner close 判定的依据')
  assert.deepEqual(childA.killed, ['SIGTERM'])
  assert.equal(childB.killed.length, 0, '停 A 绝不能碰 B 的 child')
  assert.equal(reg.get(hA).status, 'stopped')
  assert.equal(reg.get(hB).status, 'running')

  assert.equal(await reg.end(hB), true)
  assert.equal(await reg.end(hB), false, 'end 幂等')
  assert.equal((await reg.stopByHandle(hB)).ok, false, '已结束的不能再停')
  assert.deepEqual(await reg.stopByHandle('zzzz'), { ok: false, reason: 'not_found' })
})

test('listByChat 纯读且按 chat 隔离；running 升序 recent 按结束倒序', async () => {
  const { reg } = await mkRegistry()
  const h1 = await reg.register({ uid: 'u1', chatId: 'oc_1', prompt: 'p1' })
  await reg.register({ uid: 'u1', chatId: 'oc_2', prompt: '别的聊天' })
  const h3 = await reg.register({ uid: 'u1', chatId: 'oc_1', prompt: 'p3' })
  await reg.end(h3)
  const v = reg.listByChat('oc_1')
  assert.deepEqual(v.running.map((r) => r.handle), [h1])
  assert.deepEqual(v.recent.map((r) => r.handle), [h3])
  assert.equal(reg.get(h1).status, 'running', 'list 是纯读，不许动任务')
})

test('落盘+重启恢复：没 end 的标 orphaned，恢复幂等', async () => {
  const { reg, root } = await mkRegistry()
  const hDone = await reg.register({ uid: 'u1', chatId: 'oc_1', prompt: '会完成的' })
  const hOrphan = await reg.register({ uid: 'u1', chatId: 'oc_1', prompt: '会被重启杀掉的长任务' })
  reg.recordResult(hDone, { ok: true, sec: 12, reply: '已完成结果' })
  await reg.end(hDone)

  // 模拟重启：新注册表实例读同一份落盘
  const reg2 = createBackgroundRegistry({ usersRoot: root })
  const orphans = await reg2.recoverOrphans('u1')
  assert.equal(orphans.length, 1)
  assert.match(orphans[0].promptPreview, /长任务/)
  assert.ok(orphans[0].chatId, '孤儿记录必须带 chatId，不然没法通知用户')
  const restored = reg2.listByChat('oc_1')
  assert.deepEqual(restored.running, [], '重启后的 open 任务必须转 orphan，不得继续显示在跑')
  assert.deepEqual(
    new Set(restored.recent.map((r) => r.originalHandle)),
    new Set([hDone, hOrphan]),
    '已结束与 orphan 都必须恢复进最近历史',
  )
  assert.equal(restored.recent.find((r) => r.originalHandle === hDone).result.digest, '已完成结果')
  assert.equal(restored.recent.find((r) => r.originalHandle === hOrphan).status, 'orphaned')
  // 幂等：再恢复一次不重报
  assert.deepEqual(await reg2.recoverOrphans('u1'), [])
  assert.equal(reg2.listByChat('oc_1').recent.length, 2, '重复恢复不能复制历史记录')
  // 无落盘用户（owner 内存态）恢复为空
  assert.deepEqual(await reg2.recoverOrphans(''), [])
})

test('fmtElapsed 人话', () => {
  assert.equal(fmtElapsed(45_000), '45s')
  assert.equal(fmtElapsed(150_000), '2 分 30s')
  assert.equal(fmtElapsed(600_000), '10 分')
})

test('F5.3 attachChild：在跑句柄可追加（停止够得着续跑轮）；已结束返回 false', async () => {
  const { reg } = await mkRegistry()
  const h = await reg.register({ uid: 'u1', chatId: 'oc_1', prompt: '长任务' })
  const round2 = { kills: [], kill(sig) { this.kills.push(sig) } }
  assert.equal(reg.attachChild(h, round2), true, '在跑句柄必须接收续跑轮 child')
  await reg.stopByHandle(h)
  assert.equal(round2.hStopRequested, true, '停止必须打到续跑轮 child 上')
  assert.ok(round2.kills.includes('SIGTERM'), '停止要真发信号')
  // 已结束/不存在 → false（调用方回落 sessionRuntime 注册）
  const h2 = await reg.register({ uid: 'u1', chatId: 'oc_1', prompt: 'x' })
  await reg.end(h2)
  assert.equal(reg.attachChild(h2, { kill() {} }), false)
  assert.equal(reg.attachChild('nope', { kill() {} }), false)
})
