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

/** 默认 tick：60s（分钟级任务精度足够；拉取失败跳过本轮，不用陈旧定义）。 */
export const SCHEDULE_TICK_MS = 60_000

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
    await fireDaily(def, h)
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

  async function fireDaily(def, h) {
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
    } catch (error) {
      err = error
    }
    const sec = Math.round((now() - t0) / 1000)
    if (!def.openId) {
      log('schedule no openId, result dropped', `uid=${def.uid}`, def.name)
      return
    }
    try {
      if (err) {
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
