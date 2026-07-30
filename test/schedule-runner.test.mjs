/**
 * F3 · 调度器语义测试（penguin 移植的四条铁律逐条锁死）。
 *
 * 跑：node --test test/schedule-runner.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  createScheduler,
  latestDailySlot,
  scheduledPrompt,
} from '../lib/schedule-runner.mjs'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-sched-'))

function fixedNow(iso) {
  return new Date(iso).getTime()
}

test('latestDailySlot：未到点取昨天、已过点取今天、非法返回 null', () => {
  const now = fixedNow('2026-07-27T08:30:00+08:00')
  const past = latestDailySlot('08:00', now)
  assert.equal(new Date(past).getHours(), 8)
  assert.ok(now - past === 30 * 60_000, '已过点应取今天 08:00')
  const future = latestDailySlot('09:00', now)
  assert.ok(now - future > 23 * 3600_000, '未到点应取昨天 09:00')
  assert.equal(latestDailySlot('25:00', now), null)
  assert.equal(latestDailySlot('', now), null)
})

function mkDeps({ defs, nowRef, fired, delivered, handleOk = true }) {
  return {
    fetchDefs: async () => ({ ok: true, schedules: defs() }),
    getHandle: () =>
      handleOk
        ? {
            client: {},
            health: { connected: true },
            runScheduledTask: async (p, o) => {
              fired.push({ p, o })
              return '任务结果正文'
            },
          }
        : undefined,
    sendCard: async (_c, openId, card) => {
      delivered.push({ openId, card })
    },
    stateFile: path.join(tmp, `state-${Math.random().toString(36).slice(2)}.json`),
    now: () => nowRef.t,
    log: () => {},
  }
}

const DEF = (over = {}) => ({
  uid: 'u1',
  appId: 'app1',
  openId: 'ou_x',
  name: '晨报',
  hhmm: '09:00',
  prompt: '汇总今天要做的事',
  enabled: true,
  defHash: 'h1',
  ...over,
})

test('铁律2 no-backfill：首见任务已过期的 slot 不补发，次日到点才触发', async () => {
  const nowRef = { t: fixedNow('2026-07-27T12:00:00+08:00') } // 今天 09:00 已过
  const fired = []
  const delivered = []
  const s = createScheduler(mkDeps({ defs: () => [DEF()], nowRef, fired, delivered }))
  await s.tickOnce()
  assert.equal(fired.length, 0, '首见不该补发今天已过的 09:00')
  // 时间推进到第二天 09:01 → 触发
  nowRef.t = fixedNow('2026-07-28T09:01:00+08:00')
  await s.tickOnce()
  assert.equal(fired.length, 1, '次日到点应触发')
  assert.ok(fired[0].p.includes('定时任务触发'), '触发 prompt 缺来源框定块')
  assert.ok(fired[0].p.includes('晨报'))
  assert.equal(delivered.length, 1, '结果没送达')
  assert.ok(delivered[0].card.body.includes('任务结果正文'))
  // 同 slot 不重复触发（消费即不重试）
  nowRef.t = fixedNow('2026-07-28T09:30:00+08:00')
  await s.tickOnce()
  assert.equal(fired.length, 1, '同一 slot 被重复消费了')
})

test('defHash 变更 = 新任务实例：重置基线，不用旧 slot 立即触发', async () => {
  const nowRef = { t: fixedNow('2026-07-27T08:00:00+08:00') }
  const fired = []
  const delivered = []
  let defs = [DEF()]
  const s = createScheduler(mkDeps({ defs: () => defs, nowRef, fired, delivered }))
  await s.tickOnce() // 注册（09:00 未到）
  nowRef.t = fixedNow('2026-07-27T09:05:00+08:00')
  await s.tickOnce()
  assert.equal(fired.length, 1, '第一次到点应触发')
  // 用户改了 prompt（defHash 变）→ 当天 09:00 已消费过也不再补发
  defs = [DEF({ prompt: '新内容', defHash: 'h2' })]
  nowRef.t = fixedNow('2026-07-27T10:00:00+08:00')
  await s.tickOnce()
  assert.equal(fired.length, 1, 'defHash 变更不该立即补发已过 slot')
  nowRef.t = fixedNow('2026-07-28T09:01:00+08:00')
  await s.tickOnce()
  assert.equal(fired.length, 2, '新实例次日到点应触发')
  assert.ok(fired[1].p.includes('新内容'))
})

test('disabled 不触发；重新启用后从未来 slot 开始（defHash 含 enabled）', async () => {
  const nowRef = { t: fixedNow('2026-07-27T08:00:00+08:00') }
  const fired = []
  const delivered = []
  let defs = [DEF({ enabled: false, defHash: 'h-off' })]
  const s = createScheduler(mkDeps({ defs: () => defs, nowRef, fired, delivered }))
  await s.tickOnce()
  nowRef.t = fixedNow('2026-07-27T09:05:00+08:00')
  await s.tickOnce()
  assert.equal(fired.length, 0, '停用任务不该触发')
  defs = [DEF({ defHash: 'h-on' })] // 重新启用（hash 变 → 新基线，09:00 已过不补）
  await s.tickOnce()
  assert.equal(fired.length, 0, '重新启用不该补发已过 slot')
})

test('铁律4 忙时排队：handle 掉线时 pending 保留至多一条，恢复后送达', async () => {
  const nowRef = { t: fixedNow('2026-07-27T08:00:00+08:00') }
  const fired = []
  const delivered = []
  let handleUp = false // 可变开关：闭包内实时判定（解构后改 deps 属性无效）
  const deps = mkDeps({ defs: () => [DEF()], nowRef, fired, delivered })
  deps.getHandle = () =>
    handleUp
      ? {
          client: {},
          health: { connected: true },
          runScheduledTask: async (p) => {
            fired.push({ p })
            return 'ok'
          },
        }
      : undefined
  const s = createScheduler(deps)
  await s.tickOnce() // 注册
  nowRef.t = fixedNow('2026-07-27T09:05:00+08:00')
  await s.tickOnce() // 到点但 handle 不在 → 留 pending
  assert.equal(fired.length, 0)
  assert.equal(s._pending.size, 1, '应有一条 pending')
  await s.tickOnce() // 再 tick 也只有一条（Set 去重）
  assert.equal(s._pending.size, 1, 'pending 不该堆积')
  handleUp = true // handle 恢复
  await s.tickOnce()
  assert.equal(fired.length, 1, '恢复后应送达')
  assert.equal(s._pending.size, 0)
})

test('执行失败推失败卡（不静默）；控制面删任务后 state/pending 清理', async () => {
  const nowRef = { t: fixedNow('2026-07-27T08:59:00+08:00') }
  const delivered = []
  let defs = [DEF()]
  const deps = {
    fetchDefs: async () => ({ ok: true, schedules: defs }),
    getHandle: () => ({
      client: {},
      health: { connected: true },
      runScheduledTask: async () => {
        throw new Error('engine exploded')
      },
    }),
    sendCard: async (_c, openId, card) => delivered.push({ openId, card }),
    stateFile: path.join(tmp, 'state-fail.json'),
    now: () => nowRef.t,
    log: () => {},
  }
  const s = createScheduler(deps)
  await s.tickOnce()
  nowRef.t = fixedNow('2026-07-27T09:01:00+08:00')
  await s.tickOnce()
  assert.equal(delivered.length, 1, '失败也必须告知用户')
  assert.ok(delivered[0].card.title.includes('失败'))
  // 控制面删掉任务 → 下 tick 清 state
  defs = []
  await s.tickOnce()
  const raw = JSON.parse(await fs.readFile(deps.stateFile, 'utf8'))
  assert.deepEqual(raw.entries, {}, '被删任务的 state 没清理')
})

test('scheduledPrompt 框定块字段齐全', () => {
  const p = scheduledPrompt('晨报', '2026-07-27T09:00:00Z', '做点事')
  assert.ok(p.includes('系统自动发起'))
  assert.ok(p.includes('任务名：晨报'))
  assert.ok(p.endsWith('做点事'))
})

test('有统一主动任务入口时，定时任务不再绕过公平容量与可靠送达链', async () => {
  const nowRef = { t: fixedNow('2026-07-29T08:59:00+08:00') }
  const calls = []
  const stateFile = path.join(tmp, 'state-proactive.json')
  const scheduler = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: [DEF()] }),
    getHandle: () => ({
      client: {},
      health: { connected: true },
      runProactiveTask: async (options) => {
        calls.push(options)
        return { messageId: 'om_proactive' }
      },
      runScheduledTask: async () => assert.fail('不得绕回旧 runScheduledTask'),
    }),
    sendCard: async () => assert.fail('主动入口自己负责 Outbox + ACK，调度器不得重复发卡'),
    stateFile,
    now: () => nowRef.t,
    log: () => {},
  })
  await scheduler.tickOnce()
  nowRef.t = fixedNow('2026-07-29T09:01:00+08:00')
  await scheduler.tickOnce()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].source, 'schedule')
  assert.equal(calls[0].receiveIdType, 'open_id')
  assert.ok(calls[0].prompt.includes('系统自动发起'))
})
