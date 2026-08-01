// auth-broker 附带权限引导（2026-08-01）。
//
// 核心不变量：**引导是增益，绝不能挡住发卡**。探测超时、判定出错、appId 拿不到，
// 任何一种都不该让用户连授权卡都收不到——那会把「少一段说明」放大成「完全不能用」。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createLarkAuthBroker } from '../lib/lark-auth-broker.mjs'

const FLOW = JSON.stringify({
  device_code: 'dc-1',
  verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=ABC&flow_id=f1',
  expires_in: 600,
})

function makeBroker(opts = {}) {
  const logs = []
  const broker = createLarkAuthBroker({
    // --device-code 那次是「等用户去点」的长轮询，必须挂起：让它立即 resolve
    // 会使 flow 当场完成并从 active 移除，复用路径就永远测不到。
    run: async ({ args }) => (args.includes('--device-code') ? new Promise(() => {}) : FLOW),
    now: () => 1_000_000,
    log: (...a) => logs.push(a.join(' ')),
    ...opts,
  })
  return { broker, logs }
}

const ARGS = { uid: 'u-t', userRoot: '/tmp/u-t', domains: ['calendar'] }

test('不注入 probeScopes → 保持原行为，guidance 为 null', async () => {
  const { broker } = makeBroker()
  const r = await broker.start(ARGS)
  assert.ok(r.url.startsWith('https://accounts.feishu.cn/'))
  assert.equal(r.guidance, null)
})

test('探测到应用侧缺口 → 带上引导，且卡照发', async () => {
  const { broker, logs } = makeBroker({
    probeScopes: async () => ({
      appId: 'cli_aae1f1703278dbdf',
      missingInApp: ['calendar:calendar.event:create', 'calendar:room:readonly'],
    }),
  })
  const r = await broker.start(ARGS)
  assert.ok(r.url, '卡必须照发')
  assert.ok(r.guidance, '应带引导')
  assert.equal(r.guidance.missingCount, 2)
  assert.ok(r.guidance.url.includes('cli_aae1f1703278dbdf'))
  assert.ok(logs.some((l) => l.includes('lark auth needs console')), '需留可检索日志')
})

test('🔴 探测抛错 → 卡仍然照发，只是没有引导', async () => {
  // 这是整个特性最重要的一条：宁可少一段引导，不可少一张卡。
  const { broker, logs } = makeBroker({
    probeScopes: async () => {
      throw new Error('lark-cli timeout')
    },
  })
  const r = await broker.start(ARGS)
  assert.ok(r.url, '探测失败绝不能影响发卡')
  assert.equal(r.guidance, null)
  assert.ok(logs.some((l) => l.includes('lark scope probe failed')), '失败要留痕，不能静默')
})

test('🔴 探测返回畸形数据 → 不炸，卡照发', async () => {
  for (const bad of [null, undefined, {}, { missingInApp: null }, { missingInApp: 'oops' }]) {
    const { broker } = makeBroker({ probeScopes: async () => bad })
    const r = await broker.start(ARGS).catch((e) => ({ __err: e.message }))
    assert.ok(r.url, `probe 返回 ${JSON.stringify(bad)} 时仍应发卡，实得 ${JSON.stringify(r)}`)
  }
})

test('缺口与本次请求无关 → 不给后台引导，别把用户往后台赶', async () => {
  // 他缺一堆 base 权限，但这次只要 calendar，而 calendar 应用侧是有的
  // ——那问题在授权环节，送他去后台是白跑一趟。
  const { broker } = makeBroker({
    probeScopes: async () => ({ appId: 'cli_x', missingInApp: ['base:app:read', 'base:record:write'] }),
  })
  const r = await broker.start(ARGS) // domains: ['calendar']
  assert.equal(r.guidance, null)
})

test('复用已有 flow 时也要带引导，否则第二次点卡的人看不到怎么修', async () => {
  const { broker } = makeBroker({
    probeScopes: async () => ({ appId: 'cli_x', missingInApp: ['calendar:room:readonly'] }),
  })
  const first = await broker.start(ARGS)
  assert.equal(first.reused, false)
  const second = await broker.start(ARGS)
  assert.equal(second.reused, true, '同一 flowKey 应复用')
  assert.ok(second.guidance, '复用路径漏掉引导 = 第二次点卡的人看不到修复方法')
})

test('tenant 档透传进导入 JSON，并按本次缺口的域收窄', async () => {
  // 2026-08-01：tenant 档原先整份基线透传，实测把 JSON 撑到 24KB 超单卡容量，
  // 切块后 JSON 就废了。现在只透传与 user 缺口同域的部分（收窄规则的单测在
  // lark-scope-guidance.test.mjs，这里验的是 broker 确实把 tenantScopes 传了下去）。
  const { broker } = makeBroker({
    tenantScopes: ['calendar:room:readonly', 'im:message:send_as_bot'],
    probeScopes: async () => ({ appId: 'cli_x', missingInApp: ['calendar:room:readonly'] }),
  })
  const r = await broker.start(ARGS)
  assert.deepEqual(
    r.guidance.importJson.scopes.tenant,
    ['calendar:room:readonly'],
    'tenant 档没传下去会是 []，异域没滤掉会多出 im——两种错都要挡',
  )
})
