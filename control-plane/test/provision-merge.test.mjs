/**
 * v1.13.4 · 同一个 Bot 重扫必须合并，不能新增账号。
 *
 * 真机踩到的：川哥给两个 Bot 都重扫了补授权，管理台从 2 个用户变成 3 个 ——
 * 多出来的 `u-ad7292bc60` 与 `rayman.chen` **appId 和 openId 完全相同**，
 * 只是一个是管理员当初手工指定的 uid、一个是按飞书身份派生的，两者不相等，
 * 于是 onProvision 当成新用户建了个空账号（没绑订阅、没用量、没部门）。
 *
 * 根因：只防了「这个 uid 已关联别的 Bot」，没防反向的「这个 appId 已被别的
 * 账号占了」。v1.13.1 开放「选择已有应用」之后，撞上这个洞变得很容易。
 *
 * appId 才是 Bot 账号的唯一键。
 *
 * 跑：node --test test/provision-merge.test.mjs
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../lib/store.mjs'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-merge-'))
const store = createStore(path.join(tmp, 'users.json'), { log: () => {} })
await store.load()

// 既有账号：管理员当初手工指定 uid，已绑订阅、有用量、有部门、姓名是真名
await store.upsert('rayman.chen', {
  appId: 'cli_AAA',
  openId: 'ou_person',
  name: '陈川Rayman',
  nameSource: 'directory',
  org: 'd-aea827',
  orgLabel: '产品',
  usageCount: 23,
  xai: { bound: true },
  active: true,
})

/** onProvision 里那段合并判定，与 server.mjs 同源。 */
function resolveUid(store, derivedUid, appId) {
  const boundTo = store.list().find((x) => x.appId === appId && x.uid !== derivedUid)
  return boundTo ? boundTo.uid : derivedUid
}

test('同一个 appId 重扫 → 落回既有账号，不新建', () => {
  // 通用链接按身份派生出的 uid 与手工指定的不同，正是真机那一幕
  assert.equal(resolveUid(store, 'u-ad7292bc60', 'cli_AAA'), 'rayman.chen')
})

test('不同 appId 仍然各自成号，别把合并做过头', () => {
  assert.equal(resolveUid(store, 'u-aca292be3f', 'cli_BBB'), 'u-aca292be3f')
})

test('合并写回时不许把已有的真名/部门覆盖成空', async () => {
  // 本轮通讯录没读到（realName='' orgSlug=null），只拿到 Bot 名
  const realName = ''
  const botName = 'AI 专家'
  const orgSlug = null
  const exist = store.get('rayman.chen')
  const hadRealName = Boolean(exist?.nameSource === 'directory' || exist?.realName)

  await store.upsert('rayman.chen', {
    appId: 'cli_AAA',
    name: realName || (hadRealName ? undefined : botName) || undefined,
    nameSource: realName ? 'directory' : hadRealName ? undefined : 'bot',
    org: orgSlug || undefined,
    active: true,
  })

  const after = store.get('rayman.chen')
  assert.equal(after.name, '陈川Rayman', '真名被 Bot 名覆盖了')
  assert.equal(after.nameSource, 'directory', 'nameSource 被降级成 bot')
  assert.equal(after.orgLabel, '产品', '部门被清掉了')
  assert.equal(after.usageCount, 23, '用量丢了')
  assert.equal(after.xai.bound, true, '订阅绑定丢了')
})

test('新账号首次开通时，Bot 名兜底照常写入', async () => {
  const exist = store.get('u-new')
  const hadRealName = Boolean(exist?.nameSource === 'directory' || exist?.realName)
  await store.upsert('u-new', {
    appId: 'cli_CCC',
    name: '' || (hadRealName ? undefined : 'AI 专家') || undefined,
    nameSource: '' ? 'directory' : hadRealName ? undefined : 'bot',
  })
  const u = store.get('u-new')
  assert.equal(u.name, 'AI 专家')
  assert.equal(u.nameSource, 'bot', '首次开通要标成 bot，否则 backfill 不会去补真名')
})

// node:test 的 test() 是延迟执行的 —— 清理必须挂 after 钩子，
// 写在模块顶层会在测试跑之前就把临时目录删掉（本文件踩过）。
after(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})
