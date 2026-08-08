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
  let persisted = stored
  const published = []
  const logs = []

  const watcher = createIncidentWatcher({
    appPlacements: { snapshot: () => ({ leases }) },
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
