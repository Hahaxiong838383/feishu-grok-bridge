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
import { boundedRequestId } from '../lib/runner-rpc.mjs'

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
    sendCard: async (_c, receiveId, card, _requestUuid, receiveIdType = 'open_id') => {
      delivered.push({ openId: receiveId, receiveIdType, card })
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

const ONCE = (over = {}) => ({
  uid: 'u1',
  appId: 'app1',
  openId: 'ou_x',
  id: 'once-11111111-2222-4333-8444-555555555555',
  kind: 'once',
  name: '合同提醒',
  runAt: '2026-08-06T12:00:00.000Z',
  timezone: 'Asia/Shanghai',
  prompt: '提醒我检查合同进度',
  recipient: 'self',
  sendAs: 'bot',
  actionType: 'reminder',
  status: 'pending',
  enabled: true,
  defHash: 'once-h1',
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

test('一次性提醒：到点直接发给本人，不唤起 LLM，并回报 messageId', async () => {
  const nowRef = { t: fixedNow('2026-08-06T11:59:00Z') }
  const sent = []
  const reports = []
  const stateFile = path.join(tmp, 'state-once-direct.json')
  const scheduler = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: [ONCE()] }),
    getHandle: () => ({
      client: {},
      health: { connected: true },
      runProactiveTask: async () => assert.fail('一次性固定提醒不得烧 LLM'),
    }),
    sendCard: async (_client, openId, card, requestUuid, receiveIdType) => {
      sent.push({ openId, card, requestUuid, receiveIdType })
      return 'om_once_1'
    },
    reportResult: async (uid, id, result) => reports.push({ uid, id, result }),
    stateFile,
    now: () => nowRef.t,
    log: () => {},
  })
  await scheduler.tickOnce()
  assert.equal(sent.length, 0)
  nowRef.t = fixedNow('2026-08-06T12:00:05Z')
  await scheduler.tickOnce()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].openId, 'ou_x')
  assert.equal(sent[0].receiveIdType, 'open_id')
  assert.equal(sent[0].card.body, '提醒我检查合同进度')
  assert.match(sent[0].requestUuid, /^sched-once-/)
  assert.equal(reports[0].result.status, 'delivered')
  assert.equal(reports[0].result.messageId, 'om_once_1')

  const restarted = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: [ONCE()] }),
    getHandle: () => ({ client: {}, health: { connected: true } }),
    sendCard: async () => assert.fail('重启后不得重复发送已送达提醒'),
    stateFile,
    now: () => nowRef.t + 60_000,
    log: () => {},
  })
  await restarted.tickOnce()
})

test('一次性提醒：授权跨用户使用来源 Bot + 目标 union_id，不退回创建者 open_id', async () => {
  const nowRef = { t: fixedNow('2026-08-05T12:00:05Z') }
  const sent = []
  const def = ONCE({
    runAt: '2026-08-05T12:00:00.000Z',
    recipient: 'user:u-owner',
    recipientUid: 'u-owner',
    recipientName: '川哥',
    receiveId: 'on_owner',
    receiveIdType: 'union_id',
  })
  const scheduler = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: [def] }),
    getHandle: (appId) => ({ appId, client: { source: appId }, health: { connected: true } }),
    sendCard: async (client, receiveId, _card, _requestUuid, receiveIdType) => {
      sent.push({ source: client.source, receiveId, receiveIdType })
      return 'om_cross_user'
    },
    reportResult: async () => {},
    stateFile: path.join(tmp, 'state-once-cross-user.json'),
    now: () => nowRef.t,
    log: () => {},
  })
  await scheduler.tickOnce()
  assert.deepEqual(sent, [{ source: 'app1', receiveId: 'on_owner', receiveIdType: 'union_id' }])
})

test('一次性提醒：飞书 230013 是永久失败，点名可用范围且不重试', async () => {
  const reports = []
  let attempts = 0
  const error = new Error('Request failed with status code 400')
  error.response = { data: { code: 230013, msg: 'Bot has NO availability to this user.' } }
  const scheduler = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: [ONCE({ runAt: '2026-08-05T12:00:00.000Z' })] }),
    getHandle: () => ({ client: {}, health: { connected: true } }),
    sendCard: async () => { attempts += 1; throw error },
    reportResult: async (_uid, _id, result) => reports.push(result),
    stateFile: path.join(tmp, 'state-once-unavailable.json'),
    now: () => fixedNow('2026-08-05T12:00:05Z'),
    log: () => {},
  })
  await scheduler.tickOnce()
  await scheduler.tickOnce()
  assert.equal(attempts, 1)
  assert.equal(reports[0].status, 'failed')
  assert.match(reports[0].error, /230013/)
  assert.match(reports[0].error, /可用范围/)
})

