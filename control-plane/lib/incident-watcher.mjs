// 事故恢复通报的触发器（H-0080，2026-08-08）。
//
// 回答一个问题：**某个执行站点断了又回来了吗，断了多久，当时谁在上面。**
// 发卡那一棒不在这里（本模块只调用注入进来的 publish），文案也不在这里（模板文件）。
//
// ## 判据：控制面侧的 app-placement 租约
//
// 站点每 20 秒续一次租约、TTL 60 秒（`bridge.mjs` 的 appPlacement）。控制面这边
// 「某站点的有效租约归零」= 它至少 60 秒没能续上 = 用户的 Bot 已经掉线。
//
// 选它而不选站点自报的 healthz，是因为**观测者必须在被观测系统之外**：站点自报类
// 判据在最需要它的时刻——站点真挂了——恰好失明。租约是控制面本地就能算的，
// 而且它是 2026-08-07 那次 213 秒事故的因果链上游（续租失败 → lose() → 拆 11 个
// 租户的飞书 WS → 用户看到「目标回调服务当前未在线」），不是旁证。
//
// 已知盲区，写在这里省得日后当缺陷排查：飞书侧挂了（WS 断但控制面连接正常）、
// runner-worker 死了（租约照续但任务跑不了）——这两种租约都看不见。
//
// ## 为什么必须落盘（与 tunnel-probe 刻意相反）
//
// tunnel-probe 的注释写着「状态只在内存里，落盘的旧状态反而会误导」——那对纯实时
// 健康态是对的。这里相反：中断开始时刻和**受众快照**丢了就再也重建不出来。
// `app-placement-store` 的 `purgeExpiredUnlocked()` 会把过期租约**物理删除**，
// 证据自己会消失，事后查无可查。所以状态必须落盘，控制面重启也不能丢。
//
// ## 中断开始时刻用 renewedAt，不用「我发现的时刻」
//
// 租约 TTL 60 秒意味着「我看到归零」时它已经断了最多 60 秒。直接拿发现时刻当起点
// 会系统性低估一整个 TTL。真起点是**控制面最后一次听到该站点的时刻**，即上一轮
// 快照里该站点最晚的 `renewedAt`——所以每轮都要记它，等归零那一刻已经来不及取了。
//
// ## instanceId：区分「部署重启」和「真事故」
//
// `instanceId` 含 pid 与随机片段（`bridge.mjs:5214`），**每次进程重启都会变**。
// 部署时新进程因 instanceId 不同而 claim 冲突，必须等旧租约过期才能接管，于是
// 天然产生一段 60~80 秒的零租约窗口——**正好越过 60 秒阈值**。不区分的话，
// 每次部署都会给全体用户推一张假事故卡。
//
//   instanceId 不变  → 同一个进程失联又回来 = 真事故（213 秒那次就是）→ 通报
//   instanceId 变了  → 进程重启 = 计划内部署 → 不通报
//
// 代价是「机器宕机重启」也会被算进后者。所以再加一道：instanceId 变了但停机
// 超过 RESTART_GRACE_MS（5 分钟）仍然通报——部署不会让站点消失那么久。

// ## 灰度：默认谁都不发，放开只能由人显式动手
//
// 川哥 2026-08-08 拍板：**灰度期何时结束必须由他拍板**，代码里不许有任何自动放开
// 路径（没有「连续成功 N 次自动扩大受众」，没有「满 X 天转正」）。
//
// 所以这里刻意**不**用「空值 = 全量」那套——`H_SKILL_PROPOSALS` 系就是空名单等于
// 全量放开（`undefined !== '0'` 为真、`!null` 为真），配置漏了就是对所有人开。
// 事故通报误报一次的代价大得多，方向必须反过来：**任何配不明白的情况都收敛到
// 「谁都不发」**。三种模式显式返回，不靠空数组/null 推断语义——那种推断正是
// 上面那个坑的形态。
export function resolveIncidentGate(env = process.env) {
  if (String(env.H_INCIDENT_ANNOUNCE || '') === '0') return { mode: 'none', uids: [], reason: 'disabled' }
  const raw = String(env.H_INCIDENT_ANNOUNCE_UIDS || '').trim()
  if (!raw) return { mode: 'none', uids: [], reason: 'no-allowlist' }
  if (raw === 'all') return { mode: 'all', uids: [], reason: 'all' }
  const uids = raw.split(',').map((s) => s.trim()).filter(Boolean)
  return uids.length ? { mode: 'list', uids, reason: 'allowlist' } : { mode: 'none', uids: [], reason: 'no-allowlist' }
}

