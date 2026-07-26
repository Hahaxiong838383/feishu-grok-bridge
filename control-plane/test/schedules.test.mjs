/**
 * F3 · 定时任务（控制面）。
 *
 * 锁四件事：①store 的 upsert 合并语义（toggle 只传 enabled 不丢 prompt）；
 * ②server 校验（名字/时间/长度/每人 5 条上限）与端点存在；③internal 下发
 * defHash 覆盖全部行为字段（任一变化=新实例，执行面据此重置 no-backfill
 * 基线）；④dashboard 渲染定时任务 pane。
 *
 * 跑：node --test test/schedules.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { createStore } from '../lib/store.mjs'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-schedstore-'))

async function mkStore() {
  const store = createStore(path.join(tmp, `s-${Math.random().toString(36).slice(2)}.json`))
  await store.load()
  await store.upsert('u1', { appId: 'cli_x', openId: 'ou_1', engine: 'grok' })
  return store
}

test('store：upsert 合并语义——toggle 只传 enabled 不丢 prompt/hhmm', async () => {
  const store = await mkStore()
  await store.saveSchedule('u1', { name: '晨报', hhmm: '09:00', prompt: '做晨报', enabled: true })
  await store.saveSchedule('u1', { name: '晨报', enabled: false })
  const [s] = store.listSchedules('u1')
  assert.equal(s.prompt, '做晨报', 'toggle 丢了 prompt')
  assert.equal(s.hhmm, '09:00', 'toggle 丢了 hhmm')
  assert.equal(s.enabled, false)
  assert.ok(s.createdAt, '缺 createdAt')
  // 删除
  assert.equal(await store.deleteSchedule('u1', '晨报'), true)
  assert.equal(store.listSchedules('u1').length, 0)
  assert.equal(await store.deleteSchedule('u1', '不存在'), false)
})

test('server：schedule 端点与校验齐全（源码断言）', async () => {
  const src = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const save = src.match(/p === '\/api\/schedule-save'[\s\S]*?\n        \}/)[0]
  assert.ok(/1,20\}\$\//.test(save.replace(/\{/g, '{')) || save.includes('{1,20}$'), '缺任务名长度校验')
  assert.ok(save.includes('([01]\\d|2[0-3]):[0-5]\\d'), '缺 HH:MM 校验')
  assert.ok(save.includes('2000'), '缺 prompt 长度上限')
  assert.ok(save.includes('>= 5') || save.includes('length >= 5'), '缺每人 5 条上限')
  assert.ok(src.includes("p === '/api/schedule-delete'"), '缺删除端点')
  const internal = src.match(/p === '\/internal\/schedules'[\s\S]*?\n        \}/)[0]
  // defHash 必须覆盖 name/hhmm/prompt/enabled 四个行为字段
  assert.ok(/sch\.name\}\|\$\{sch\.hhmm\}\|\$\{sch\.prompt\}\|\$\{enabled\}/.test(internal.replace(/\s+/g, '')) || internal.includes('${sch.name}|${sch.hhmm}|${sch.prompt}|${enabled}'), 'defHash 没覆盖全部行为字段')
  assert.ok(internal.includes('if (!u.appId) continue'), '未激活用户不该下发')
})

test('dashboard：定时任务 pane 渲染（列表 + 表单 + 保存函数）', async () => {
  const { dashboardPage } = await import('../lib/html.mjs')
  const page = dashboardPage(
    { uid: 'u1', engine: 'grok', appId: 'cli_1', xai: {}, kimi: {} },
    {
      mySkills: [],
      sharedSkills: [],
      schedules: [{ name: '晨报', hhmm: '09:00', prompt: '做晨报', enabled: true }],
    },
  )
  assert.ok(page.includes('定时任务'), '缺定时任务导航')
  assert.ok(page.includes('晨报') && page.includes('每天 09:00'), '任务行没渲染')
  assert.ok(page.includes('function schedSave') || page.includes('async function schedSave'), '缺保存函数')
  assert.ok(page.includes("schedToggle('晨报',false)"), '缺停用按钮调用')
  // 无任务时给引导文案，不渲染空列表
  const empty = dashboardPage(
    { uid: 'u1', engine: 'grok', appId: 'cli_1', xai: {}, kimi: {} },
    { mySkills: [], sharedSkills: [], schedules: [] },
  )
  assert.ok(empty.includes('还没有定时任务'), '空态缺引导')
})

test('回归锁：rail 每个导航项都必须在 H_TABS 白名单里（缺了=点击不跳转）', async () => {
  const { dashboardPage } = await import('../lib/html.mjs')
  const page = dashboardPage(
    { uid: 'u1', engine: 'grok', appId: 'cli_1', xai: {}, kimi: {} },
    { mySkills: [], sharedSkills: [], schedules: [] },
  )
  // 2026-07-27 真机实锤：加了 rail 项和 pane 却漏了 shellTabJs 白名单，
  // hTab 落回默认 tab，用户看到「点了不动」。三处消费点必须同步。
  const tabs = JSON.parse(page.match(/const H_TABS=(\[[^\]]*\])/)[1])
  for (const m of page.matchAll(/data-tab="([a-z0-9_-]+)"/g)) {
    assert.ok(tabs.includes(m[1]), `rail 项 ${m[1]} 不在 H_TABS 白名单，点击会被回落`)
  }
  assert.ok(tabs.includes('schedule'), 'schedule 必须在白名单')
})
