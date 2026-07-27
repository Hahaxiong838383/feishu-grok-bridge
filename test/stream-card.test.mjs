/**
 * 流式卡片契约测试（桩 client）。
 *
 * 真机 E2E 只能证明"跑通了"，证明不了这些边界：sequence 严格递增（错了 300317）、
 * 收尾必须关流式（不关则聊天栏卡在「生成中」且卡片回调无法更新卡片）、
 * 任何失败都要能降级（否则回复直接丢）。这些只能在这里锁。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createStreamCard } from '../lib/stream-card.mjs'
import { normalizeForFeishuCard } from '../lib/feishu-card.mjs'

function stub({ createFail = false, sendFail = false, contentFail = false, updateFail = false } = {}) {
  const calls = { create: [], send: [], content: [], update: [], settings: [] }
  return {
    calls,
    cardkit: {
      v1: {
        card: {
          create: async (req) => {
            calls.create.push(req)
            return createFail ? { code: 99, msg: 'no perm' } : { code: 0, data: { card_id: 'c1' } }
          },
          update: async (req) => {
            calls.update.push(req)
            return updateFail ? { code: 98, msg: 'boom' } : { code: 0 }
          },
          settings: async (req) => {
            calls.settings.push(req)
            return { code: 0 }
          },
        },
        cardElement: {
          content: async (req) => {
            calls.content.push(req)
            return contentFail ? { code: 97, msg: 'busy' } : { code: 0 }
          },
        },
      },
    },
    im: {
      message: {
        create: async (req) => {
          calls.send.push(req)
          return sendFail ? { code: 96, msg: 'send fail' } : { code: 0, data: { message_id: 'om_1' } }
        },
      },
    },
  }
}

const mk = (c, o = {}) => createStreamCard({ client: c, chatId: 'oc_x', title: 'T', minIntervalMs: 0, ...o })

test('start：建卡片实体用 card_json，发消息用 {type:card,data:{card_id}}', async () => {
  const c = stub()
  const s = mk(c)
  assert.equal(await s.start('hello'), true)
  const created = JSON.parse(c.calls.create[0].data.data)
  assert.equal(created.schema, '2.0', '必须 JSON 2.0，否则流式接口不认')
  assert.equal(created.config.streaming_mode, true)
  assert.notEqual(created.config.update_multi, false, 'update_multi=false 会被 300302 拒')
  assert.equal(created.body.elements[0].element_id, 'md_body')
  assert.deepEqual(JSON.parse(c.calls.send[0].data.content), { type: 'card', data: { card_id: 'c1' } })
  assert.equal(s.messageId, 'om_1')
  assert.equal(s.alive, true)
})

test('start 失败一律返回 false 且转 dead（调用方据此降级）', async () => {
  for (const opt of [{ createFail: true }, { sendFail: true }]) {
    const s = mk(stub(opt))
    assert.equal(await s.start('x'), false)
    assert.equal(s.alive, false)
  }
  const boom = { cardkit: { v1: { card: { create: async () => { throw new Error('net down') } } } } }
  assert.equal(await mk(boom).start('x'), false)
})

test('sequence 在所有写操作上严格递增', async () => {
  const c = stub()
  const s = mk(c)
  await s.start('a')
  for (const t of ['a1', 'a12', 'a123']) {
    s.push(t)
    await new Promise((r) => setTimeout(r, 5))
  }
  await s.finish({ heading: 'done', body: 'final' })
  const seqs = [...c.calls.content.map((r) => r.data.sequence), ...c.calls.update.map((r) => r.data.sequence)]
  assert.ok(seqs.length >= 2, `至少应有若干次写操作，实际 ${seqs.length}`)
  for (let i = 1; i < seqs.length; i++) {
    assert.ok(seqs[i] > seqs[i - 1], `sequence 必须严格递增：${seqs}`)
  }
})

test('finish 必须把 streaming_mode 关掉（否则聊天栏卡在「生成中」且按钮变哑）', async () => {
  const c = stub()
  const s = mk(c)
  await s.start('a')
  assert.equal(await s.finish({ heading: '✅ 完成', body: '正文' }), true)
  const sent = JSON.parse(c.calls.update[0].data.card.data)
  assert.equal(sent.config.streaming_mode, false, '收尾必须关流式')
  assert.equal(sent.header.title.content, '✅ 完成')
  assert.ok(sent.body.elements[0].content.includes('正文'))
  assert.ok(sent.config.summary.content.length > 0, '摘要要覆盖掉默认的「[生成中...]」')
})

test('finish 失败 → 返回 false 且仍尽力关流式（调用方补发普通卡）', async () => {
  const c = stub({ updateFail: true })
  const s = mk(c)
  await s.start('a')
  assert.equal(await s.finish({ heading: 'x', body: 'y' }), false)
  assert.equal(c.calls.settings.length, 1, '兜底也要调 settings 关流式')
  assert.equal(JSON.parse(c.calls.settings[0].data.settings).config.streaming_mode, false)
  assert.equal(s.alive, false)
})

test('单次 push 失败不判死刑（可能只是用户正在交互 200810）', async () => {
  const c = stub({ contentFail: true })
  const s = mk(c)
  await s.start('a')
  s.push('ab')
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(s.alive, true, 'push 失败不该让整张卡降级')
  assert.equal(await s.finish({ heading: 'ok', body: 'z' }), true, '仍应能正常收尾')
})

test('内容相同不重复推；未 start 时 push 是 no-op', async () => {
  const c = stub()
  const s = mk(c)
  s.push('未 start 就推')
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(c.calls.content.length, 0)
  await s.start('a')
  s.push('same')
  await new Promise((r) => setTimeout(r, 10))
  const n = c.calls.content.length
  s.push('same')
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(c.calls.content.length, n, '相同内容不该再推一次')
})

test('超长文本截断且保持前缀不变（前缀变了打字机效果就废了）', async () => {
  const c = stub()
  const s = mk(c)
  await s.start('a')
  const long = 'x'.repeat(9000)
  s.push(long)
  await new Promise((r) => setTimeout(r, 10))
  const pushed = c.calls.content[0].data.content
  assert.ok(pushed.length < 9000, '应被截断')
  assert.ok(pushed.startsWith('x'.repeat(1000)), '前缀必须保持')
})

test('finish 后 push 不再产生写操作', async () => {
  const c = stub()
  const s = mk(c)
  await s.start('a')
  await s.finish({ heading: 'd', body: 'b' })
  const before = c.calls.content.length
  s.push('还想推')
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(c.calls.content.length, before)
})

test('收尾可追加横排按钮组（分栏 direction=horizontal）', async () => {
  // F5.1：按钮排源换成 PANEL_COMMANDS（比气泡多一个「任务历史」；
  // 气泡 FOLLOW_UP_CONTENTS 仍锁 3 个——平台上限，别动）
  const { buildCommandButtonsV2, PANEL_COMMANDS } = await import('../lib/feishu-card.mjs')
  const c = stub()
  const s = mk(c)
  await s.start('a')
  await s.finish({ heading: 'ok', body: 'z', extraElements: [buildCommandButtonsV2('SK-123')] })
  const sent = JSON.parse(c.calls.update[0].data.card.data)
  const cs = sent.body.elements.find((e) => e.tag === 'column_set')
  assert.ok(cs, '收尾卡片里应有分栏容器')
  assert.equal(cs.columns.length, 1)
  assert.equal(cs.columns[0].direction, 'horizontal', '横排的关键属性')
  const btns = cs.columns[0].elements
  assert.equal(btns.length, PANEL_COMMANDS.length)
  assert.deepEqual(btns.map((b) => b.text.content), PANEL_COMMANDS.map((c2) => c2.text))
  // 回调协议必须与 bridge 的 card.action.trigger 处理器对齐
  assert.deepEqual(btns[0].behaviors, [{ type: 'callback', value: { cmd: 'config', sk: 'SK-123' } }])
  // 任务历史按钮：cmd 复用 bg_progress（任务面板回调），必须是 callback 型
  const hist = btns.find((b) => b.text.content.includes('任务历史'))
  assert.ok(hist, '完成卡按钮排必须有任务历史入口（川哥 2026-07-27）')
  assert.equal(hist.behaviors[0].type, 'callback')
  assert.equal(hist.behaviors[0].value.cmd, 'bg_progress')
  assert.ok(btns.every((b) => b.tag === 'button'))
})

test('不传 extraElements 时卡片只有正文（不凭空多出组件）', async () => {
  const c = stub()
  const s = mk(c)
  await s.start('a')
  await s.finish({ heading: 'ok', body: 'z' })
  const sent = JSON.parse(c.calls.update[0].data.card.data)
  assert.equal(sent.body.elements.length, 1)
})

test('给了链接 → 按钮走 open_url 一次点击直达；未给 → 退回 callback', async () => {
  const { buildCommandButtonsV2 } = await import('../lib/feishu-card.mjs')
  const withUrl = buildCommandButtonsV2('SK', {
    configUrl: 'https://ai.kidshub.cn/go/tok',
    memoryUrl: 'https://ai.kidshub.cn/go/tok?to=memory',
  })
  const [cfg, ns, mem] = withUrl.columns[0].elements
  assert.equal(cfg.behaviors[0].type, 'open_url')
  assert.equal(mem.behaviors[0].type, 'open_url')
  assert.match(mem.behaviors[0].default_url, /to=memory$/, '记忆按钮要深链到记忆面板')
  assert.equal(ns.behaviors[0].type, 'callback', '新会话没有链接可开，必须留 callback')
  // 两种 behavior 不能同时挂：同时挂会开链接的同时再多发一张卡
  assert.equal(cfg.behaviors.length, 1)

  const noUrl = buildCommandButtonsV2('SK')
  assert.ok(noUrl.columns[0].elements.every((b) => b.behaviors[0].type === 'callback'))
})

test('不可信域名的链接一律丢弃，退回 callback（防伪造报文导去钓鱼站）', async () => {
  const { buildCommandButtonsV2 } = await import('../lib/feishu-card.mjs')
  const evil = buildCommandButtonsV2('SK', { configUrl: 'https://evil.example.com/go/tok' })
  assert.equal(evil.columns[0].elements[0].behaviors[0].type, 'callback')
})

test('enableForward=false 时卡片禁转发（嵌了免登链接就不能让人转走）', async () => {
  const c = stub()
  const s = mk(c)
  await s.start('a')
  await s.finish({ heading: 'h', body: 'b', enableForward: false })
  const sent = JSON.parse(c.calls.update[0].data.card.data)
  assert.equal(sent.config.enable_forward, false)
})

test('回归锁：markdown 图片引用必须剥离——否则整张卡片被飞书拒（230099/11310）', () => {
  // 2026-07-27 路宁真机故障串：agent 回复里带 qrcode.png，卡片 400 三连失败、
  // 降级纯文本，连带入队提示与执行心跳卡全部消失，用户看到长时间死寂。
  const out = normalizeForFeishuCard('扫码绑定 ![二维码](./out/qrcode.png) 即可')
  assert.ok(!out.includes('!['), '图片语法未剥离，卡片会被 API 拒绝')
  assert.ok(out.includes('二维码'), '应保留 alt 文字，别把信息也吃掉')
  assert.ok(!/<img/i.test(normalizeForFeishuCard('<img src="a.png">')), 'HTML img 也要处理')
  // 无图片的正常内容不得被误伤
  const plain = '结论：**先做 A**\n- 负责人 张三'
  assert.equal(normalizeForFeishuCard(plain), plain)
})