const MIN_DOWNTIME_MS = 60_000 // 川哥定：短于此不打扰
const RESTART_GRACE_MS = 300_000 // 判定为计划内重启时的通报门槛

// 「租约消失前多久之内的主动释放，算作这次消失的原因」（2026-08-14）。
//
// 上面 instanceId 那道判据在 dev198 上是死的：`.env` 写死了 H_INSTANCE_ID，
// 重启前后一模一样，于是每次部署都推一张假的「服务已恢复」。补一道基于
// **控制面自己观察到的主动 release** 的判据（store 现在会留痕）。
//
// 窗口取 90 秒而不是 TICK_MS：站点是逐个 app 调 release 的，十几个 app 排完队
// 再加上我们最多晚一个 tick 才发现，15 秒太紧会把正常关机判成事故。
const GRACEFUL_RELEASE_WINDOW_MS = 90_000

// 过半即可，不要求全部：release 那侧是 `.catch(() => {})` 吞错的（见
// lib/app-placement.mjs 的 stop()），个别 app 释放失败是常态。要求全部命中，
// 一个失败就会把整次计划内停机翻回「真事故」——那就等于这道判据没加。
function releasedGracefully(appIds, releases, t) {
  if (!Array.isArray(appIds) || !appIds.length) return false
  const hit = appIds.filter((appId) => {
    const ts = Date.parse(releases?.[appId] || '')
    return Number.isFinite(ts) && t - ts >= 0 && t - ts <= GRACEFUL_RELEASE_WINDOW_MS
  }).length
  return hit * 2 >= appIds.length
}
const RECOVER_CONFIRM_TICKS = 2 // 连续几轮健康才认恢复（抖动不算恢复）
const TICK_MS = 15_000 // 必须明显小于租约 TTL(60s)
const MAX_PUBLISH_PER_WINDOW = 3 // 频率熔断
const PUBLISH_WINDOW_MS = 24 * 60 * 60 * 1000
const MAX_PUBLISH_ATTEMPTS = 3 // 单次事故的发布重试上限

function compactStamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'z')
}

function siteOf(lease) {
  return String(lease?.site || '').trim()
}

/**
 * @param {object} deps
 * @param {{snapshot: () => {leases: Array}}} deps.appPlacements 租约真源
 * @param {() => Array} deps.listUsers 当前用户表（用于把 appId 翻成 uid）
 * @param {(payload) => Promise<any>} deps.publish 发布一条公告（控制面里就是 store.publish）
 * @param {() => Promise<any>} deps.loadTemplate 取 incident-recovered 模板
 * @param {(template, params, extra) => object} deps.render renderTemplate
 * @param {() => {mode:'none'|'all'|'list', uids:string[], reason:string}} deps.resolveGate 灰度模式；默认 none = 谁都不发
 * @param {object} deps.state 持久化状态读写
 */
