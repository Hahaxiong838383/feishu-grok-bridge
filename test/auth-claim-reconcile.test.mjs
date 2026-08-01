// 「Bot 说发了授权卡，平台其实没发」的对账（2026-08-01 真机）。
//
// grok 照抄历史里自己上次的话——turns 15→5、一次 lark-cli 都没调、输出里没有
// 授权 URL，检测器不触发。用户看着「平台会给你发授权卡」等一场空。
//
// 这里测的是**触发器**，不是判定器：正则只回答「要不要去核一遍权限」，
// 发不发卡由平台自己的探测决定。所以宁可宽（白查一次，探测有缓存），
// 也别漏掉真卡在授权墙前的人。

import test from 'node:test'
import assert from 'node:assert/strict'
import { claimsLarkAuthTriggered } from '../lib/interactive-wait.mjs'
import { createLarkAuthBroker } from '../lib/lark-auth-broker.mjs'

// 川哥 2026-08-01 15:50 收到的原文，一字未改
const REAL_CLAIM = `**需等待授权卡。**

我已触发飞书日历授权（scope: calendar:calendar.event:read），平台会给你发授权卡。

**请点击卡片按钮完成授权**，完成后我自动继续查询**下周（2026-08-03 ~ 08-09）**日程，并用简洁列表汇报。`

const REAL_CLAIM_2 = `**已触发飞书授权卡**（scope: calendar:calendar.event:read）。

平台会直接发授权卡给你，**请点击卡片按钮完成授权**。授权成功后本任务会自动续跑。`

test('真机原文必须被识别——这两条就是漏掉的那次', () => {
  assert.equal(claimsLarkAuthTriggered(REAL_CLAIM), true)
  assert.equal(claimsLarkAuthTriggered(REAL_CLAIM_2), true)
})

test('各种说法都算数', () => {
  for (const s of [
    '我已经触发了飞书权限申请',
    '平台会给你发授权卡',
    '系统将推送权限申请',
    '请点击卡片完成授权',
    '任务正在等待飞书授权',
    '已发起授权流程',
  ]) {
    assert.equal(claimsLarkAuthTriggered(s), true, `漏了：${s}`)
  }
})

test('普通回复不误触——白查虽便宜，也别每条都查', () => {
  for (const s of [
    '',
    '下周日程如下：周一 10:00 产品评审',
    '我把表格改好了',
    '这个功能需要你自己在后台配置',
    '任务完成，共处理 12 条记录。',
  ]) {
    assert.equal(claimsLarkAuthTriggered(s), false, `误报：${s}`)
  }
})

test('null/undefined 不炸', () => {
  assert.equal(claimsLarkAuthTriggered(null), false)
  assert.equal(claimsLarkAuthTriggered(undefined), false)
})

// ---- broker.probe：对账的判据来源 ----

function makeBroker(overrides = {}) {
  return createLarkAuthBroker({
    cliBin: '/bin/true',
    run: async () => ({ stdout: '{}', stderr: '' }),
    now: () => 1_700_000_000_000,
    log: () => {},
    ...overrides,
  })
}

test('broker 暴露 probe，对账才能拿到平台自己的观测', async () => {
  const broker = makeBroker({
    probeScopes: async () => ({ appId: 'cli_x', missingInApp: ['calendar:room:readonly'], tokenStatus: 'valid' }),
  })
  assert.equal(typeof broker.probe, 'function')
  const r = await broker.probe('u-x', '/tmp/x')
  assert.equal(r.appId, 'cli_x')
  assert.deepEqual(r.missingInApp, ['calendar:room:readonly'])
})

test('没注入探测器时 probe 返回 null——调用方据此保守补发', async () => {
  // 漏发 = 用户永远等不到卡；多发 = 一次轻打扰。拿不到判据时选后者。
  const broker = makeBroker()
  assert.equal(await broker.probe('u-x', '/tmp/x'), null)
})
