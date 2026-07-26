#!/usr/bin/env node
/**
 * 平台告警的送达目标。
 *
 * 要点：**「没有目标」必须能被察觉**。返回 null 让调用方抛错记日志，
 * 而不是悄悄当成发过了 —— 告警系统自己静默失败是最坏的一种失败。
 *
 * 跑：node test/alert-target.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

let passed = 0
const ok = (n) => { passed += 1; console.log('  ✓', n) }

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-at-'))
delete process.env.EVOLVE_ROOT
delete process.env.H_ALERT_CHAT_ID
const { loadAlertTarget, recordAlertTarget } = await import('../lib/alert-target.mjs')

// 还没观察到任何 owner 单聊，也没有兜底 open_id
assert.equal(await loadAlertTarget(tmp), null, '没有目标要如实返回 null')
ok('没有目标时返回 null（调用方据此报错，不静默）')

// 兜底：没观察到任何消息也要能发出去——刚装完机器那段时间最容易出问题，
// 而那时管理员还一句话没说过
const fb = await loadAlertTarget(tmp, { fallbackOpenId: 'ou_owner' })
assert.equal(fb.receiveId, 'ou_owner')
assert.equal(fb.receiveIdType, 'open_id', 'open_id 直发的 receive_id_type 必须跟着变')
assert.equal(fb.source, 'owner-cred')
ok('零消息时用 owner 凭据的 open_id 直发')

const first = await recordAlertTarget(tmp, { chatId: 'oc_aaa', openId: 'ou_111' })
assert.equal(first.chatId, 'oc_aaa')
const loaded = await loadAlertTarget(tmp)
assert.equal(loaded.receiveId, 'oc_aaa')
assert.equal(loaded.receiveIdType, 'chat_id')
assert.equal(loaded.source, 'observed')
ok('记下一次单聊后能读回来')

// 观察值优先于兜底（有真实会话就发那儿，别退回 open_id）
assert.equal((await loadAlertTarget(tmp, { fallbackOpenId: 'ou_owner' })).source, 'observed')
ok('观察值优先于兜底')

// 同一个会话重复记录不该反复写盘
const file = path.join(tmp, 'workspace', 'evolve', 'alert-target.json')
const mtime1 = (await fs.stat(file)).mtimeMs
await new Promise((r) => setTimeout(r, 12))
await recordAlertTarget(tmp, { chatId: 'oc_aaa', openId: 'ou_111' })
assert.equal((await fs.stat(file)).mtimeMs, mtime1, '没变化就不该重写文件')
ok('未变化时不写盘')

// 换了会话要跟着更新
await recordAlertTarget(tmp, { chatId: 'oc_bbb', openId: 'ou_111' })
assert.equal((await loadAlertTarget(tmp)).receiveId, 'oc_bbb')
ok('换会话后跟着更新')

// 显式配置优先级最高
process.env.H_ALERT_CHAT_ID = 'oc_forced'
const forced = await loadAlertTarget(tmp)
assert.equal(forced.receiveId, 'oc_forced')
assert.equal(forced.source, 'env')
delete process.env.H_ALERT_CHAT_ID
ok('H_ALERT_CHAT_ID 覆盖观察值')

// 坏输入不抛
assert.equal(await recordAlertTarget(tmp, { chatId: '' }), null)
await fs.writeFile(file, '{不是 JSON')
assert.equal(await loadAlertTarget(tmp), null, '文件损坏时当作没有，不抛')
ok('空 chatId / 文件损坏都不抛')

console.log(`\n全部通过（${passed} 项）`)
