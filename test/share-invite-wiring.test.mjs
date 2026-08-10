/**
 * H-0086 · Skill 分享提醒卡 wiring（bridge 侧三件套 + 深链）。
 *
 * 白盒源码锚：这条腿的失败模式全是静默的（清单空与腿没跑同形、深链丢了
 * 只是落错 tab），运行时测不出来，所以钉源码结构。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const bridge = await readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
const client = await readFile(new URL('../lib/control-client.mjs', import.meta.url), 'utf8')

test('H-0086 分享提醒腿：拉清单 → 接收方 Bot 发卡 → 回报去重', () => {
  assert.ok(bridge.includes('async function pushShareInviteCards'), '分享提醒腿必须存在')
  assert.ok(bridge.includes('fetchSharePending'), '必须拉控制面待提醒清单')
  assert.ok(bridge.includes('markShareNotified'), '发卡成功必须回报去重（不回报=每轮重发骚扰）')
  assert.ok(client.includes("'/internal/share-pending'"), 'control-client 必须打对拉取端点')
  assert.ok(client.includes("'/internal/share-notified'"), 'control-client 必须打对回报端点')
})

test('H-0086 卡片按钮深链 Skills 面板（川哥真机反馈：落总览还得自己找一跳）', () => {
  assert.ok(bridge.includes('?to=skills'), '按钮链接必须带 ?to=skills 深链')
})

test('H-0086 开关与节奏：H_SHARE_PUSH 门 + 启动 kick（重启不吞在途提醒）', () => {
  assert.ok(bridge.includes("H_SHARE_PUSH !== '0'"), '必须有 H_SHARE_PUSH 开关')
  assert.ok(bridge.includes('H_SHARE_PUSH_INTERVAL_MS'), '轮询间隔必须可配')
  assert.ok(/setTimeout\(runSharePush, 15_000\)/.test(bridge), '启动 kick 必须存在——在途 pending 靠它补发')
})
