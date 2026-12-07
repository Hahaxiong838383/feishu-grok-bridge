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

async function harness({ def, auditOn = true, dir: reuseDir = null, connected = true, runProactiveTask = null }) {
  const dir = reuseDir || (await fs.mkdtemp(path.join(os.tmpdir(), 'h-wd-')))
  const auditDir = path.join(dir, 'audit')
  await fs.mkdir(auditDir, { recursive: true })
  // 生产语义：audit 日志文件由平台 bind 预建（sandbox 挂载时就在）——
  // 「文件存在但窗口内零 send」才是「跑了没发」；文件不存在=audit 未生效=降级
  if (!reuseDir) await fs.writeFile(path.join(auditDir, 'u-t.log'), '')
  let nowMs = Date.parse('2026-09-04T08:59:00+08:00')
  const proactiveCalls = []
  const cards = []
  const ownerNotes = []
  const sched = createScheduler({
    fetchDefs: async () => ({ ok: true, schedules: [def] }),
    getHandle: () => ({
      client: {}, health: { connected },
      runProactiveTask: runProactiveTask || (async (args) => { proactiveCalls.push(args); return { messageId: 'm1' } }),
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
    sched, dir, auditDir, proactiveCalls, cards, ownerNotes,
    readState: async () => JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8')),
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


// ---------------------------------------------------------------------------
// pending 持久化（2026-09-05）。09:00 tick 三个 daily 一起判定后串行 fire，
// 第二个跑到 09:12 被部署重启杀掉，第三个随内存 pending 一起消失，state 却记着
// 「今天做过」——两个用户当天都没收到晨报。下面三条：丢不得、重跑要告警、正常完成不重跑。
// ---------------------------------------------------------------------------

test('重启恢复①：已判定未 fire（handle 未连接时被判定）→ 重启后重新 fire', async () => {
  const def = makeDef({ expectDelivery: false })
  // 进程 A：越过 slot 时 handle 断线 → 判定通过、写 lastSlotMs，但 drainPending 跳过
  const a = await harness({ def, connected: false })
  await a.sched.tickOnce(); a.advance(2 * 60_000); await a.sched.tickOnce()
  assert.equal(a.proactiveCalls.length, 0, 'A 断线，不应 fire')
  const st = await a.readState()
  const entry = st.entries['u-t:daily:晨报']
  assert.ok(entry.pendingSince, '判定通过必须落盘 pendingSince')
  assert.equal(entry.startedAt, undefined)
  // 进程 B：同一个 state 文件重建（= 重启），handle 恢复
  const b = await harness({ def, dir: a.dir })
  await b.sched.tickOnce()
  assert.equal(b.proactiveCalls.length, 1, '重启后必须把丢失的 pending 补 fire')
  const st2 = await b.readState()
  assert.equal(st2.entries['u-t:daily:晨报'].pendingSince, undefined, '完成后要清干净')
  assert.equal(b.ownerNotes.length, 0, '只是排队没开跑，不必惊动 owner')
  await a.cleanup()
})

test('重启恢复②：正在 fire 时被杀（startedAt 已落盘）→ 重启后重跑 + 告警 owner', async () => {
  const def = makeDef({ expectDelivery: false })
  let release, markStarted
  const started = new Promise((resolve) => { markStarted = resolve })
  const hang = new Promise((r) => { release = r })
  // 进程 A：runProactiveTask 挂住不返回，模拟「跑到一半进程被 SIGTERM」
  const a = await harness({ def, runProactiveTask: () => {
    markStarted()
    return hang
  } })
  await a.sched.tickOnce(); a.advance(2 * 60_000)
  const inflight = a.sched.tickOnce()            // 不 await：它会卡在 fireDaily 里
  try {
    await Promise.race([started, inflight])  // 进入任务回调前，调度器必须已经保存 startedAt
    const st = await a.readState()
    const entry = st.entries['u-t:daily:晨报']
    assert.ok(entry.pendingSince && entry.startedAt, '开跑必须落盘 startedAt')
    // 进程 B：重建
    const b = await harness({ def, dir: a.dir })
    await b.sched.tickOnce()
    assert.equal(b.proactiveCalls.length, 1, '被杀的任务必须重跑')
    assert.equal(b.ownerNotes.length, 1, '进行中被中断要告警 owner（可能重复发送）')
    assert.match(b.ownerNotes[0], /重启时被中断/)
  } finally {
    release({ messageId: 'late' })
    await inflight
    await a.cleanup()
  }
})

test('重启恢复③负锚：正常跑完的任务，重启后不得再跑', async () => {
  const def = makeDef({ expectDelivery: false })
  const a = await harness({ def })
  await baselineThenFire(a)
  assert.equal(a.proactiveCalls.length, 1)
  const st = await a.readState()
  assert.equal(st.entries['u-t:daily:晨报'].pendingSince, undefined)
  assert.equal(st.entries['u-t:daily:晨报'].startedAt, undefined)
  const b = await harness({ def, dir: a.dir })
  await b.sched.tickOnce()
  assert.equal(b.proactiveCalls.length, 0, '正常完成 = 干净状态，重启不能重跑')
  assert.equal(b.ownerNotes.length, 0)
  await a.cleanup()
})
