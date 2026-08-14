// 事故恢复通报触发器（H-0080）
//
// 每条判据都配一个能证伪的场景：只测「该发的发了」而不测「不该发的没发」，
// 一个「永远不发」的实现会让半数断言通过（[[feedback_truncated_output_negative_conclusion]]）。
// 所以每个 skip 场景旁边都留着一个必须发出去的正例锚。
//
// 模板与渲染用**真的**（读 announcement-templates/incident-recovered.json），
// 顺带把「触发器 → 模板 → 渲染」整条链一起验了。

import assert from 'node:assert/strict'
import test from 'node:test'

import { createAnnouncementTemplateLoader } from '../lib/announcement-template-loader.mjs'
import { renderTemplate } from '../lib/announcement-template.mjs'
import { createIncidentWatcher, resolveIncidentGate } from '../lib/incident-watcher.mjs'

const loader = createAnnouncementTemplateLoader()
const SITE = 'dev198'

function lease(appId, { site = SITE, instanceId = 'inst-A', renewedAt } = {}) {
  return { appId, site, instanceId, renewedAt: new Date(renewedAt).toISOString() }
}

/** 建一个用假时钟驱动的 watcher；租约与时钟都由测试手动摆布。 */
function makeWatcher({
  users = [{ uid: 'u-1', appId: 'app1' }, { uid: 'u-2', appId: 'app2' }],
  gate = ['u-1', 'u-2'],
  stored = null,
} = {}) {
  let clock = Date.parse('2026-08-08T00:00:00Z')
  let leases = []
  // null（而不是 {}）表示「这个 store 根本没有 releases 这个字段」——用来复刻
  // 升级前的旧 store。默认就是 null，所以既有用例走的仍是原来那条路径。
  let releases = null
  let persisted = stored
  const published = []
  const logs = []

  const watcher = createIncidentWatcher({
    appPlacements: { snapshot: () => (releases === null ? { leases } : { leases, releases }) },
    listUsers: () => users,
    publish: async (payload) => {
      published.push(payload)
      return { created: true }
    },
    loadTemplate: () => loader.load('incident-recovered'),
    render: renderTemplate,
    resolveGate: () => (Array.isArray(gate) ? { mode: 'list', uids: gate, reason: 'test' } : gate),
    readState: async () => persisted,
    writeState: async (s) => {
      persisted = JSON.parse(JSON.stringify(s))
    },
    now: () => clock,
    log: (...args) => logs.push(args.join(' ')),
  })

  return {
    watcher,
    published,
    logs,
    at: (ms) => {
      clock = Date.parse('2026-08-08T00:00:00Z') + ms
    },
    setLeases: (list) => {
      leases = list
    },
    setReleases: (map) => {
      releases = map
    },
    base: Date.parse('2026-08-08T00:00:00Z'),
    persistedState: () => persisted,
  }
}

test('冷启动看到零租约不算中断 —— 那是还没观察到，不是它断了', async () => {
  const h = makeWatcher()
  h.setLeases([])
  await h.watcher.tick()
  await h.watcher.tick()
  assert.equal(h.published.length, 0)
  // 连站点都不该被记下来：从没见过就没有「它断了」这回事
  assert.deepEqual(h.watcher.snapshot().sites, {})
})

test('真中断（同一 instanceId）超过 60 秒 → 发布，且 downtime 从 renewedAt 算起', async () => {
  const h = makeWatcher()
  h.setLeases([lease('app1', { renewedAt: h.base })])
  await h.watcher.tick() // healthy

  h.at(90_000)
  h.setLeases([]) // 租约归零
  await h.watcher.tick() // degraded，起点回溯到 renewedAt=base

  h.at(100_000)
  h.setLeases([lease('app1', { renewedAt: h.base + 100_000 })])
  await h.watcher.tick() // okStreak=1，还不算恢复
  assert.equal(h.published.length, 0, '一轮健康就发 = 恢复没有防抖')

  h.at(110_000)
  await h.watcher.tick() // okStreak=2 → 确认恢复
  assert.equal(h.published.length, 1)

  const card = h.published[0]
  // 起点是 base（2026-08-08T00:00:00Z）那次 renewedAt，紧凑化后即下面这串。
  // 写死字面量而不是在测试里重算一遍 compactStamp —— 那等于把实现抄进测试，
  // 两边一起错还会一起通过。
  assert.equal(card.announcementId, 'incident.dev198.20260808T000000z')
  assert.match(card.purpose, /1 分 50 秒/, 'downtime 应为 110s，说明起点用的是 renewedAt 不是发现时刻')
  // 卡面上的「什么时候断的」必须等于判定出的中断起点（base=00:00:00Z=北京 08:00），
  // 而不是发现时刻（+90s）。两者只差一分半，纯看时长看不出来。
  assert.match(card.purpose, /2026-08-08 08:00（北京时间）/, '卡面起点不是判定起点')
  assert.deepEqual(card.audience.uids, ['u-1'])
})

