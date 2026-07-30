/**
 * F3 · 用户定时任务调度器（执行面）。
 *
 * 语义整体移植 penguin-harness scheduler（调研报告 §2，源码
 * packages/server/src/runtime/scheduler.ts），四条铁律：
 *  1. **意图与状态分离**：任务定义来自控制面 /internal/schedules（声明式，
 *     本模块永不回写）；运行状态（lastSlotMs 等）落本地 state 文件。
 *  2. **绝不补发（no-backfill）**：首见任务/defHash 变更时，已过期的触发点
 *     直接当作已消费——从下一个未来 slot 开始，重启不重放。
 *  3. **消费即不重试**：slot 先写 state 再派发；派发失败不回滚 slot（补发
 *     一条旧晨报比丢一条更糟——penguin「双胞规则」）。
 *  4. **忙时排队每任务至多一条**：全局一次只跑一个定时任务（低频场景，
 *     串行天然限流）；在跑时到期的任务进 pending 集（Set 去重），下 tick 发。
 *
 * 触发消息用统一机器合成标记（调研 §15）：模型和轨迹都能识别这不是用户原话。
 * 送达走 open_id 直发（alert-target 实证：不需要 chat_id，一条消息没收过
 * 也能发）。执行失败也要告知用户（一张失败卡）——静默丢任务是吞错变体。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

/** 默认 tick：60s（分钟级任务精度足够；拉取失败跳过本轮，不用陈旧定义）。 */
export const SCHEDULE_TICK_MS = 60_000

/**
 * 最近一个 <= now 的「每天 hhmm」时刻（本地时区）。
 * 返回 ms；hhmm 非法返回 null。
 */
export function latestDailySlot(hhmm, nowMs) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || ''))
  if (!m) return null
  const now = new Date(nowMs)
  const slot = new Date(nowMs)
  slot.setHours(Number(m[1]), Number(m[2]), 0, 0)
  if (slot.getTime() > now.getTime()) slot.setDate(slot.getDate() - 1)
  return slot.getTime()
}

/** 触发 prompt 的来源框定块（机器合成标记；轨迹里也据此认来源）。 */
export function scheduledPrompt(name, firedAtIso, prompt) {
  return [
    '【定时任务触发（系统自动发起，非用户实时消息）】',
    `任务名：${name}`,
    `触发时间：${firedAtIso}`,
    '完成后直接给出结果正文（会以卡片推送给用户），不要问确认。',
    '',
    prompt,
  ].join('\n')
}

/**
 * @param {object} deps
 * @param {() => Promise<{ok?:boolean, schedules?:Array}>} deps.fetchDefs 拉控制面定义
 * @param {(appId:string) => object|undefined} deps.getHandle 按 appId 取 app handle
 *   （需含 runScheduledTask/client/health.connected）
 * @param {(client:object, openId:string, card:object) => Promise<any>} deps.sendCard
 *   open_id 直发卡片（bridge 侧包一层 sender.sendCard）
 * @param {string} deps.stateFile 运行状态落盘路径
 * @param {Function} [deps.log]
 * @param {() => number} [deps.now]
 * @param {number} [deps.tickMs]
 */
