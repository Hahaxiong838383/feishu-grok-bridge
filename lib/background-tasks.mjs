/**
 * F5 · 长任务后台句柄注册表（2026-07-27，penguin §7「两阶段 yield」落地）。
 *
 * ## 它管什么
 *
 * 任务在 yield 窗口内没跑完 → bridge 把它「转后台」：队列链条释放（后续消息
 * 不再排队干等），任务本体继续跑，交付代码原样走完（完成/失败卡照推）。
 * 本注册表只管四件事：**发句柄、接管 child、答「进度」、按句柄停**。
 *
 * ## 纪律（penguin 原文，红线）
 *
 * **轮询/新消息绝不杀后台任务。** list/get 是纯读；唯一的杀伤面是
 * stopByHandle —— 用户指名道姓才停。
 *
 * ## 落盘与重启诚实
 *
 * 事件流追加到 `<userRoot>/tasks-bg.jsonl`（用户树隐私域，与 traces 同域，
 * 不进 git 不出境；只记 prompt 前 120 字预览）。bridge 重启会杀掉 child——
 * 启动时 recoverOrphans() 会回放最近结束记录，并找出「register 了没 end」的
 * 任务补记 orphaned、交给调用方推「已中断」卡。**不静默吞**：用户等着的
 * 任务没了必须说；已结束历史也不能因为 Bridge 重启就从任务面板消失。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { incompleteLabel } from './incomplete-outcome.mjs'

const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
/** 「最近完成」在内存里保留的条数（进度卡显示用） */
const RECENT_KEEP = 8

