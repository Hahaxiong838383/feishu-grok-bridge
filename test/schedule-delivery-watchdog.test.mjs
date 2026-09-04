// 晨报送达 watchdog（2026-09-04 方案 A）行为面：真文件 audit + 可控时钟，不 mock fs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createScheduler } from '../lib/schedule-runner.mjs'

function makeDef(over = {}) {
  return {
    uid: 'u-t', appId: 'app1', openId: 'ou_t', kind: 'daily', name: '晨报',
    hhmm: '09:00', prompt: '做晨报', enabled: true, defHash: 'h1',
    expectDelivery: true, recipientName: '测试租户', ...over,
  }
}

async function harness({ def, auditOn = true }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-wd-'))
  const auditDir = path.join(dir, 'audit')
  await fs.mkdir(auditDir, { recursive: true })
  // 生产语义：audit 日志文件由平台 bind 预建（sandbox 挂载时就在）——
  // 「文件存在但窗口内零 send」才是「跑了没发」；文件不存在=audit 未生效=降级
  await fs.writeFile(path.join(auditDir, 'u-t.log'), '')
  let nowMs = Date.parse('2026-09-04T08:59:00+08:00')
  const proactiveCalls = []
  const cards = []
  const ownerNotes = []
  const sched = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: [def] }),
    getHandle: () => ({
      client: {}, health: { connected: true },
      runProactiveTask: async (args) => { proactiveCalls.push(args); return { messageId: 'm1' } },
    }),
    sendCard: async (_c, _rid, card) => { cards.push(card); return 'mid' },
    deliveryAudit: auditOn ? { auditDir } : null,
    notifyOwner: (text) => { ownerNotes.push(text) },
    deliveryCheckDelayMs: 60_000,
    stateFile: path.join(dir, 'state.json'),
    now: () => nowMs,
    log: () => {},
  })
  return {
    sched, auditDir, proactiveCalls, cards, ownerNotes,
    advance: (ms) => { nowMs += ms },
    writeSend: async (atIso) => fs.appendFile(path.join(auditDir, 'u-t.log'),
      `${atIso}\tuid=u-t\tpid=1\tcmd=im +messages-send --as\tas=user\n`),
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  }
}

async function baselineThenFire(h) {
  await h.sched.tickOnce()   // no-backfill：首见任务只建基线，不补跑当天
  h.advance(2 * 60_000)      // 越过 09:00 slot
  await h.sched.tickOnce()   // fire round 1
}

test('watchdog①：任务真发了消息 → 对账通过，零打扰', async () => {
  const h = await harness({ def: makeDef() })
  await baselineThenFire(h)
  assert.equal(h.proactiveCalls.length, 1)
  await h.writeSend('2026-09-04T01:02:00Z')  // 沙箱内真实发送落 audit
  h.advance(2 * 60_000)                  // 过对账延时
  await h.sched.tickOnce()
  assert.equal(h.proactiveCalls.length, 1, '不许重跑')
  assert.equal(h.cards.length, 0, '不许发失败卡')
  assert.equal(h.ownerNotes.length, 0)
  await h.cleanup()
})

test('watchdog②：零发送 → 自动补跑一次；补跑后发了 → 收口', async () => {
  const h = await harness({ def: makeDef() })
  await baselineThenFire(h)
  h.advance(2 * 60_000)
  await h.sched.tickOnce()               // 对账：0 发送 → 重跑
  assert.equal(h.proactiveCalls.length, 2, '必须自动补跑一次')
  await h.writeSend('2026-09-04T01:06:00Z') // 补跑这轮发出去了
  h.advance(2 * 60_000)
  await h.sched.tickOnce()
  assert.equal(h.cards.length, 0, '补跑成功后零打扰')
  assert.equal(h.ownerNotes.length, 0)
  await h.cleanup()
})

test('watchdog③：补跑后仍零发送 → 用户可读说明 + owner 告警，且只此一次', async () => {
  const h = await harness({ def: makeDef() })
  await baselineThenFire(h)
  h.advance(2 * 60_000)
  await h.sched.tickOnce()               // rerun
  assert.equal(h.proactiveCalls.length, 2)
  h.advance(2 * 60_000)
  await h.sched.tickOnce()               // 二次对账仍 0 → 双通知
  assert.equal(h.proactiveCalls.length, 2, '不许无限重跑')
  assert.equal(h.cards.length, 1, '给用户一张失败说明卡')
  assert.match(h.cards[0].title, /没能送达/)
  assert.equal(h.ownerNotes.length, 1, '给 owner 一条告警')
  assert.match(h.ownerNotes[0], /晨报/)
  h.advance(10 * 60_000)
  await h.sched.tickOnce()
  assert.equal(h.cards.length, 1, '收口后不再重复打扰')
  await h.cleanup()
})

test('watchdog④：expectDelivery=false → 全程不对账不打扰', async () => {
  const h = await harness({ def: makeDef({ name: '清垃圾', expectDelivery: false }) })
  await baselineThenFire(h)
  h.advance(10 * 60_000)
  await h.sched.tickOnce()
  assert.equal(h.proactiveCalls.length, 1)
  assert.equal(h.cards.length, 0)
  await h.cleanup()
})

test('watchdog⑤：站点 audit 关闭（Mini 现状）→ 降级跳过，绝不误报', async () => {
  const h = await harness({ def: makeDef(), auditOn: false })
  await baselineThenFire(h)
  h.advance(10 * 60_000)
  await h.sched.tickOnce()
  assert.equal(h.proactiveCalls.length, 1, 'audit 关 → 不重跑')
  assert.equal(h.cards.length, 0, 'audit 关 → 不发失败卡')
  await h.cleanup()
})
