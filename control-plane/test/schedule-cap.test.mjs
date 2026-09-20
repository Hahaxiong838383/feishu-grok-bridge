import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DAILY_SCHEDULE_CAP,
  ONCE_SCHEDULE_CAP,
  countActiveSchedules,
  isActiveSchedule,
  scheduleCapError,
} from '../lib/schedule-contract.mjs'

test('名额分池：daily 与 once 各自计数，终态与停用不占名额', () => {
  const list = [
    { kind: 'daily', enabled: true, status: 'active' },
    { kind: 'daily', enabled: false, status: 'active' },        // 停用
    { kind: 'daily', enabled: true, status: 'cancelled' },      // 终态
    { enabled: true, status: 'active' },                        // 老记录无 kind = daily
    { kind: 'once', enabled: true, status: 'pending' },
    { kind: 'once', enabled: false, status: 'delivered' },      // 已触发
    { kind: 'once', enabled: true, status: 'failed' },
    { kind: 'once', enabled: true, status: 'missed' },
    { kind: 'once', enabled: true, status: 'pending' },
  ]
  assert.deepEqual(countActiveSchedules(list), { daily: 2, once: 2 })
  assert.deepEqual(countActiveSchedules([]), { daily: 0, once: 0 })
  assert.deepEqual(countActiveSchedules(undefined), { daily: 0, once: 0 })
  assert.equal(isActiveSchedule({ kind: 'once', status: 'pending' }), true)
  assert.equal(isActiveSchedule({ kind: 'once', status: 'delivered' }), false)
})

test('上限是 20/20；文案必须说清「本次没有创建」并给出释放名额的动作', () => {
  assert.equal(DAILY_SCHEDULE_CAP, 20)
  assert.equal(ONCE_SCHEDULE_CAP, 20)
  const cli = scheduleCapError('once')
  assert.match(cli, /最多 20 个待触发的一次性提醒/)
  assert.match(cli, /本次没有创建/)
  assert.match(cli, /h-schedule list/)
  assert.match(cli, /cancel --id/)
  const daily = scheduleCapError('daily', { surface: 'cli' })
  assert.match(daily, /最多 20 个启用中的每日任务/)
  const console = scheduleCapError('daily', { surface: 'console' })
  assert.match(console, /最多 20 个启用中的每日任务/)
  assert.doesNotMatch(console, /h-schedule/, '用户后台表单不该看到 CLI 指令')
})
