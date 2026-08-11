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
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import net from 'node:net'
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
  // defHash 统一走共享契约：每日与一次性提醒的行为字段不能在控制面另抄一份。
  assert.ok(internal.includes('scheduleDefinitionHashInput(sch)'), 'defHash 没走共享 schedule 契约')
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

test('一次性提醒内部端点真跑：本人 + 显式授权收件人，未授权拒绝且结果持久化', async (t) => {
  const serverPath = new URL('../server.mjs', import.meta.url).pathname
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-once-schedule-route-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const dataDir = path.join(dir, 'data')
  await fs.mkdir(dataDir, { recursive: true })
  await fs.writeFile(path.join(dataDir, 'users.json'), JSON.stringify({
    users: {
      'u-reminder': {
        uid: 'u-reminder', name: '提醒用户', engine: 'xai', status: 'active', active: true,
        appId: 'cli_reminder', openId: 'ou_reminder', unionId: 'on_sender', schedules: [],
      },
      'u-owner': {
        uid: 'u-owner', name: '川哥', engine: 'xai', status: 'active', active: true,
        appId: 'cli_owner', openId: 'ou_owner', unionId: 'on_owner', schedules: [],
      },
    },
    persons: {},
  }))
  await fs.writeFile(path.join(dataDir, 'reminder-recipient-grants.json'), JSON.stringify({
    version: 1,
    grants: [{
      senderUid: 'u-reminder', recipientUid: 'u-owner', aliases: ['川哥', '陈川'], active: true,
    }],
  }))

  const stub = path.join(dir, 'stub-qrcode.mjs')
  await fs.writeFile(stub, "export default { toDataURL: async () => 'data:,' }\n")
  const hook = path.join(dir, 'loader.mjs')
  await fs.writeFile(hook, `
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
register(pathToFileURL(${JSON.stringify(path.join(dir, 'resolve-hook.mjs'))}))
`)
  await fs.writeFile(path.join(dir, 'resolve-hook.mjs'), `
export async function resolve(specifier, context, next) {
  if (specifier === 'qrcode') return { url: ${JSON.stringify(new URL(`file://${dir}/stub-qrcode.mjs`).href)}, shortCircuit: true }
  return next(specifier, context)
}
`)

  const port = await new Promise((resolve) => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port: selected } = probe.address()
      probe.close(() => resolve(selected))
    })
  })
  const token = 'test-service-token-0123456789abcdefgh'
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['--import', hook, serverPath], {
    env: {
      ...process.env,
      PORT: String(port), HOST: '127.0.0.1', BASE_URL: base, DATA_DIR: dataDir,
      SERVICE_TOKEN: token,
      SESSION_SECRET: 'test-session-secret-0123456789abcdefgh',
      VAULT_KEY_FILE: path.join(dataDir, '.vault-key'),
      ADMIN_PASSWORD: 'test-admin',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk })
  child.stderr.on('data', (chunk) => { logs += chunk })
  t.after(() => child.kill('SIGKILL'))

  let up = false
  for (let index = 0; index < 120 && !up; index += 1) {
    if (child.exitCode !== null) break
    try {
      await fetch(base, { signal: AbortSignal.timeout(500) })
      up = true
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  assert.ok(up, `控制面没起来：${logs.slice(-800)}`)
  const call = async (pathname, body) => {
    const response = await fetch(`${base}${pathname}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: response.status, body: await response.json() }
  }
  const runAt = new Date(Date.now() + 60 * 60_000).toISOString()

  const thirdParty = await call('/internal/schedule-action', {
    uid: 'u-reminder', action: 'create', name: 'NDA提醒', runAt,
    timezone: 'Asia/Shanghai', recipient: 'alex', content: '提醒 Alex',
  })
  assert.equal(thirdParty.status, 400)
  assert.match(thirdParty.body.error, /尚未授权/)

  const created = await call('/internal/schedule-action', {
    uid: 'u-reminder', action: 'create', name: '本人提醒', runAt,
    timezone: 'Asia/Shanghai', recipient: 'self', content: '提醒我检查合同',
  })
  assert.equal(created.status, 200, JSON.stringify(created.body))
  assert.match(created.body.schedule.id, /^once-/)
  assert.equal(created.body.schedule.status, 'pending')
  assert.equal(created.body.schedule.recipient, 'self')
  assert.equal(created.body.schedule.recipientUid, 'u-reminder')
  assert.equal(created.body.schedule.receiveIdType, 'open_id')

  const createdForOwner = await call('/internal/schedule-action', {
    uid: 'u-reminder', action: 'create', name: '跨用户提醒', runAt,
    timezone: 'Asia/Shanghai', recipient: '川哥', content: '提醒川哥验收',
  })
  assert.equal(createdForOwner.status, 200, JSON.stringify(createdForOwner.body))
  assert.equal(createdForOwner.body.schedule.recipient, 'user:u-owner')
  assert.equal(createdForOwner.body.schedule.recipientUid, 'u-owner')
  assert.equal(createdForOwner.body.schedule.recipientName, '川哥')
  assert.equal(createdForOwner.body.schedule.receiveIdType, 'union_id')

  const listed = await call('/internal/schedule-action', { uid: 'u-reminder', action: 'list' })
  assert.equal(listed.status, 200)
  assert.equal(listed.body.schedules.length, 2)
  assert.equal(listed.body.schedules.some((schedule) => schedule.receiveId), false, '公开列表不得暴露收件人 ID')

  const definitions = await call('/internal/schedules')
  const crossDefinition = definitions.body.schedules.find((schedule) => schedule.id === createdForOwner.body.schedule.id)
  assert.equal(crossDefinition.receiveId, 'on_owner')
  assert.equal(crossDefinition.receiveIdType, 'union_id')

  const cancelled = await call('/internal/schedule-action', {
    uid: 'u-reminder', action: 'cancel', id: created.body.schedule.id,
  })
  assert.equal(cancelled.status, 200)
  assert.equal(cancelled.body.schedule.status, 'cancelled')
  const lateResult = await call('/internal/schedule-result', {
    uid: 'u-reminder', id: created.body.schedule.id, status: 'delivered', messageId: 'om_late',
  })
  assert.equal(lateResult.status, 409, '取消后迟到的送达结果不得覆盖 cancelled')

  const created2 = await call('/internal/schedule-action', {
    uid: 'u-reminder', action: 'create', name: '送达提醒',
    runAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
    timezone: 'Asia/Shanghai', recipient: 'self', content: '提醒我验收',
  })
  const delivered = await call('/internal/schedule-result', {
    uid: 'u-reminder', id: created2.body.schedule.id, status: 'delivered', messageId: 'om_delivered',
  })
  assert.equal(delivered.status, 200)
  assert.equal(delivered.body.schedule.messageId, 'om_delivered')
  const duplicate = await call('/internal/schedule-result', {
    uid: 'u-reminder', id: created2.body.schedule.id, status: 'delivered', messageId: 'om_delivered',
  })
  assert.equal(duplicate.status, 200)
  assert.equal(duplicate.body.idempotent, true)

  // —— H-0094：daily 任务的 bot 侧创建面（kind=daily → saveSchedule upsert）——
  const daily = await call('/internal/schedule-action', {
    uid: 'u-owner', action: 'create', kind: 'daily', name: '晨报', hhmm: '09:00',
    timezone: 'Asia/Shanghai', recipient: 'self', content: '生成今日晨报',
  })
  assert.equal(daily.status, 200, JSON.stringify(daily.body))
  assert.match(daily.body.schedule.id, /^daily-/)
  assert.equal(daily.body.schedule.kind, 'daily')
  assert.equal(daily.body.schedule.hhmm, '09:00')
  assert.equal(daily.body.schedule.status, 'active')

  const dailyUpdated = await call('/internal/schedule-action', {
    uid: 'u-owner', action: 'create', kind: 'daily', name: '晨报', hhmm: '09:30',
    timezone: 'Asia/Shanghai', recipient: 'self', content: '生成今日晨报（改点）',
  })
  assert.equal(dailyUpdated.status, 200, JSON.stringify(dailyUpdated.body))
  assert.equal(dailyUpdated.body.schedule.hhmm, '09:30', '同名 daily 必须 upsert 覆盖')
  const ownerList = await call('/internal/schedule-action', { uid: 'u-owner', action: 'list' })
  assert.equal(
    ownerList.body.schedules.filter((schedule) => schedule.kind === 'daily' && schedule.name === '晨报').length,
    1,
    '同名 daily 不得堆出第二条',
  )

  const badHhmm = await call('/internal/schedule-action', {
    uid: 'u-owner', action: 'create', kind: 'daily', name: '坏点', hhmm: '25:00',
    recipient: 'self', content: 'x',
  })
  assert.equal(badHhmm.status, 400)
  assert.match(badHhmm.body.error, /HH:MM/)

  const dailyCross = await call('/internal/schedule-action', {
    uid: 'u-owner', action: 'create', kind: 'daily', name: '跨人晨报', hhmm: '09:00',
    recipient: '川哥', content: 'x',
  })
  assert.equal(dailyCross.status, 400, 'daily 暂不支持跨用户，必须拒绝')

  const dailyDefs = await call('/internal/schedules')
  const dailyDef = dailyDefs.body.schedules.find((schedule) => schedule.id === dailyUpdated.body.schedule.id)
  assert.ok(dailyDef, 'daily 必须进执行面下发')
  assert.equal(dailyDef.kind, 'daily')
  assert.equal(dailyDef.hhmm, '09:30')
  assert.equal(dailyDef.actionType, 'proactive_task')
  assert.ok(dailyDef.defHash, 'daily 缺 defHash')

  const dailyCancelled = await call('/internal/schedule-action', {
    uid: 'u-owner', action: 'cancel', id: dailyUpdated.body.schedule.id,
  })
  assert.equal(dailyCancelled.status, 200, 'daily 必须能按 id 取消')
  assert.equal(dailyCancelled.body.schedule.status, 'cancelled')

  const dailyRevived = await call('/internal/schedule-action', {
    uid: 'u-owner', action: 'create', kind: 'daily', name: '晨报', hhmm: '08:30',
    recipient: 'self', content: '重挂晨报',
  })
  assert.equal(dailyRevived.status, 200)
  assert.equal(dailyRevived.body.schedule.status, 'active', '取消后同名重建必须复活')
})