test('短于 60 秒不打扰 —— 正例锚：同一 watcher 在 61 秒时确实会发', async () => {
  for (const [downtimeMs, shouldPublish] of [[50_000, false], [61_000, true]]) {
    const h = makeWatcher()
    h.setLeases([lease('app1', { renewedAt: h.base })])
    await h.watcher.tick()

    h.at(downtimeMs - 20_000)
    h.setLeases([])
    await h.watcher.tick()

    h.at(downtimeMs - 10_000)
    h.setLeases([lease('app1', { renewedAt: h.base + downtimeMs - 10_000 })])
    await h.watcher.tick()
    h.at(downtimeMs)
    await h.watcher.tick()

    assert.equal(h.published.length, shouldPublish ? 1 : 0, `downtime=${downtimeMs}ms 判断错`)
  }
})

test('instanceId 变了且时间短 → 判为部署重启，不打扰用户', async () => {
  const h = makeWatcher()
  h.setLeases([lease('app1', { instanceId: 'inst-OLD', renewedAt: h.base })])
  await h.watcher.tick()

  h.at(60_000)
  h.setLeases([])
  await h.watcher.tick()

  // 新进程接管：instanceId 变了
  h.at(70_000)
  h.setLeases([lease('app1', { instanceId: 'inst-NEW', renewedAt: h.base + 70_000 })])
  await h.watcher.tick()
  h.at(75_000)
  await h.watcher.tick()

  assert.equal(h.published.length, 0, '每次部署都推假事故卡')
  assert.ok(h.logs.some((l) => l.includes('计划内重启')), '应留下判定痕迹供排查')
})

test('instanceId 变了但停机超过 5 分钟 → 仍要通报（机器宕机重启不能漏）', async () => {
  const h = makeWatcher()
  h.setLeases([lease('app1', { instanceId: 'inst-OLD', renewedAt: h.base })])
  await h.watcher.tick()

  h.at(60_000)
  h.setLeases([])
  await h.watcher.tick()

  h.at(400_000)
  h.setLeases([lease('app1', { instanceId: 'inst-NEW', renewedAt: h.base + 400_000 })])
  await h.watcher.tick()
  h.at(410_000)
  await h.watcher.tick()

  assert.equal(h.published.length, 1)
})

test('受众在中断那一刻冻结 —— 恢复后换了人也不影响', async () => {
  const h = makeWatcher({
    users: [
      { uid: 'u-1', appId: 'app1' },
      { uid: 'u-2', appId: 'app2' },
      { uid: 'u-3', appId: 'app3' },
    ],
    gate: ['u-1', 'u-2', 'u-3'],
  })
  // 中断前站点上是 app1 + app2
  h.setLeases([lease('app1', { renewedAt: h.base }), lease('app2', { renewedAt: h.base })])
  await h.watcher.tick()

  h.at(90_000)
  h.setLeases([])
  await h.watcher.tick()

  // 恢复后变成 app1 + app3（app2 迁走了、app3 新来）
  h.at(100_000)
  h.setLeases([
    lease('app1', { renewedAt: h.base + 100_000 }),
    lease('app3', { renewedAt: h.base + 100_000 }),
  ])
  await h.watcher.tick()
  h.at(110_000)
  await h.watcher.tick()

  assert.equal(h.published.length, 1)
  assert.deepEqual(
    h.published[0].audience.uids.sort(),
    ['u-1', 'u-2'],
    '受众必须是中断当时在场的那两个，不是恢复后在场的',
  )
})

