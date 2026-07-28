/**
 * sendText/sendCard/sendReply 回传 message_id + pushFollowUp 契约测试（桩 client）。
 *
 * 为什么必须有：跟随气泡只能挂在**会话内最新一条**消息上（错误码 230006），
 * 拿不到 message_id 整条链路就是哑的 —— 而「拿不到」的表现是静默不挂气泡，
 * 不报错。真机上只能靠肉眼看有没有气泡，所以接线必须在这里锁死。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createFeishuSender } from '../lib/feishu-send.mjs'
import { buildCommandButtonsV1, PANEL_COMMANDS } from '../lib/feishu-card.mjs'

/** 每次 create 返回递增 message_id，便于断言"取的是最后一条"。 */
function stubClient({ failCard = false } = {}) {
  let n = 0
  const calls = { create: [], followUp: [] }
  return {
    calls,
    im: {
      message: {
        create: async (req) => {
          calls.create.push(req)
          if (failCard && req.data.msg_type === 'interactive') {
            return { code: 99, msg: 'card boom' }
          }
          n += 1
          return { code: 0, data: { message_id: `om_${n}` } }
        },
        pushFollowUp: async (req) => {
          calls.followUp.push(req)
          return { code: 0 }
        },
      },
    },
  }
}

test('sendText 回传最后一条 message_id（长文本切多条）', async () => {
  const c = stubClient()
  const s = createFeishuSender()
  const id = await s.sendText(c, 'oc_x', 'a'.repeat(8000))
  assert.ok(c.calls.create.length >= 2, '应切成多条')
  assert.equal(id, `om_${c.calls.create.length}`, '取的必须是最后一条')
})

test('sendReply(forceCard) 回传 message_id', async () => {
  const c = stubClient()
  const s = createFeishuSender()
  const id = await s.sendReply(c, 'oc_x', '正文', { forceCard: true })
  assert.equal(id, 'om_1')
})

test('sendReply 可在后台最终新卡内嵌横排按钮，不再依赖竖排 follow-up 气泡', async () => {
  const c = stubClient()
  const s = createFeishuSender()
  const id = await s.sendReply(c, 'oc_x', '后台最终结果', {
    title: '✅ 完成 · 后台 #fd15',
    forceCard: true,
    extraElements: [buildCommandButtonsV1('SK-123')],
    enableForward: false,
  })
  assert.equal(id, 'om_1')
  const card = JSON.parse(c.calls.create[0].data.content)
  assert.equal(card.config.enable_forward, false)
  const row = card.elements.find((element) => element.tag === 'action')
  assert.ok(row, '最终新卡应内嵌横排按钮容器')
  assert.deepEqual(
    row.actions.map((button) => button.text.content),
    PANEL_COMMANDS.map((command) => command.text),
  )
  assert.equal(c.calls.followUp.length, 0, '横排按钮不应调用原生 follow-up 气泡')
})

test('sendActionCard 成功与降级都回传 message_id', async () => {
  const s = createFeishuSender()
  assert.equal(
    await s.sendActionCard(stubClient(), 'oc_x', {
      title: '授权',
      body: '请授权',
      buttons: [{ text: '去授权', url: 'https://open.feishu.cn/app/cli_x/auth' }],
    }),
    'om_1',
  )
  const fallback = await s.sendActionCard(stubClient({ failCard: true }), 'oc_x', {
    title: '授权',
    body: '请授权',
    buttons: [{ text: '去授权', url: 'https://open.feishu.cn/app/cli_x/auth' }],
  })
  assert.match(fallback, /^om_/)
})

test('卡片失败降级成文本时，仍回传文本那条的 id', async () => {
  const c = stubClient({ failCard: true })
  const s = createFeishuSender()
  const id = await s.sendReply(c, 'oc_x', '正文', { forceCard: true })
  assert.ok(id.startsWith('om_'), `降级后应仍有 id，实际 ${JSON.stringify(id)}`)
})

test('pushFollowUp 参数形状符合 OpenAPI', async () => {
  const c = stubClient()
  const s = createFeishuSender()
  const ok = await s.pushFollowUp(c, 'om_9', ['配置', '新会话', '我的记忆'])
  assert.equal(ok, true)
  assert.deepEqual(c.calls.followUp[0], {
    path: { message_id: 'om_9' },
    data: { follow_ups: [{ content: '配置' }, { content: '新会话' }, { content: '我的记忆' }] },
  })
})

test('pushFollowUp 截断到平台上限：最多 3 条、每条 200 字符', async () => {
  const c = stubClient()
  const s = createFeishuSender()
  await s.pushFollowUp(c, 'om_9', ['a', 'b', 'c', 'd', 'e'])
  assert.equal(c.calls.followUp[0].data.follow_ups.length, 3)
  await s.pushFollowUp(c, 'om_9', ['x'.repeat(500)])
  assert.equal(c.calls.followUp[1].data.follow_ups[0].content.length, 200)
})

test('pushFollowUp 永不抛：没有 message_id / 接口炸了都只返回 false', async () => {
  const s = createFeishuSender()
  assert.equal(await s.pushFollowUp(stubClient(), '', ['配置']), false)
  assert.equal(await s.pushFollowUp(stubClient(), 'om_1', []), false)
  const boom = {
    im: { message: { pushFollowUp: async () => { throw new Error('network down') } } },
  }
  assert.equal(await s.pushFollowUp(boom, 'om_1', ['配置']), false)
  const rejected = {
    im: { message: { pushFollowUp: async () => ({ code: 230003, msg: 'only support p2p chat.' }) } },
  }
  assert.equal(await s.pushFollowUp(rejected, 'om_1', ['配置']), false)
})