// —— H-0094：daily 契约纯函数 ——
test('契约：normalizeDailyScheduleInput 正/负向', async () => {
  const { normalizeDailyScheduleInput, newDailySchedule } = await import('../lib/schedule-contract.mjs')
  const ok = normalizeDailyScheduleInput({ name: '晨报', hhmm: '09:00', content: '做晨报' })
  assert.equal(ok.kind, 'daily')
  assert.equal(ok.actionType, 'proactive_task')
  assert.equal(ok.status, 'active')
  assert.equal(ok.recipient, 'self')
  assert.throws(() => normalizeDailyScheduleInput({ name: '晨报', hhmm: '9:00', content: 'x' }), /HH:MM/)
  assert.throws(() => normalizeDailyScheduleInput({ name: '晨报', hhmm: '09:00', content: '' }), /1-2000/)
  assert.throws(() => normalizeDailyScheduleInput({ name: '晨报', hhmm: '09:00', content: 'x', recipient: '别人' }), /本人/)
  assert.throws(() => normalizeDailyScheduleInput({ name: 'x'.repeat(21), hhmm: '09:00', content: 'x' }), /1-20/)
  const def = newDailySchedule({ name: '晨报', hhmm: '09:00', content: '做晨报' })
  assert.match(def.id, /^daily-/)
  assert.equal(def.createdBy, 'agent_tool')
})