test('一次性提醒 UID 灰度名单只放行指定租户', async () => {
  let sent = 0
  const scheduler = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: [ONCE()] }),
    getHandle: () => ({ client: {}, health: { connected: true } }),
    sendCard: async () => { sent += 1 },
    stateFile: path.join(tmp, 'state-once-uid-gate.json'),
    now: () => fixedNow('2026-08-06T12:00:05Z'),
    onceAllowedUids: 'u-other',
    log: () => {},
  })
  await scheduler.tickOnce()
  assert.equal(sent, 0)
})

test('一次性提醒：发送失败在迟到窗口内重试，幂等键稳定且最多只成功一次', async () => {
  const nowRef = { t: fixedNow('2026-08-06T12:00:01Z') }
  const requestUuids = []
  const reports = []
  let attempts = 0
  const scheduler = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: [ONCE()] }),
    getHandle: () => ({ client: {}, health: { connected: true } }),
    sendCard: async (_client, _openId, _card, requestUuid) => {
      requestUuids.push(requestUuid)
      attempts += 1
      if (attempts === 1) throw new Error('temporary send failure')
      return 'om_retry_ok'
    },
    reportResult: async (_uid, _id, result) => reports.push(result),
    stateFile: path.join(tmp, 'state-once-retry.json'),
    now: () => nowRef.t,
    log: () => {},
  })
  await scheduler.tickOnce()
  assert.equal(attempts, 1)
  assert.equal(reports.length, 0, '可重试失败不该提前报终态')
  nowRef.t += 16_000
  await scheduler.tickOnce()
  assert.equal(attempts, 2)
  assert.equal(requestUuids[0], requestUuids[1], '重试必须复用稳定幂等键')
  assert.equal(reports[0].status, 'delivered')
  await scheduler.tickOnce()
  assert.equal(attempts, 2, '送达后不得再次发送')
})

test('一次性提醒：超过 30 分钟只记 missed，不迟到骚扰用户', async () => {
  const reports = []
  const scheduler = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: [ONCE()] }),
    getHandle: () => ({ client: {}, health: { connected: true } }),
    sendCard: async () => assert.fail('过补发窗口不得发送'),
    reportResult: async (_uid, _id, result) => reports.push(result),
    stateFile: path.join(tmp, 'state-once-missed.json'),
    now: () => fixedNow('2026-08-06T12:31:00Z'),
    log: () => {},
  })
  await scheduler.tickOnce()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(reports[0].status, 'missed')
  assert.match(reports[0].error, /30 分钟/)
})

test('一次性提醒熔断关闭时不触发，且不影响每日任务定义', async () => {
  const nowRef = { t: fixedNow('2026-08-06T12:01:00+08:00') }
  let defs = [ONCE()]
  let sent = 0
  const scheduler = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: defs }),
    getHandle: () => ({
      client: {}, health: { connected: true },
      runScheduledTask: async () => 'daily-ok',
    }),
    sendCard: async () => { sent += 1 },
    stateFile: path.join(tmp, 'state-once-disabled.json'),
    now: () => nowRef.t,
    onceEnabled: false,
    log: () => {},
  })
  await scheduler.tickOnce()
  assert.equal(sent, 0)
  defs = [DEF({ hhmm: '12:02', defHash: 'daily-after-once-off' })]
  await scheduler.tickOnce()
  nowRef.t = fixedNow('2026-08-06T12:02:01+08:00')
  await scheduler.tickOnce()
  assert.equal(sent, 1, '关闭一次性提醒不应关闭每日任务')
})