export function createScheduler({
  fetchDefs,
  getHandle,
  sendCard,
  stateFile,
  log = () => {},
  now = Date.now,
  tickMs = SCHEDULE_TICK_MS,
}) {
  /** state.entries: { "<uid>/<name>": { defHash, lastSlotMs } } */
  let state = { entries: {} }
  let stateLoaded = false
  let timer = null
  let ticking = false
  let running = false
  /** 忙时排队：key 集合，至多一条/任务（Set 天然去重）。 */
  const pending = new Set()
  /** 本 tick 的定义快照（pending drain 时按 key 找回 def）。 */
  let defsByKey = new Map()

  const keyOf = (d) => `${d.uid}/${d.name}`

  async function loadState() {
    if (stateLoaded) return
    try {
      const raw = JSON.parse(await fs.readFile(stateFile, 'utf8'))
      if (raw && typeof raw.entries === 'object') state = { entries: raw.entries }
    } catch {
      /* 首次运行无状态文件 */
    }
    stateLoaded = true
  }

  async function saveState() {
    await fs.mkdir(path.dirname(stateFile), { recursive: true })
    const tmp = `${stateFile}.tmp.${process.pid}`
    await fs.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`)
    await fs.rename(tmp, stateFile)
  }

  /** 一次 reconcile + 触发检查（测试的确定性入口；并发调用只跑一个）。 */
  async function tickOnce() {
    if (ticking) return
    ticking = true
    try {
      await loadState()
      let data
      try {
        data = await fetchDefs()
      } catch (e) {
        log('schedule fetch fail', String(e?.message || e).slice(0, 100))
        return // 拉不到定义就跳过本轮——绝不用猜的定义触发
      }
      const defs = (data?.schedules || []).filter((d) => d && d.uid && d.name)
      defsByKey = new Map(defs.map((d) => [keyOf(d), d]))

      let dirty = false
      // 清理：控制面已删的任务，state 与 pending 一并清（删文件=删任务语义）
      for (const key of Object.keys(state.entries)) {
        if (!defsByKey.has(key)) {
          delete state.entries[key]
          pending.delete(key)
          dirty = true
        }
      }

      for (const def of defs) {
        const key = keyOf(def)
        const slot = latestDailySlot(def.hhmm, now())
        if (slot === null) continue // 定义损坏：跳过（控制面校验过，防御性）
        let entry = state.entries[key]
        // 首见 / defHash 变更 = 新任务实例：no-backfill 基线——已过期的
        // slot 直接标记为已消费，只从未来的触发点开始。
        if (!entry || entry.defHash !== def.defHash) {
          entry = { defHash: def.defHash, lastSlotMs: slot }
          state.entries[key] = entry
          pending.delete(key)
          dirty = true
          continue
        }
        if (def.enabled === false) continue
        if (slot <= entry.lastSlotMs) continue
        // 消费 slot（先记账再派发：派发失败不重试本 slot）
        entry.lastSlotMs = slot
        dirty = true
        pending.add(key) // 至多一条：Set 去重，等待期间新到期只推进不堆积
      }
      if (dirty) await saveState()
      await drainPending()
    } finally {
      ticking = false
    }
  }

  /** 派发队列：全局串行（一次一个）；handle 不在/未连接的任务留队下 tick 再试。 */
  async function drainPending() {
    if (running) return
    for (const key of [...pending]) {
      const def = defsByKey.get(key)
      if (!def || def.enabled === false) {
        pending.delete(key)
        continue
      }
      const h = getHandle(def.appId)
      if ((!h?.runProactiveTask && !h?.runScheduledTask) || !h?.client || h.health?.connected === false) {
        // app 未连接（热重载间隙/掉线）：留在 pending，下 tick 再试——
        // 这不是重触发（slot 已消费），只是同一条 pending 的延迟送达
        continue
      }
      pending.delete(key)
      running = true
      try {
        await fireOne(def, h)
      } finally {
        running = false
      }
    }
  }

  /** 跑一条：真任务链路（runner 级，轨迹/harness 全套生效）→ 结果卡片直发。 */
  async function fireOne(def, h) {
    const firedAt = new Date(now()).toISOString()
    const t0 = now()
    log('schedule fire', `uid=${def.uid}`, def.name, `hhmm=${def.hhmm}`)
    if (h.runProactiveTask) {
      const taskId = `sched-${String(def.uid).slice(0, 32)}-${String(def.defHash || def.name).slice(0, 32)}-${now()}`.slice(0, 128)
      try {
        const result = await h.runProactiveTask({
          prompt: scheduledPrompt(def.name, firedAt, def.prompt),
          receiveId: def.openId,
          receiveIdType: 'open_id',
          title: `⏰ ${def.name}`,
          failureTitle: `⏰ 定时任务「${def.name}」执行失败`,
          source: 'schedule',
          sessionKey: `sched:${def.uid}:${def.name}`,
          taskId,
          requestUuid: taskId,
        })
        log('schedule delivered', `uid=${def.uid}`, def.name, `message_id=${result.messageId || '(missing)'}`)
      } catch (error) {
        log('schedule proactive fail', `uid=${def.uid}`, def.name, String(error?.message || error).slice(0, 100))
      }
      return
    }
    let reply = null
    let err = null
    try {
      reply = await h.runScheduledTask(scheduledPrompt(def.name, firedAt, def.prompt), {
        sessionKey: `sched:${def.uid}:${def.name}`,
        chatId: `sched_${def.name}`,
        historyText: '',
        sessionRuntime: null,
      })
    } catch (e) {
      err = e
    }
    const sec = Math.round((now() - t0) / 1000)
    if (!def.openId) {
      log('schedule no openId, result dropped', `uid=${def.uid}`, def.name)
      return
    }
    try {
      if (err) {
        // 失败也要告知（静默丢任务=吞错变体）；细节留给轨迹/日志
        await sendCard(h.client, def.openId, {
          title: `⏰ 定时任务「${def.name}」执行失败`,
          template: 'red',
          body: `这次没跑成（${String(err?.message || err).slice(0, 120)}）。明天会按时再试；可发「配置」检查任务设置。`,
        })
      } else {
        await sendCard(h.client, def.openId, {
          title: `⏰ ${def.name} · ${sec}s`,
          template: 'blue',
          body: String(reply || '（无输出）'),
        })
      }
      log('schedule delivered', `uid=${def.uid}`, def.name, err ? 'FAIL-CARD' : 'ok')
    } catch (e) {
      log('schedule deliver fail', `uid=${def.uid}`, def.name, String(e?.message || e).slice(0, 100))
    }
  }

  function start() {
    timer = setInterval(() => {
      tickOnce().catch((e) => log('schedule tick error', String(e?.message || e).slice(0, 120)))
    }, tickMs)
    timer.unref?.()
    void tickOnce().catch((e) => log('schedule tick error', String(e?.message || e).slice(0, 120)))
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  return { start, stop, tickOnce, _pending: pending }
}