export function createIncidentWatcher({
  appPlacements,
  listUsers,
  publish,
  loadTemplate,
  render,
  // 默认 none：构造时忘了传 = 谁都不发，而不是给所有人发。
  resolveGate = () => ({ mode: 'none', uids: [], reason: 'not-configured' }),
  readState,
  writeState,
  now = () => Date.now(),
  log = () => {},
  tickMs = TICK_MS,
} = {}) {
  let state = { v: 1, sites: {}, publishes: [] }

  function siteState(site) {
    if (!state.sites[site]) {
      // 冷启动一律 unknown：控制面刚起来时站点还没来 claim，那时的「零租约」
      // 是我们还没看到，不是它断了。只有观察到过健康，才可能判 degraded。
      state.sites[site] = { status: 'unknown', lastSeenAt: null, instanceId: '', okStreak: 0 }
    }
    return state.sites[site]
  }

  // 受众必须在**中断那一刻**冻结：租约过期即被物理删除，等恢复了再算就只剩
  // 「现在谁在这个站点」，那与「中断时谁在」是两回事（正是 H-0080 要的语义）。
  function freezeAudience(appIds) {
    const users = Array.isArray(listUsers?.()) ? listUsers() : []
    const byAppId = new Map(users.map((u) => [String(u?.appId || ''), u]))
    const uids = []
    for (const appId of appIds) {
      const uid = String(byAppId.get(String(appId))?.uid || '')
      if (uid && !uids.includes(uid)) uids.push(uid)
    }
    return uids
  }

  function rateLimited(t) {
    state.publishes = (state.publishes || []).filter((ts) => t - ts < PUBLISH_WINDOW_MS)
    return state.publishes.length >= MAX_PUBLISH_PER_WINDOW
  }

  async function announce(site, entry, recoveredAt, currentInstanceId) {
    const downtimeMs = recoveredAt - entry.startedAt
    const frozen = Array.isArray(entry.frozenUids) ? entry.frozenUids : []
    // 两道判据取并集，各自覆盖对方的盲区：
    //   instanceId 变了      → 站点没设 H_INSTANCE_ID，靠含 pid 的默认值识别重启
    //   租约是被主动释放的    → 站点设了固定 H_INSTANCE_ID（dev198 就是），上一道恒假
    // 少了后者，dev198 每次部署都推假卡；少了前者，非优雅退出后重启会漏判。
    const instanceChanged = Boolean(entry.instanceId) && entry.instanceId !== currentInstanceId
    const graceful = Boolean(entry.gracefulRelease)
    const restarted = instanceChanged || graceful

    if (downtimeMs < MIN_DOWNTIME_MS) {
      log('incident', site, `skip: 中断 ${Math.round(downtimeMs / 1000)}s < 阈值，不打扰`)
      return { published: false, reason: 'too-short', downtimeMs }
    }
    if (restarted && downtimeMs < RESTART_GRACE_MS) {
      // 两个原因分开报：排查时「它认出是主动释放」和「它看到 instanceId 变了」
      // 是完全不同的线索，合成一句话会让人分不清哪道判据在起作用。
      const why = graceful ? '租约是站点主动释放的' : 'instanceId 变了'
      log('incident', site, `skip: ${why}且仅 ${Math.round(downtimeMs / 1000)}s，判为计划内重启`)
      return { published: false, reason: graceful ? 'graceful-restart' : 'instance-restart', downtimeMs }
    }
    if (rateLimited(recoveredAt)) {
      log('incident', site, `skip: 24h 内已发 ${state.publishes.length} 次，熔断`)
      return { published: false, reason: 'rate-limited', downtimeMs }
    }

    // 受众照常真实计算，只在最后一步用灰度收窄——这样灰度期跑的就是生产路径，
    // 放开时只改 env，受众逻辑一行不改（见 [[feedback_verification_path_vs_production_path]]）。
    // 反过来做（灰度期把受众写死成某个人）会让「从租约快照算受众」这段在整个灰度期
    // 一次都没真跑过，放开那天才第一次执行——而那正是最容易错、后果最大的一段。
    const gate = resolveGate()
    const targets =
      gate.mode === 'all' ? [...frozen]
        : gate.mode === 'list' ? frozen.filter((uid) => gate.uids.includes(uid))
          : []
    // 两个数都记：灰度期就能看出「放开的话这次会推给几个人」，不用等放开才知道密度。
    log('incident', site, `受众 算出 ${frozen.length} → 灰度后 ${targets.length} (gate=${gate.reason})`)

    if (!frozen.length) {
      // 与下面那条刻意分开报：这条是「中断时这个站点上没有租户」，
      // 下面那条是「有租户但被灰度挡住了」。合成一句会让排查时分不清。
      return { published: false, reason: 'no-audience', downtimeMs }
    }
    if (!targets.length) {
      return { published: false, reason: 'gated-out', downtimeMs, audienceSize: frozen.length }
    }

    const template = await loadTemplate()
    const payload = render(
      template,
      // 需求原文的四个硬词：什么时候断的 / 断了多久 / 影响了什么 / 现在是否已恢复。
      // startedAt 不能省成「用恢复时刻减时长自己算」——那是让用户做算术。
      { startedAt: entry.startedAt, recoveredAt, downtime: downtimeMs },
      {
        // 身份由**事件**推出（站点 + 中断开始时刻），不是发布时刻——
        // 这样重跑、控制面重启后重放都命中同一个 id，控制面按 id 幂等即不会重发。
        announcementId: `incident.${site}.${compactStamp(entry.startedAt)}`,
        audience: { uids: targets },
      },
    )
    await publish(payload)
    state.publishes.push(recoveredAt)
    log('incident', site, `已发布 ${payload.announcementId} 受众 ${targets.length} 人`)
    return { published: true, downtimeMs, announcementId: payload.announcementId, targets: targets.length }
  }

  async function tick() {
    const t = now()
    // 一次取全：旧版 store（和测试里的假 store）没有 releases 字段，缺省成 {} 即可，
    // 那种情况下只是退回到原来的 instanceId 单判据，不会报错也不会误判。
    const placement = appPlacements?.snapshot?.() || {}
    const leases = placement.leases || []
    const releases = placement.releases || {}

    const bySite = new Map()
    for (const lease of leases) {
      const site = siteOf(lease)
      if (!site) continue
      if (!bySite.has(site)) bySite.set(site, [])
      bySite.get(site).push(lease)
    }

    // 已知站点（可能本轮零租约）∪ 本轮观察到的站点
    const sites = new Set([...Object.keys(state.sites), ...bySite.keys()])
    let changed = false

    for (const site of sites) {
      const entry = siteState(site)
      const observed = bySite.get(site) || []

      if (observed.length) {
        const lastSeenAt = Math.max(...observed.map((l) => Date.parse(l.renewedAt) || 0))
        const instanceId = String(observed[0]?.instanceId || '')

        if (entry.status === 'degraded') {
          entry.okStreak = (entry.okStreak || 0) + 1
          if (entry.okStreak >= RECOVER_CONFIRM_TICKS) {
            let outcome
            try {
              outcome = await announce(site, entry, t, instanceId)
            } catch (error) {
              entry.publishAttempts = (entry.publishAttempts || 0) + 1
              log('incident', site, `发布失败(${entry.publishAttempts}/${MAX_PUBLISH_ATTEMPTS})`, String(error?.message || error).slice(0, 120))
              // 保持 degraded 让下一轮重试；超过上限才放弃，否则会永远卡在这里
              if (entry.publishAttempts < MAX_PUBLISH_ATTEMPTS) {
                changed = true
                continue
              }
              log('incident', site, '发布重试用尽，放弃本次事故通报')
            }
            entry.status = 'healthy'
            entry.lastOutcome = outcome?.reason || (outcome?.published ? 'published' : 'failed')
            entry.startedAt = null
            entry.frozenUids = []
            entry.frozenAppIds = []
            entry.publishAttempts = 0
            // 和 frozen* 一起清掉：留着的话，一次计划内重启之后紧跟的**真**事故
            // 会继承上一次的 true，被当成计划内而静默——正是这道判据最不该错的方向。
            entry.gracefulRelease = false
          }
        } else if (entry.status !== 'healthy') {
          entry.status = 'healthy'
          entry.okStreak = 0
        }

        if (entry.status === 'healthy') {
          entry.lastSeenAt = lastSeenAt || entry.lastSeenAt
          entry.instanceId = instanceId || entry.instanceId
        }
        changed = true
      } else if (entry.status === 'healthy') {
        // 起点用**上一轮记下的** lastSeenAt，不是现在——见文件头。
        entry.status = 'degraded'
        entry.startedAt = entry.lastSeenAt || t
        entry.okStreak = 0
        entry.publishAttempts = 0
        // 冻结受众：租约已经没了，得靠上一轮的记录。所以健康时每轮都要存 appId 列表。
        entry.frozenAppIds = Array.isArray(entry.lastAppIds) ? [...entry.lastAppIds] : []
        entry.frozenUids = freezeAudience(entry.frozenAppIds)
        // 和受众一样必须**此刻**冻结：store 只留 10 分钟的释放记忆，等恢复了再去问
        // 「刚才是不是主动放的」，那条记录可能已经被清掉了——而中断越长越会被清掉，
        // 恰好在最需要它的场景下失效。
        entry.gracefulRelease = releasedGracefully(entry.frozenAppIds, releases, t)
        log(
          'incident',
          site,
          `判定中断 起点=${new Date(entry.startedAt).toISOString()} 冻结受众=${entry.frozenUids.length} 人` +
            (entry.gracefulRelease ? ' [租约为主动释放，判为计划内]' : ''),
        )
        changed = true
      }

      if (observed.length) {
        entry.lastAppIds = observed.map((l) => String(l.appId || '')).filter(Boolean)
      }
    }

    if (changed) await persist()
  }

  async function persist() {
    try {
      await writeState?.(state)
    } catch (error) {
      log('incident', 'state 落盘失败', String(error?.message || error).slice(0, 120))
    }
  }

  let timer = null
  return {
    // 🔴 恢复状态时 healthy → unknown，degraded 原样保留。
    //
    // 因为**控制面自己重启**（部署）也会让所有站点续不上租、租约全过期：站点其实
    // 好好的，只是够不着控制面。恢复后从磁盘读回 healthy 就会立刻判成「站点中断」，
    // 而这时 instanceId **没变**（站点进程根本没重启），上面那道判据挡不住它——
    // 每次控制面部署都会给全体用户推一张假事故卡。
    //
    // 降级成 unknown 后，必须先重新观察到租约才会回到 healthy，从而不可能在
    // 重启窗口里判 degraded。代价是控制面重启期间**真发生**的站点中断会漏报，
    // 符合「误报一次的代价大于漏发一次」。
    //
    // degraded 不动：那是重启前基于真实观察做出的判定，证据可信，丢掉它等于
    // 白白漏掉一次已经确认的事故。
    async load() {
      const stored = await readState?.()
      if (stored && typeof stored === 'object') {
        const sites = stored.sites && typeof stored.sites === 'object' ? stored.sites : {}
        for (const entry of Object.values(sites)) {
          if (entry?.status === 'healthy') {
            entry.status = 'unknown'
            entry.okStreak = 0
          }
        }
        state = {
          v: 1,
          sites,
          publishes: Array.isArray(stored.publishes) ? stored.publishes : [],
        }
      }
      return state
    },
    snapshot() {
      return {
        sites: Object.fromEntries(
          Object.entries(state.sites).map(([site, s]) => [
            site,
            {
              status: s.status,
              lastSeenAt: s.lastSeenAt ? new Date(s.lastSeenAt).toISOString() : null,
              startedAt: s.startedAt ? new Date(s.startedAt).toISOString() : null,
              audienceSize: Array.isArray(s.frozenUids) ? s.frozenUids.length : 0,
              lastOutcome: s.lastOutcome || null,
            },
          ]),
        ),
        publishesInWindow: (state.publishes || []).length,
      }
    },
    async start() {
      await this.load()
      await tick().catch((e) => log('incident', 'tick 失败', String(e?.message || e).slice(0, 120)))
      timer = setInterval(() => void tick().catch((e) => log('incident', 'tick 失败', String(e?.message || e).slice(0, 120))), tickMs)
      timer.unref?.()
      // 灰度状态必须在启动时就可见：否则「现在这功能对谁开着」只能等下一次真事故
      // 才看得出来，而那时已经晚了。只报模式与人数，具体名单查 .env（够排查用）。
      const gate = resolveGate()
      const scope = gate.mode === 'list' ? `${gate.uids.length} 人` : gate.mode === 'all' ? '全量' : '不发'
      log('incident watcher', '已启动', `每 ${Math.round(tickMs / 1000)}s`, `灰度=${gate.mode}(${gate.reason}) 受众上限=${scope}`)
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
    },
    tick, // 测试用
    _state: () => state, // 测试用
  }
}