test('同一次事故的 announcementId 由中断起点推出，重放不会变（控制面按 id 幂等）', async () => {
  const ids = []
  for (const runAt of [0, 999_999]) {
    const h = makeWatcher()
    h.setLeases([lease('app1', { renewedAt: h.base })])
    await h.watcher.tick()
    h.at(90_000 + runAt)
    h.setLeases([])
    await h.watcher.tick()
    h.at(100_000 + runAt)
    h.setLeases([lease('app1', { renewedAt: h.base + 100_000 + runAt })])
    await h.watcher.tick()
    h.at(110_000 + runAt)
    await h.watcher.tick()
    ids.push(h.published[0].announcementId)
  }
  // 起点相同（都是 base 那次 renewedAt），发布时刻不同 —— id 必须一致
  assert.equal(ids[0], ids[1], 'id 里混进了发布时刻，重跑会重发')
})

test('控制面自己重启：healthy 降级为 unknown，不会把自己的重启算成站点中断', async () => {
  const h = makeWatcher({
    stored: {
      v: 1,
      sites: {
        [SITE]: {
          status: 'healthy',
          lastSeenAt: Date.parse('2026-08-08T00:00:00Z'),
          instanceId: 'inst-A',
          lastAppIds: ['app1'],
          okStreak: 0,
        },
      },
      publishes: [],
    },
  })
  await h.watcher.load()
  assert.equal(h.watcher._state().sites[SITE].status, 'unknown')

  // 重启后站点租约还没回来（控制面 down 期间过期了）
  h.at(120_000)
  h.setLeases([])
  await h.watcher.tick()
  await h.watcher.tick()
  assert.equal(h.published.length, 0, '控制面部署会给全体用户推假事故卡')
})

test('控制面重启时正在进行的 degraded 保留 —— 已确认的事故不能白丢', async () => {
  const h = makeWatcher({
    stored: {
      v: 1,
      sites: {
        [SITE]: {
          status: 'degraded',
          startedAt: Date.parse('2026-08-08T00:00:00Z'),
          lastSeenAt: Date.parse('2026-08-08T00:00:00Z'),
          instanceId: 'inst-A',
          frozenUids: ['u-1'],
          frozenAppIds: ['app1'],
          okStreak: 0,
        },
      },
      publishes: [],
    },
  })
  await h.watcher.load()
  assert.equal(h.watcher._state().sites[SITE].status, 'degraded')

  h.at(200_000)
  h.setLeases([lease('app1', { renewedAt: h.base + 200_000 })])
  await h.watcher.tick()
  h.at(210_000)
  await h.watcher.tick()
  assert.equal(h.published.length, 1, 'degraded 被重启抹掉了，这次事故永远不会通报')
})

test('24 小时内超过 3 次就熔断', async () => {
  const h = makeWatcher()
  let cursor = 0
  for (let round = 0; round < 5; round += 1) {
    h.at(cursor)
    h.setLeases([lease('app1', { renewedAt: h.base + cursor })])
    await h.watcher.tick()
    h.at(cursor + 90_000)
    h.setLeases([])
    await h.watcher.tick()
    h.at(cursor + 100_000)
    h.setLeases([lease('app1', { renewedAt: h.base + cursor + 100_000 })])
    await h.watcher.tick()
    h.at(cursor + 110_000)
    await h.watcher.tick()
    cursor += 200_000
  }
  assert.equal(h.published.length, 3, '熔断没生效，抖动会把用户刷屏')
  assert.ok(h.logs.some((l) => l.includes('熔断')))
})

// ── 灰度 ────────────────────────────────────────────────────────────────
// 川哥定的规矩：灰度期何时结束只能由他拍板。所以这里守的是「任何配不明白的
// 情况都收敛到不发」，方向与 H_SKILL_PROPOSALS 系（空 = 全量）刻意相反。