test('daily 的 RPC 请求键跨天必须不同（2026-08-12 晨报冻结事故的生产者侧锚）', async () => {
  // 真实长度样本：uid 12 字符 + defHash 40 hex → taskId 前缀恰好 ≥50。
  // 旧链路 bridge 对 requestUuid slice(0,50) 把时间戳切光 → 跨天同键 →
  // runner-rpc 已完成重放 → 每条 daily 只有第一天真跑。
  const nowRef = { t: fixedNow('2026-08-12T08:59:00+08:00') }
  const captured = []
  const stateFile = path.join(tmp, 'state-requuid.json')
  const def = DEF({ uid: 'u-01481f4a32', defHash: 'df88838f54fec4769966b38ab545d05cd6181428' })
  const scheduler = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: [def] }),
    getHandle: () => ({
      client: {},
      health: { connected: true },
      runProactiveTask: async (options) => {
        captured.push(String(options.requestUuid || ''))
        return { messageId: 'om_requuid' }
      },
    }),
    sendCard: async () => assert.fail('daily 走统一主动入口，调度器不得直接发卡'),
    stateFile,
    now: () => nowRef.t,
    log: () => {},
  })
  await scheduler.tickOnce()
  nowRef.t = fixedNow('2026-08-12T09:01:00+08:00')
  await scheduler.tickOnce()
  nowRef.t = fixedNow('2026-08-13T08:59:00+08:00')
  await scheduler.tickOnce()
  nowRef.t = fixedNow('2026-08-13T09:01:00+08:00')
  await scheduler.tickOnce()
  assert.equal(captured.length, 2, '两天必须各触发一次')
  // 死亡区间锚：原始键在旧 slice(0,50) 行为下确实碰撞——样本失真时这行先红
  assert.equal(captured[0].slice(0, 50), captured[1].slice(0, 50))
  assert.notEqual(captured[0], captured[1], '原始键必须带跨天差异（时间戳）')
  // 与消费端复合：bridge 用 boundedRequestId 限长后，跨天仍必须异键
  assert.notEqual(boundedRequestId(captured[0]), boundedRequestId(captured[1]))
  assert.ok(boundedRequestId(captured[0]).length <= 50)
})

test('每日任务只等自己的出口，跨重启保留待发，恢复后只运行一次', async () => {
  const nowRef = { t: fixedNow('2026-12-26T08:59:00+08:00') }
  const jobs = [DEF(), DEF({ appId:'app2', uid:'u2', name:'自检', defHash:'h2' })]
  const calls = []
  const deps = mkDeps({ defs: () => jobs, nowRef })
  let blocked = true
  deps.getHandle = id => ({
    client: {}, egressHealth: { isDown: () => id === 'app1' && blocked },
    runProactiveTask: async () => { calls.push(id); return {} },
  })
  let scheduler = createScheduler(deps)
  await scheduler.tickOnce()
  nowRef.t += 60000
  await scheduler.tickOnce()
  assert.deepEqual(calls, ['app2'])
  const waiting = Object.values(JSON.parse(await fs.readFile(deps.stateFile)).entries).find(e => e.pendingSince)
  assert.equal(waiting.startedAt, undefined)
  scheduler = createScheduler(deps)
  nowRef.t += 60000
  await scheduler.tickOnce()
  assert.deepEqual(calls, ['app2'])
  blocked = false
  nowRef.t += 60000
  await scheduler.tickOnce()
  await scheduler.tickOnce()
  assert.deepEqual(calls, ['app2', 'app1'])
})

test('每日任务出口持续异常时最多等待五分钟，进入原失败流程后不重放', async () => {
  const nowRef = { t: fixedNow('2026-12-26T08:59:00+08:00') }
  const deps = mkDeps({ defs: () => [DEF()], nowRef })
  let attempts = 0
  deps.getHandle = () => ({
    client: {}, egressHealth: { isDown: () => true },
    runProactiveTask: async () => { attempts++; throw Error('H_EGRESS_DOWN') },
  })
  const s = createScheduler(deps)
  await s.tickOnce()
  for (let i=0; i<5; i++) {
    nowRef.t += 60000
    await s.tickOnce()
    assert.equal(attempts, 0)
  }
  nowRef.t += 60000
  await s.tickOnce()
  await s.tickOnce()
  assert.equal(attempts, 1)
})

test('等待出口时更改任务定义会取消旧任务，直发提醒不等模型', async () => {
  const nowRef = { t: fixedNow('2026-12-26T08:59:00+08:00') }
  const delivered = []
  const fired = []
  let def = DEF()
  const once = ONCE({ runAt:'2026-12-26T01:00:00Z' })
  const deps = mkDeps({ defs: () => [def, once], nowRef, fired, delivered })
  const h = deps.getHandle()
  let down = true
  deps.getHandle = () => ({ ...h, egressHealth: { isDown: () => down } })
  const s = createScheduler(deps)
  await s.tickOnce()
  nowRef.t += 60000
  await s.tickOnce()
  assert.equal(delivered.length, 1)
  assert.equal(fired.length, 0)
  def = DEF({ defHash: 'changed' })
  down = false
  nowRef.t += 60000
  await s.tickOnce()
  assert.equal(fired.length, 0)
})
