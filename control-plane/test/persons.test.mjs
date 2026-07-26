/**
 * Phase A · Person 数据层（v1.16.0）。
 *
 * 三实体模型的第一块地基：users（Bot 账号 / agent）之上加 persons（人）。
 * personId 由 (tenantKey, unionId) **确定性派生** —— 不需要迁移表，存量数据
 * load() 一次就归并；同一个人重扫/新开 Bot 永远落回同一个 person。
 *
 * 拍板铁律（2026-07-26）：
 *   - 空值永不合并：tenantKey / unionId 缺任一 → 不建 person、不归并。
 *     union_id 只在同一开发者下跨 App 通用，不同租户的值不可比 ——
 *     只按 unionId 归并会把两个租户里恰好同值的人并成一个。
 *   - uid 不换主键：personId 只是外键层，users 的一切既有键位不动。
 *
 * 跑：node --test test/persons.test.mjs
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../lib/store.mjs'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-persons-'))
after(() => fs.rm(tmp, { recursive: true, force: true }))

function mkStore(name) {
  return createStore(path.join(tmp, `${name}.json`), { log: () => {} })
}

test('同 (tenantKey, unionId) 的两个 Bot 账号归并为同一个 person', async () => {
  const store = mkStore('merge')
  await store.load()
  await store.upsert('rayman.chen', {
    appId: 'cli_AAA',
    openId: 'ou_a',
    unionId: 'on_same',
    tenantKey: 'tk_futurus',
    name: '陈川Rayman',
    nameSource: 'directory',
  })
  await store.upsert('u-second', {
    appId: 'cli_BBB',
    openId: 'ou_b',
    unionId: 'on_same',
    tenantKey: 'tk_futurus',
    name: 'AI 专家',
    nameSource: 'bot',
  })
  const a = store.get('rayman.chen')
  const b = store.get('u-second')
  assert.ok(a.personId, 'personId 必须已派生')
  assert.equal(a.personId, b.personId, '同人两账号必须同 personId')
  assert.equal(store.listPersons().length, 1, 'persons 表只应有一条')
  const p = store.personOf('u-second')
  assert.equal(p.personId, a.personId)
  // person 显示名取成员里最可信的真名（目录来源优先，Bot 名兜底不配当人名）
  assert.equal(p.name, '陈川Rayman')
  assert.equal(store.agentsOfPerson(p.personId).length, 2)
})

test('空值永不合并：unionId 相同但缺 tenantKey → 各自独立、无 person', async () => {
  const store = mkStore('empty')
  await store.load()
  await store.upsert('x1', { appId: 'cli_X1', unionId: 'on_dup', tenantKey: '' })
  await store.upsert('x2', { appId: 'cli_X2', unionId: 'on_dup' })
  assert.equal(store.get('x1').personId, undefined, '缺 tenantKey 不得派生 personId')
  assert.equal(store.get('x2').personId, undefined)
  assert.equal(store.listPersons().length, 0)
  // samePerson 对「都没有 person」的两个账号必须是 false —— 这是切换门的地基：
  // 若按「personId 相等（都是 undefined）」放行，任何人都能切进任何账号。
  assert.equal(store.samePerson('x1', 'x2'), false)
})

test('tenantKey 不同 → 不同 person（不同租户恰好同 unionId 不可比）', async () => {
  const store = mkStore('tenants')
  await store.load()
  await store.upsert('t1', { appId: 'cli_T1', unionId: 'on_v', tenantKey: 'tk_A' })
  await store.upsert('t2', { appId: 'cli_T2', unionId: 'on_v', tenantKey: 'tk_B' })
  assert.ok(store.get('t1').personId)
  assert.ok(store.get('t2').personId)
  assert.notEqual(store.get('t1').personId, store.get('t2').personId)
  assert.equal(store.samePerson('t1', 't2'), false)
})

test('存量数据 load() 即归并（部署重启后自动生效，无迁移脚本）', async () => {
  const file = path.join(tmp, 'legacy.json')
  // 手工造一份 v1.15 时代的 users.json：没有 persons 键、没有 personId
  await fs.writeFile(
    file,
    JSON.stringify({
      v: 1,
      users: {
        old1: { uid: 'old1', appId: 'cli_O1', unionId: 'on_p', tenantKey: 'tk_T' },
        old2: { uid: 'old2', appId: 'cli_O2', unionId: 'on_p', tenantKey: 'tk_T' },
        loner: { uid: 'loner', appId: 'cli_O3', unionId: 'on_q' },
      },
    }),
  )
  const store = createStore(file, { log: () => {} })
  await store.load()
  assert.equal(store.get('old1').personId, store.get('old2').personId)
  assert.ok(store.get('old1').personId)
  assert.equal(store.get('loner').personId, undefined)
  assert.equal(store.listPersons().length, 1)
  // 归并结果要落盘（不是只在内存里对一次）
  const onDisk = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.ok(onDisk.persons, '归并后的 persons 必须写回文件')
  assert.equal(onDisk.users.old1.personId, onDisk.users.old2.personId)
})

test('personId 是确定性派生：身份字段变了会重归位，空壳 person 被清掉', async () => {
  const store = mkStore('rehome')
  await store.load()
  await store.upsert('m1', { appId: 'cli_M1', unionId: 'on_m', tenantKey: 'tk_old' })
  const oldPid = store.get('m1').personId
  assert.ok(oldPid)
  // 租户变了（理论场景：Bot 迁租户）→ 派生出新 personId，旧 person 无成员即清
  await store.upsert('m1', { tenantKey: 'tk_new' })
  const newPid = store.get('m1').personId
  assert.ok(newPid)
  assert.notEqual(newPid, oldPid)
  assert.equal(store.listPersons().length, 1, '空壳 person 必须被清掉')
  assert.equal(store.listPersons()[0].personId, newPid)
})

test('samePerson 是切换门：同人 true / 异人 false / 目标不存在 false', async () => {
  const store = mkStore('gate')
  await store.load()
  await store.upsert('g1', { appId: 'cli_G1', unionId: 'on_g', tenantKey: 'tk_G' })
  await store.upsert('g2', { appId: 'cli_G2', unionId: 'on_g', tenantKey: 'tk_G' })
  await store.upsert('g3', { appId: 'cli_G3', unionId: 'on_other', tenantKey: 'tk_G' })
  assert.equal(store.samePerson('g1', 'g2'), true)
  assert.equal(store.samePerson('g1', 'g3'), false)
  assert.equal(store.samePerson('g1', 'ghost'), false)
  assert.equal(store.samePerson('g1', 'g1'), true, '切到自己无害，放行')
})
