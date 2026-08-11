/**
 * 权限导入助手 + 投递修复 wiring（2026-08-11）。
 *
 * 白盒源码锚：这条链的失败模式全是静默的——门槛回归到 8000 只是「又开始切
 * JSON」、file_key 回归只取 .data 只是「又走分批降级」、按钮丢了只是没按钮，
 * 运行时全都不报错。所以钉源码结构。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const bridge = await readFile(new URL('../bridge.mjs', import.meta.url), 'utf8')
const client = await readFile(new URL('../lib/control-client.mjs', import.meta.url), 'utf8')
const send = await readFile(new URL('../lib/feishu-send.mjs', import.meta.url), 'utf8')
const guidance = await readFile(new URL('../lib/lark-scope-guidance.mjs', import.meta.url), 'utf8')

test('P0：单条门槛 3400（盯 sendText 3500 切块），禁止回归 8000', () => {
  assert.ok(guidance.includes('maxJsonChars = 3400'), '门槛必须 3400——8000 会让 3500-8000 区间的 JSON 被 sendText 切碎')
  assert.ok(/splitText\(cleaned, 3500\)/.test(send), 'sendText 切块线变了的话，上面的门槛要一起重估')
})

test('P0：sendJsonFile 兼容 SDK 双形态返回（file_key 在顶层或 data 下都认）', () => {
  assert.ok(
    send.includes('uploaded?.data?.file_key || uploaded?.file_key'),
    'im.file.create 返回已解包 data——只取 .data.file_key 会把上传成功判成失败（2026-08-09/10 生产连败两次）',
  )
})

test('P1：引导卡接助手页——暂存换 URL、按钮直达、拿不到降级纯卡', () => {
  assert.ok(bridge.includes('createScopeImportHelper'), 'bridge 必须调控制面暂存端点')
  assert.ok(client.includes("'/internal/scope-import'"), 'control-client 必须打对端点')
  assert.ok(bridge.includes("text: '打开导入助手'"), '引导卡必须带助手页按钮')
  assert.ok(bridge.includes('helper=${helperUrl ? 1 : 0}'), '日志必须标 helper 有无（验收锚）')
  // 降级路径：helperUrl 为空时必须仍走 sendCard 发纯引导卡
  const seg = bridge.split('async function deliverConsoleGuidance')[1]?.split('async function deliverGuidanceJson')[0] || ''
  assert.ok(seg.includes('} else {') && seg.includes('await sendCard('), '拿不到助手 URL 必须降级发纯卡，不能把引导整个吞掉')
})
