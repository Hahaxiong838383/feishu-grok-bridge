/**
 * F3 · 用户定时任务调度器（执行面）。
 *
 * 每日任务保持原有 no-backfill / 单 slot 不重试语义；一次性提醒使用独立的
 * 30 分钟迟到窗口、稳定幂等键与最多三次送达尝试。一次性提醒正文由平台直接
 * 发卡，不临时唤起 LLM，也不允许 shell sleep/nohup 代替持久调度。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

import {
  ONCE_SCHEDULE_LATE_WINDOW_MS,
  ONCE_SCHEDULE_MAX_ATTEMPTS,
  scheduleKey,
  scheduleKind,
} from '../control-plane/lib/schedule-contract.mjs'
import { countDeliverySends } from './schedule-delivery-audit.mjs'
import { presentTaskFailure } from './task-failure.mjs'
import { incompleteDelivery, incompleteStatus } from './incomplete-outcome.mjs'

/** 送达对账延时：任务终态后等这么久再查 audit（发送到落日志有秒级延迟，留足余量）。 */
export const DELIVERY_CHECK_DELAY_MS = 5 * 60_000

/** 默认 tick：60s（分钟级任务精度足够；拉取失败跳过本轮，不用陈旧定义）。 */
export const SCHEDULE_TICK_MS = 60_000
const EGRESS_WAIT_MS = 5 * 60_000

/** 最近一个 <= now 的「每天 hhmm」时刻（本地时区）。 */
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

function onceRetryDelayMs(attempts) {
  return Math.min(60_000, 15_000 * Math.max(1, attempts))
}

export function parseOnceReminderUidAllowlist(value) {
  const entries = String(value || '').split(',').map((item) => item.trim()).filter(Boolean)
  return entries.length ? new Set(entries) : null
}

function deliveryFailure(error) {
  const code = Number(error?.response?.data?.code || error?.code || 0)
  const rawMessage = String(error?.response?.data?.msg || error?.message || error || '')
  if (code === 230013) {
    return {
      permanent: true,
      text: '飞书 230013：发送 Bot 对收件人不可用；请发布应用并把收件人加入可用范围',
    }
  }
  return {
    permanent: false,
    text: `${code ? `飞书 ${code}：` : ''}${rawMessage}`.slice(0, 160),
  }
}

/**
 * @param {object} deps
 * @param {() => Promise<{ok?:boolean, schedules?:Array}>} deps.fetchDefs
 * @param {(appId:string) => object|undefined} deps.getHandle
 * @param {(client:object, receiveId:string, card:object, requestUuid?:string, receiveIdType?:string) => Promise<any>} deps.sendCard
 * @param {(uid:string,id:string,result:object) => Promise<any>} [deps.reportResult]
 */