export function createBackgroundRegistry({ usersRoot = USERS_ROOT, log = () => {} } = {}) {
  /** @type {Map<string, any>} handle → 任务记录 */
  const tasks = new Map()

  const fileOf = (uid) => path.join(usersRoot, uid, 'tasks-bg.jsonl')

  function newHandle() {
    // 4 位 hex 够用（同进程同时在跑的后台任务是个位数）；撞了就重摇
    for (let i = 0; i < 32; i += 1) {
      const h = crypto.randomBytes(2).toString('hex')
      if (!tasks.has(h)) return h
    }
    return crypto.randomBytes(4).toString('hex')
  }

  /** 追加持久化事件；uid 缺失（owner 试验开启时）只留内存态。失败不阻断。 */
  async function persist(uid, ev) {
    if (!uid) return
    try {
      await fs.appendFile(fileOf(uid), `${JSON.stringify(ev)}\n`)
    } catch (err) {
      log('bg persist fail', uid, String(err?.message || err).slice(0, 100))
    }
  }

  /**
   * 注册一个转后台的任务，返回句柄。
   * prompt 只留 120 字预览 —— 进度卡与落盘都用它，全文在 F1 轨迹里。
   */
  async function register({ uid = '', chatId, sessionKey = '', prompt = '', taskId = '' }) {
    const handle = newHandle()
    const rec = {
      handle,
      uid,
      chatId,
      sessionKey,
      taskId: String(taskId || '').slice(0, 128) || null,
      promptPreview: String(prompt).slice(0, 120),
      startedAt: Date.now(),
      status: 'running',
      children: new Set(),
      endedAt: null,
    }
    tasks.set(handle, rec)
    await persist(uid, {
      type: 'bg_register',
      handle,
      ts: new Date().toISOString(),
      chatId,
      sessionKey,
      taskId: rec.taskId,
      promptPreview: rec.promptPreview,
    })
    return handle
  }

  /** 接管 child 进程引用（sessionRuntime.detachChildren 移交过来的）。 */
  function attachChildren(handle, children = []) {
    const rec = tasks.get(handle)
    if (!rec) return false
    for (const c of children) rec.children.add(c)
    return true
  }

  /**
   * F5.3 · 追加单个 child——续跑轮（runner 超时接力）新 spawn 的进程必须挂进
   * 同一后台句柄，否则「停止 #句柄」只能打死已死的第一轮 child。句柄已结束/
   * 不存在时返回 false（调用方回落 sessionRuntime 注册）。
   */
  function attachChild(handle, child) {
    const rec = tasks.get(handle)
    if (!rec || rec.status !== 'running') return false
    rec.children.add(child)
    return true
  }

  /**
   * F5.1 · 记录任务结果摘要（「召回」按钮的数据源：重推结果卡用）。
   * digest 截 3000 字；落盘进用户树 jsonl（隐私域，chat/traces 本就有全文）。
   */
  function recordResult(handle, { ok = true, sec = null, reply = '', status = '' } = {}) {
    const rec = tasks.get(handle)
    if (!rec) return false
    rec.result = {
      ok: incompleteLabel(status) ? false : !!ok,
      ...(incompleteLabel(status) ? { status } : {}),
      sec: Number.isFinite(sec) ? sec : null,
      digest: String(reply || '').slice(0, 3000),
    }
    if (rec.status === 'ended' && rec.result.status) rec.status = rec.result.status
    void persist(rec.uid, {
      type: 'bg_result',
      handle,
      ts: new Date().toISOString(),
      ok: rec.result.ok,
      status: rec.result.status,
      sec: rec.result.sec,
      digest: rec.result.digest.slice(0, 2000),
    })
    return true
  }

  /** 任务自然结束（成败见结果卡/轨迹；注册表只记「不再占用」）。幂等。 */
  async function end(handle) {
    const rec = tasks.get(handle)
    if (!rec || rec.status !== 'running') return false
    rec.status = rec.result?.status || 'ended'
    rec.endedAt = Date.now()
    rec.children.clear()
    trimRecent(rec.chatId)
    await persist(rec.uid, { type: 'bg_end', handle, ts: new Date().toISOString(), status: rec.status })
    return true
  }

  /**
   * 按句柄停止。child 级标记（`hStopRequested`）——runner 的 close 判定认它，
   * 停止路径会走既有「⏹ 已停止」交付；SIGTERM → 2s 宽限 → SIGKILL 与
   * sessionRuntime.stop 同款分级。
   */
  async function stopByHandle(handle) {
    const rec = tasks.get(handle)
    if (!rec) return { ok: false, reason: 'not_found' }
    if (rec.status !== 'running') return { ok: false, reason: rec.status }
    rec.status = 'stopped'
    rec.endedAt = Date.now()
    let killed = 0
    for (const child of [...rec.children]) {
      killed += 1
      child.hStopRequested = true
      try {
        child.kill('SIGTERM')
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
      }, 2000)
    }
    rec.children.clear()
    trimRecent(rec.chatId)
    await persist(rec.uid, { type: 'bg_end', handle, ts: new Date().toISOString(), status: 'stopped' })
    return { ok: true, killed }
  }

  /** 该聊天的后台任务视图：在跑 + 最近结束（进度卡数据源，纯读）。 */
  function listByChat(chatId) {
    const running = []
    const recent = []
    for (const rec of tasks.values()) {
      if (rec.chatId !== chatId) continue
      if (rec.status === 'running') running.push(rec)
      else recent.push(rec)
    }
    running.sort((a, b) => a.startedAt - b.startedAt)
    recent.sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0))
    return { running, recent: recent.slice(0, RECENT_KEEP) }
  }

  function get(handle) {
    return tasks.get(handle) || null
  }

  /** 内存态瘦身：每个 chat 只留最近 RECENT_KEEP 条已结束记录。 */
  function trimRecent(chatId) {
    const ended = [...tasks.values()]
      .filter((r) => r.chatId === chatId && r.status !== 'running')
      .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0))
    for (const r of ended.slice(RECENT_KEEP)) tasks.delete(r.handle)
  }

  function restoredHandle(uid, originalHandle) {
    const current = tasks.get(originalHandle)
    if (!current) return originalHandle
    if (current.uid === uid && current.originalHandle === originalHandle) return originalHandle
    const suffix = crypto.createHash('sha256').update(String(uid)).digest('hex').slice(0, 4)
    let candidate = `${originalHandle}-${suffix}`
    const restored = tasks.get(candidate)
    if (restored?.uid === uid && restored.originalHandle === originalHandle) return candidate
    let n = 2
    while (tasks.has(candidate)) candidate = `${originalHandle}-${suffix}-${n++}`
    return candidate
  }

  function restoreRecent(uid, records) {
    for (const rec of records.values()) {
      if (rec.status === 'running' || !rec.chatId) continue
      const handle = restoredHandle(uid, rec.originalHandle)
      const current = tasks.get(handle)
      if (current?.uid === uid && current.originalHandle === rec.originalHandle) continue
      tasks.set(handle, { ...rec, handle, uid, children: new Set() })
      trimRecent(rec.chatId)
    }
  }

  /**
   * 启动恢复：先回放最近结束任务供「任务历史」展示，再找出上一个进程
   * 「register 了没 end」的任务（child 已随重启死掉），补记 orphaned 并返回
   * 给调用方推「已中断」卡。幂等——补记之后再扫不会重报。
   */
  async function recoverOrphans(uid) {
    if (!uid) return []
    let text
    try {
      text = await fs.readFile(fileOf(uid), 'utf8')
    } catch {
      return []
    }
    const records = new Map()
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let ev
      try {
        ev = JSON.parse(line)
      } catch {
        continue
      }
      if (ev.type === 'bg_register') {
        records.set(ev.handle, {
          handle: ev.handle,
          originalHandle: ev.handle,
          uid,
          chatId: ev.chatId,
          sessionKey: ev.sessionKey || '',
          taskId: ev.taskId || null,
          promptPreview: ev.promptPreview || '',
          startedAt: Date.parse(ev.ts) || Date.now(),
          status: 'running',
          endedAt: null,
        })
      } else if (ev.type === 'bg_result') {
        const rec = records.get(ev.handle)
        if (rec) {
          if (incompleteLabel(ev.status)) rec.status = ev.status
          rec.result = {
            ...(incompleteLabel(ev.status) ? { status: ev.status } : {}),
            ok: ev.ok !== false,
            sec: Number.isFinite(ev.sec) ? ev.sec : null,
            digest: String(ev.digest || '').slice(0, 3000),
          }
        }
      } else if (ev.type === 'bg_end') {
        const rec = records.get(ev.handle)
        if (rec) {
          rec.status = ev.status || 'ended'
          rec.endedAt = Date.parse(ev.ts) || Date.now()
        }
      }
    }
    const orphans = [...records.values()].filter((rec) => rec.status === 'running')
    for (const rec of orphans) {
      await persist(uid, {
        type: 'bg_end',
        handle: rec.originalHandle,
        ts: new Date().toISOString(),
        status: 'orphaned',
      })
      rec.status = 'orphaned'
      rec.endedAt = Date.now()
      log('bg orphaned', uid, rec.originalHandle)
    }
    restoreRecent(uid, records)
    return orphans
  }

  return { register, attachChildren, attachChild, recordResult, end, stopByHandle, listByChat, get, recoverOrphans }
}

/** 进度/卡片共用：把毫秒时长排成人话。 */
export function fmtElapsed(ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return `${m} 分${s % 60 ? ` ${s % 60}s` : ''}`
}