test('灰度解析：所有「没配明白」的形态都收敛到 none', () => {
  const cases = [
    [{}, 'none'],
    [{ H_INCIDENT_ANNOUNCE_UIDS: '' }, 'none'],
    [{ H_INCIDENT_ANNOUNCE_UIDS: '   ' }, 'none'],
    [{ H_INCIDENT_ANNOUNCE_UIDS: ',,, ,' }, 'none'],
    // 熔断优先于白名单：关了就是关了，哪怕名单写得再全
    [{ H_INCIDENT_ANNOUNCE: '0', H_INCIDENT_ANNOUNCE_UIDS: 'all' }, 'none'],
    [{ H_INCIDENT_ANNOUNCE: '0', H_INCIDENT_ANNOUNCE_UIDS: 'u-1' }, 'none'],
    // 正例锚：没有这两条，一个「恒返回 none」的实现会让上面全部通过
    [{ H_INCIDENT_ANNOUNCE_UIDS: 'u-1' }, 'list'],
    [{ H_INCIDENT_ANNOUNCE_UIDS: 'all' }, 'all'],
  ]
  for (const [env, expected] of cases) {
    assert.equal(resolveIncidentGate(env).mode, expected, `env=${JSON.stringify(env)}`)
  }
})

test('灰度端到端：不配白名单 → 一个人都不发，但受众照常算出来了', async () => {
  const h = makeWatcher({ gate: resolveIncidentGate({}) })
  h.setLeases([lease('app1', { renewedAt: h.base })])
  await h.watcher.tick()
  h.at(90_000)
  h.setLeases([])
  await h.watcher.tick()
  h.at(100_000)
  h.setLeases([lease('app1', { renewedAt: h.base + 100_000 })])
  await h.watcher.tick()
  h.at(110_000)
  await h.watcher.tick()

  assert.equal(h.published.length, 0)
  // 关键：受众计算这段必须**真的跑过**（灰度期跑的就是生产路径），
  // 所以日志里应看到「算出 1 → 灰度后 0」，而不是压根没算。
  assert.ok(
    h.logs.some((l) => l.includes('算出 1') && l.includes('灰度后 0')),
    '受众逻辑在灰度期没被执行 —— 放开那天才第一次真跑，那是最危险的做法',
  )
})

test('灰度端到端：只放白名单里的人，同一次事故的其他租户不打扰', async () => {
  const h = makeWatcher({
    users: [{ uid: 'u-1', appId: 'app1' }, { uid: 'u-2', appId: 'app2' }],
    gate: resolveIncidentGate({ H_INCIDENT_ANNOUNCE_UIDS: 'u-2' }),
  })
  h.setLeases([lease('app1', { renewedAt: h.base }), lease('app2', { renewedAt: h.base })])
  await h.watcher.tick()
  h.at(90_000)
  h.setLeases([])
  await h.watcher.tick()
  h.at(100_000)
  h.setLeases([lease('app1', { renewedAt: h.base + 100_000 }), lease('app2', { renewedAt: h.base + 100_000 })])
  await h.watcher.tick()
  h.at(110_000)
  await h.watcher.tick()

  assert.equal(h.published.length, 1)
  assert.deepEqual(h.published[0].audience.uids, ['u-2'], '灰度收窄没生效，会打扰到名单外的同事')
})

// ── 主动释放判据（2026-08-14）──────────────────────────────────────────
//
// 背景：instanceId 判据在 dev198 上恒假（.env 写死 H_INSTANCE_ID），每次部署都推假卡。
// 下面所有用例的 instanceId **前后相同**，就是在复刻那台机器的真实形态——
// 如果拿「instanceId 变了」去构造，测的就不是出问题的那条路径。

/** 走一遍 healthy → 零租约 → 恢复，返回 handle 供断言。downtime 落在 60~300 秒之间。 */
async function runOutage(h, { releases, appIds = ['app1', 'app2'], recoverAt = 100_000 } = {}) {
  h.setLeases(appIds.map((id) => lease(id, { renewedAt: h.base })))
  await h.watcher.tick()
  h.at(90_000)
  if (releases !== undefined) h.setReleases(releases)
  h.setLeases([])
  await h.watcher.tick()
  h.at(recoverAt)
  h.setLeases(appIds.map((id) => lease(id, { renewedAt: h.base + recoverAt })))
  await h.watcher.tick()
  h.at(recoverAt + 10_000)
  await h.watcher.tick()
  return h
}