export function createScheduler({
  fetchDefs,
  getHandle,
  sendCard,
  reportResult = null,
  // 晨报送达 watchdog（2026-09-04 方案 A）：null = 本站未启用 lark-audit，
  // watchdog 整体降级为只记 log 不对账（Mini 当前 H_LARK_AUDIT=0 即此态）。
  deliveryAudit = null,
  notifyOwner = null,
  deliveryCheckDelayMs = DELIVERY_CHECK_DELAY_MS,
  onceEnabled = true,
  onceAllowedUids = null,
  stateFile,
  log = () => {},
  now = Date.now,
  tickMs = SCHEDULE_TICK_MS,
}) {
  const onceUidAllowlist = onceAllowedUids instanceof Set
    ? onceAllowedUids
    : parseOnceReminderUidAllowlist(onceAllowedUids)
  let state = { entries: {} }
  let stateLoaded = false
  let timer = null
  let ticking = false
  let running = false
  const pending = new Set()
  let defsByKey = new Map()

  async function loadState() {
    if (stateLoaded) return
    try {
      const raw = JSON.parse(await fs.readFile(stateFile, 'utf8'))
      if (raw && typeof raw.entries === 'object') state = { entries: raw.entries }
    } catch {
      /* 首次运行无状态文件 */
    }
    stateLoaded = true
    // 重启恢复：上一进程已判定（pendingSince）但没跑完的 daily，重新入队。
    // 进行中被杀（startedAt 也在）的额外告警 owner —— 它可能已经发过半份内容，
    // 重跑存在重复风险，但比「当天静默丢失」好，且低频事件值得让人知道。
    for (const [key, e] of Object.entries(state.entries || {})) {
      if (!e || e.kind !== 'daily' || e.pendingSince === undefined) continue
      pending.add(key)
      if (e.startedAt !== undefined) {
        log('schedule resumed after restart (was running)', key)
        if (notifyOwner) {
          try {
            await Promise.resolve(notifyOwner(`⏰ 定时任务在平台重启时被中断，已恢复处理：${key}`))
          } catch (error) {
            log('schedule resume notify fail', String(error?.message || error).slice(0, 80))
          }
        }
      } else {
        log('schedule resumed after restart (was pending)', key)
      }
    }
  }

  async function saveState() {
    await fs.mkdir(path.dirname(stateFile), { recursive: true })
    const tmp = `${stateFile}.tmp.${process.pid}`
    await fs.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`)
    await fs.rename(tmp, stateFile)
  }

  async function reportOnce(def, result) {
    if (!reportResult || !def.id) return false
    try {
      await reportResult(def.uid, def.id, result)
      return true
    } catch (error) {
      log('once schedule result report fail', `uid=${def.uid}`, def.id, String(error?.message || error).slice(0, 100))
      return false
    }
  }

  async function flushOnceReports() {
    let dirty = false
    for (const [key, def] of defsByKey) {
      if (scheduleKind(def) !== 'once') continue
      const entry = state.entries[key]
      if (!entry || !['delivered', 'failed', 'missed'].includes(entry.status)) continue
      if (entry.reportedStatus === entry.status) continue
      const reported = await reportOnce(def, {
        status: entry.status,
        messageId: entry.messageId || '',
        error: entry.lastError || '',
      })
      if (reported) {
        entry.reportedStatus = entry.status
        dirty = true
      }
    }
    return dirty
  }

  function reconcileDaily(def, key, nowMs) {
    const slot = latestDailySlot(def.hhmm, nowMs)
    if (slot === null) return false
    let entry = state.entries[key]
    if (!entry || entry.defHash !== def.defHash) {
      state.entries[key] = { defHash: def.defHash, lastSlotMs: slot, kind: 'daily' }
      pending.delete(key)
      return true
    }
    if (def.enabled === false || slot <= entry.lastSlotMs) return false
    entry.lastSlotMs = slot
    // 2026-09-05：pending 此前是纯内存 Set。09:00 tick 三个任务一起判定、串行 fire，
    // 第二个跑到一半 bridge 重启 → 第三个随进程消失，state 却已记「今天做过」，
    // 用户当天再也收不到。把「已判定未完成」落盘，重启后 loadState 扫到就重新入队。
    delete entry.startedAt
    entry.pendingSince = nowMs
    pending.add(key)
    return true
  }

  function reconcileOnce(def, key, nowMs) {
    const runAtMs = Date.parse(def.runAt || '')
    if (!Number.isFinite(runAtMs)) return false
    const terminal = ['delivered', 'failed', 'missed', 'cancelled'].includes(def.status)
    let entry = state.entries[key]
    if (!entry || entry.defHash !== def.defHash) {
      entry = {
        defHash: def.defHash,
        kind: 'once',
        status: terminal ? def.status : 'pending',
        attempts: 0,
        nextAttemptMs: runAtMs,
      }
      state.entries[key] = entry
      pending.delete(key)
      if (terminal || def.enabled === false) return true
    }
    if (terminal || def.enabled === false || ['delivered', 'failed', 'missed'].includes(entry.status)) {
      pending.delete(key)
      return false
    }
    if (entry.status === 'firing') entry.status = 'pending'
    if (nowMs > runAtMs + ONCE_SCHEDULE_LATE_WINDOW_MS) {
      entry.status = 'missed'
      entry.lastError = '超过 30 分钟补发窗口'
      pending.delete(key)
      return true
    }
    if (nowMs >= Math.max(runAtMs, Number(entry.nextAttemptMs) || runAtMs)) pending.add(key)
    return false
  }

  async function tickOnce() {
    if (ticking) return
    ticking = true
    try {
      await loadState()
      let data
      try {
        data = await fetchDefs()
      } catch (error) {
        log('schedule fetch fail', String(error?.message || error).slice(0, 100))
        return
      }
      const defs = (data?.schedules || []).filter((def) => {
        if (!def || !def.uid || !def.name) return false
        if (scheduleKind(def) === 'once') {
          return Boolean(onceEnabled && def.id && (!onceUidAllowlist || onceUidAllowlist.has(def.uid)))
        }
        return true
      })
      defsByKey = new Map(defs.map((def) => [scheduleKey(def), def]))

      let dirty = false
      for (const key of Object.keys(state.entries)) {
        if (!defsByKey.has(key)) {
          delete state.entries[key]
          pending.delete(key)
          dirty = true
        }
      }

      const nowMs = now()
      for (const def of defs) {
        const key = scheduleKey(def)
        dirty = (scheduleKind(def) === 'once'
          ? reconcileOnce(def, key, nowMs)
          : reconcileDaily(def, key, nowMs)) || dirty
      }
      if (dirty) await saveState()
      if (await flushOnceReports()) await saveState()
      await drainPending()
      await checkDeliveries()
    } finally {
      ticking = false
    }
  }

  async function drainPending() {
    if (running) return
    for (const key of [...pending]) {
      const def = defsByKey.get(key)
      if (!def || def.enabled === false) {
        pending.delete(key)
        continue
      }
      const h = getHandle(def.appId)
      const supportsDaily = Boolean(h?.runProactiveTask || h?.runScheduledTask)
      const supportsOnce = Boolean(h?.client && sendCard)
      if ((scheduleKind(def) === 'once' ? !supportsOnce : !supportsDaily) || !h?.client || h.health?.connected === false) {
        continue
      }
      // Keep an unstarted daily job in the durable pending queue. A later tick
      // reloads its definition. Never retry a dispatched job or delay direct reminders.
      const entry = state.entries[key]
      if (scheduleKind(def) === 'daily' && entry?.startedAt == null &&
          now() - entry.pendingSince < EGRESS_WAIT_MS && h.egressHealth?.isDown()) {
        continue
      }
      pending.delete(key)
      running = true
      try {
        await fireOne(key, def, h)
      } finally {
        running = false
      }
    }
  }

  async function fireOne(key, def, h) {
    if (scheduleKind(def) === 'once') {
      await fireOnce(key, def, h)
      return
    }
    await fireDaily(key, def, h)
  }

  async function fireOnce(key, def, h) {
    const entry = state.entries[key]
    if (!entry || ['delivered', 'failed', 'missed'].includes(entry.status)) return
    entry.status = 'firing'
    entry.attempts = Number(entry.attempts || 0) + 1
    await saveState()
    const requestUuid = `sched-once-${String(def.id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 36)}`.slice(0, 50)
    log('once schedule fire', `uid=${def.uid}`, def.id, `attempt=${entry.attempts}`)
    const receiveId = def.receiveId || def.openId || ''
    const receiveIdType = def.receiveIdType || 'open_id'
    if (!receiveId) {
      entry.status = 'failed'
      entry.lastError = '提醒缺少飞书收件人标识'
      await saveState()
      if (await reportOnce(def, { status: 'failed', error: entry.lastError })) {
        entry.reportedStatus = 'failed'
        await saveState()
      }
      return
    }
    try {
      const messageId = await sendCard(h.client, receiveId, {
        title: `⏰ ${def.name}`,
        template: 'blue',
        body: String(def.prompt || '提醒时间到了。'),
      }, requestUuid, receiveIdType)
      entry.status = 'delivered'
      entry.messageId = messageId || null
      entry.deliveredAt = new Date(now()).toISOString()
      entry.lastError = null
      await saveState()
      if (await reportOnce(def, { status: 'delivered', messageId: messageId || '' })) {
        entry.reportedStatus = 'delivered'
        await saveState()
      }
      log('once schedule delivered', `uid=${def.uid}`, def.id, `message_id=${messageId || '(missing)'}`)
    } catch (error) {
      const failure = deliveryFailure(error)
      entry.lastError = failure.text
      const runAtMs = Date.parse(def.runAt || '')
      if (!failure.permanent && entry.attempts < ONCE_SCHEDULE_MAX_ATTEMPTS && now() <= runAtMs + ONCE_SCHEDULE_LATE_WINDOW_MS) {
        entry.status = 'pending'
        entry.nextAttemptMs = now() + onceRetryDelayMs(entry.attempts)
        pending.add(key)
      } else {
        entry.status = 'failed'
        if (await reportOnce(def, { status: 'failed', error: entry.lastError })) {
          entry.reportedStatus = 'failed'
        }
      }
      await saveState()
      log('once schedule deliver fail', `uid=${def.uid}`, def.id, entry.lastError)
    }
  }

  /** expectDelivery 任务：终态后把「待对账」写进 entries（tick 扫描，重启天然恢复）。 */
  async function armDeliveryCheck(key, def, t0) {
    if (def.expectDelivery !== true) return
    if (!deliveryAudit || !deliveryAudit.auditDir) {
      log('schedule delivery watchdog skipped (audit off)', `uid=${def.uid}`, def.name)
      return
    }
    const entry = state.entries[key] || (state.entries[key] = { kind: 'daily' })
    const attempt = Number(entry.deliveryCheck?.attempt || 0) + 1
    entry.deliveryCheck = { dueMs: now() + deliveryCheckDelayMs, sinceMs: t0, attempt }
    await saveState()
    log('schedule delivery check armed', `uid=${def.uid}`, def.name, `attempt=${attempt}`)
  }

  /** tick 扫描到期的送达对账。判据=lark-audit 真实发送记录，不信任务自述。 */
  async function checkDeliveries() {
    const nowMs = now()
    for (const [key, entry] of Object.entries(state.entries)) {
      const dc = entry.deliveryCheck
      if (!dc || nowMs < Number(dc.dueMs || 0)) continue
      const def = defsByKey.get(key)
      if (!def || def.enabled === false) {
        delete entry.deliveryCheck
        await saveState()
        continue
      }
      let audit
      try {
        audit = await countDeliverySends({ auditDir: deliveryAudit.auditDir, uid: def.uid, sinceMs: dc.sinceMs })
      } catch (error) {
        log('schedule delivery check error', `uid=${def.uid}`, def.name, String(error?.message || error).slice(0, 100))
        delete entry.deliveryCheck
        await saveState()
        continue
      }
      if (!audit.available) {
        // 「没日志」≠「没发送」——该租户 audit 未生效，降级放行别误报
        log('schedule delivery check degraded (no audit log)', `uid=${def.uid}`, def.name)
        delete entry.deliveryCheck
        await saveState()
        continue
      }
      if (audit.sends > 0) {
        log('schedule delivery confirmed', `uid=${def.uid}`, def.name, `sends=${audit.sends}`)
        delete entry.deliveryCheck
        await saveState()
        continue
      }
      if (Number(dc.attempt) === 1) {
        log('schedule delivery missing, rerun once', `uid=${def.uid}`, def.name)
        const h = getHandle(def.appId)
        if (h?.client && h.health?.connected !== false) {
          await fireOne(key, def, h) // fireDaily 完成后 armDeliveryCheck 会把 attempt 写成 2
        } else {
          delete entry.deliveryCheck
          await saveState()
        }
        continue
      }
      // 补跑过仍零发送：给用户可读说明 + 给 owner 告警，然后收口（明天照常）
      log('schedule delivery failed after rerun', `uid=${def.uid}`, def.name)
      const h = getHandle(def.appId)
      if (h?.client && def.openId) {
        await sendCard(h.client, def.openId, {
          title: `⏰ 「${def.name}」今天没能送达`,
          template: 'orange',
          body: '任务跑了但没有实际发出消息（多为上游模型高峰或半途中断）。已自动重试一次仍未送出，今天先到这里，明天会按时再试；急用可直接对我说「重新生成' + def.name + '」。',
        }).catch((error) => log('schedule delivery notice fail', `uid=${def.uid}`, String(error?.message || error).slice(0, 80)))
      }
      if (notifyOwner) {
        await Promise.resolve(notifyOwner(
          `⚠️ 送达 watchdog：${def.recipientName || def.uid} 的「${def.name}」补跑后仍零发送（audit 对账），已向用户说明。`,
        )).catch((error) => log('schedule owner notice fail', String(error?.message || error).slice(0, 80)))
      }
      delete entry.deliveryCheck
      await saveState()
    }
  }

  async function fireDaily(key, def, h) {
    const entry = state.entries[key]
    if (entry) {
      entry.startedAt ??= now()
      await saveState()
    }
    try {
      await fireDailyInner(key, def, h)
    } finally {
      // 成功 / 失败 / 抛异常都要清：留着 startedAt 会让下次重启误判「被中断」再跑一遍
      const e = state.entries[key]
      if (e && (e.pendingSince !== undefined || e.startedAt !== undefined)) {
        delete e.pendingSince
        delete e.startedAt
        await saveState()
      }
    }
  }

  async function fireDailyInner(key, def, h) {
    const firedAt = new Date(now()).toISOString()
    const t0 = now()
    log('schedule fire', `uid=${def.uid}`, def.name, `hhmm=${def.hhmm}`)
    if (h.runProactiveTask) {
      const taskId = `sched-${String(def.uid).slice(0, 32)}-${String(def.defHash || def.name).slice(0, 32)}-${state.entries[key]?.startedAt ?? t0}`.slice(0, 128)
      try {
        const result = await h.runProactiveTask({
          prompt: scheduledPrompt(def.name, firedAt, def.prompt),
          receiveId: def.openId,
          receiveIdType: 'open_id',
          title: `⏰ ${def.name}`,
          failureTitle: `⏰ 定时任务「${def.name}」执行失败`,
          source: 'schedule',
          seatSchedule: { hash: def.defHash, firedAt, startedAt: state.entries[key]?.startedAt ?? t0, recipient: def.openId },
          sessionKey: `sched:${def.uid}:${def.name}`,
          taskId,
          requestUuid: taskId,
        })
        log('schedule delivered', `uid=${def.uid}`, def.name, `message_id=${result.messageId || '(missing)'}`)
        await armDeliveryCheck(key, def, t0)
      } catch (error) {
        if (incompleteStatus(error) && state.entries[key]?.deliveryCheck) {
          delete state.entries[key].deliveryCheck
          await saveState()
        }
        log('schedule proactive fail', `uid=${def.uid}`, def.name, incompleteStatus(error) || String(error?.message || error).slice(0, 100))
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
    } catch (error) {
      err = error
    }
    const sec = Math.round((now() - t0) / 1000)
    if (!def.openId) {
      log('schedule no openId, result dropped', `uid=${def.uid}`, def.name)
      return
    }
    try {
      const incomplete = incompleteDelivery(err)
      if (incomplete) {
        await sendCard(h.client, def.openId, { ...incomplete.card, title: `⏰ ${def.name} · ${incomplete.card.title}` })
        if (state.entries[key]?.deliveryCheck) {
          delete state.entries[key].deliveryCheck
          await saveState()
        }
      } else if (err) {
        await sendCard(h.client, def.openId, {
          title: `⏰ 定时任务「${def.name}」执行失败`,
          template: 'red',
          // 走与交互路径同一套呈现（task-failure.mjs）：此前这里把**原始错误前
          // 120 字**直接塞给用户，网络断流那类会显示成
          // `这次没跑成（grok exit 1: Memory flush started.\nMemory flush
          //  skipped: flush model call failed: request error: error sending r）`
          // ——技术噪声还截在半句话上。两条路径共用一套，改一处两边都对。
          body: `${presentTaskFailure(String(err?.message || err)).body}\n\n明天会按时再试；可发「配置」检查任务设置。`,
        })
      } else {
        await sendCard(h.client, def.openId, {
          title: `⏰ ${def.name} · ${sec}s`,
          template: 'blue',
          body: String(reply || '（无输出）'),
        })
      }
      log('schedule delivered', `uid=${def.uid}`, def.name, err ? 'FAIL-CARD' : 'ok')
      if (!err) await armDeliveryCheck(key, def, t0)
    } catch (error) {
      log('schedule deliver fail', `uid=${def.uid}`, def.name, String(error?.message || error).slice(0, 100))
    }
  }

  function start() {
    timer = setInterval(() => {
      tickOnce().catch((error) => log('schedule tick error', String(error?.message || error).slice(0, 120)))
    }, tickMs)
    timer.unref?.()
    void tickOnce().catch((error) => log('schedule tick error', String(error?.message || error).slice(0, 120)))
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  return { start, stop, tickOnce, _pending: pending }
}