test('租约是站点主动释放的 + 停机不长 → 判为计划内重启，不推假卡', async () => {
  const h = makeWatcher()
  await runOutage(h, {
    releases: {
      app1: new Date(h.base + 89_500).toISOString(),
      app2: new Date(h.base + 89_600).toISOString(),
    },
  })
  assert.equal(h.published.length, 0, 'instanceId 没变时，主动释放这道判据是唯一防线，它失效就会推假卡')
  assert.ok(
    h.logs.some((l) => l.includes('主动释放')),
    '要能从日志看出是哪道判据拦下的，否则排查时分不清',
  )
})

test('锚：同样时长、同样 instanceId，但租约不是主动释放的 → 必须发（判据不能恒真）', async () => {
  const h = makeWatcher()
  await runOutage(h, { releases: {} })
  assert.equal(h.published.length, 1, '没有任何主动释放记录却被判成计划内 —— 这道判据恒真，等于把真事故全静音了')
})

test('主动释放的记录太旧（超出 90 秒窗口）→ 不算这次的原因，仍要通报', async () => {
  const h = makeWatcher()
  // 上一次部署留下的陈旧记录：判定发生在 base+90s，而它写于 base-5s，相距 95s
  await runOutage(h, {
    releases: {
      app1: new Date(h.base - 5_000).toISOString(),
      app2: new Date(h.base - 5_000).toISOString(),
    },
  })
  assert.equal(h.published.length, 1, '陈旧的释放记录被当成本次原因，真事故会被永久静音')
})

test('过半即可：个别 app 释放失败（release 那侧吞错）仍判为计划内', async () => {
  const h = makeWatcher({
    users: [
      { uid: 'u-1', appId: 'app1' },
      { uid: 'u-2', appId: 'app2' },
      { uid: 'u-3', appId: 'app3' },
    ],
    gate: ['u-1', 'u-2', 'u-3'],
  })
  await runOutage(h, {
    appIds: ['app1', 'app2', 'app3'],
    releases: { app1: new Date(h.base + 89_500).toISOString(), app2: new Date(h.base + 89_600).toISOString() },
  })
  assert.equal(h.published.length, 0, '要求全部命中的话，一个 app 释放失败就会把整次计划内停机翻成事故')
})

test('计划内重启之后紧跟一次真事故 → 必须发（状态没清干净就会被静音）', async () => {
  const h = makeWatcher()
  // 第一轮：主动释放，应当静默
  await runOutage(h, {
    releases: {
      app1: new Date(h.base + 89_500).toISOString(),
      app2: new Date(h.base + 89_600).toISOString(),
    },
  })
  assert.equal(h.published.length, 0, '前置条件不成立，后面的断言就没意义了')

  // 第二轮：真的断了，没有任何新的释放记录
  h.setReleases({})
  h.at(200_000)
  h.setLeases([])
  await h.watcher.tick()
  h.at(320_000)
  h.setLeases([lease('app1', { renewedAt: h.base + 320_000 }), lease('app2', { renewedAt: h.base + 320_000 })])
  await h.watcher.tick()
  h.at(330_000)
  await h.watcher.tick()

  assert.equal(h.published.length, 1, 'gracefulRelease 残留到下一次中断，真事故被当成计划内静音了')
})

test('旧 store 没有 releases 字段 → 不崩，退回 instanceId 单判据', async () => {
  const h = makeWatcher() // setReleases 不调用 = snapshot 里根本没这个字段
  h.setLeases([lease('app1', { instanceId: 'inst-OLD', renewedAt: h.base })])
  await h.watcher.tick()
  h.at(90_000)
  h.setLeases([])
  await h.watcher.tick()
  h.at(100_000)
  h.setLeases([lease('app1', { instanceId: 'inst-NEW', renewedAt: h.base + 100_000 })])
  await h.watcher.tick()
  h.at(110_000)
  await h.watcher.tick()
  assert.equal(h.published.length, 0, 'instanceId 那道老判据必须在字段缺失时照常工作')
})
