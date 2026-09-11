import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { atomicWriteJson, withFileMutationQueue } from './file-mutation-queue.mjs'

const ACTIONS = new Set(['probe', 'rerun', 'complete', 'cancel'])
const MAX_ORPHANS = 200
const MAX_PENDING = 50
const MAX_AUDIT = 200
const SAFE_SITE = /^[A-Za-z0-9._-]{1,64}$/

function cap(value, max = 128) {
  return value == null ? null : String(value).slice(0, max)
}

function safeNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : 0
}

function safeSummary(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .replace(/https?:\/\/\S+/gi, '[URL已脱敏]')
    // key=value / key: value —— 值可能带 Bearer/Basic 认证前缀，必须连前缀带值一起吃掉。
    // ⚠️ 旧式 `authorization\s*[:=]\s*\S+` 把 "Bearer" 这个词当成值吃掉，真 token 原样
    //    留在摘要里（2026-08-04 对抗探针实测），而这正是 HTTP 凭据最标准的写法。
    .replace(
      /\b(?:bearer|token|secret|authorization|cookie|api[_-]?key|app[_-]?secret|access[_-]?token|refresh[_-]?token|client[_-]?secret|user[_-]?code|flow[_-]?id|signature)\s*[:=]\s*(?:(?:bearer|basic)\s+)?\S+/gi,
      (match) => `${match.split(/[:=]/, 1)[0].trim()}=[已脱敏]`,
    )
    // 裸 Bearer/Basic 凭据（前面没有 Authorization 键名）
    .replace(/\b(?:bearer|basic)\s+\S+/gi, '[凭据已脱敏]')
    // OAuth 授权参数：只认 `=` 形式，避免把「错误 code: 500」这类正常描述误伤
    .replace(/\b(?:code|state|nonce)\s*=\s*\S+/gi, (match) => `${match.split('=', 1)[0].trim()}=[已脱敏]`)
    .trim()
    .slice(0, 180)
}

function safeSite(value) {
  const site = String(value || '').trim()
  return SAFE_SITE.test(site) ? site : 'legacy'
}

function sanitizeOrphan(item = {}, site = 'legacy') {
  const orphanId = cap(item.orphanId, 64)
  if (!orphanId || !/^[a-f0-9-]{12,64}$/i.test(orphanId)) return null
  return {
    orphanId,
    site: safeSite(site),
    kind: cap(item.kind, 32) || 'compute',
    engine: cap(item.engine, 32) || 'unknown',
    status: cap(item.status, 32) || 'orphaned',
    appRef: cap(item.appRef, 24),
    taskRef: cap(item.taskRef, 24),
    userName: cap(item.userName, 80) || '未知用户',
    botName: cap(item.botName, 80) || '未知 Bot',
    taskSummary: safeSummary(item.taskSummary) || '无法获取原任务描述',
    taskAt: cap(item.taskAt, 40),
    detectedAt: cap(item.detectedAt, 40),
    ageMs: safeNumber(item.ageMs),
    replayAvailable: Boolean(item.replayAvailable),
    // live: true=worker 侧仍在跑 / false=已不在跑 / null=执行面没给（旧版本，按未知处理）
    live: item.live === true ? true : item.live === false ? false : null,
    probe: item.probe && typeof item.probe === 'object'
      ? {
          state: cap(item.probe.state, 32),
          checkedAt: cap(item.probe.checkedAt, 40),
          workerConnected: Boolean(item.probe.workerConnected),
          deliveryPending: Boolean(item.probe.deliveryPending),
        }
      : null,
  }
}

function sanitizeSqliteOps(value = {}) {
  return {
    checkedAt: cap(value.checkedAt, 40),
    integrity: cap(value.integrity, 32) || 'unknown',
    backupAt: cap(value.backupAt, 40),
    restoreDrillAt: cap(value.restoreDrillAt, 40),
    checkpointAt: cap(value.checkpointAt, 40),
    databaseBytes: safeNumber(value.databaseBytes),
    walBytes: safeNumber(value.walBytes),
    events: safeNumber(value.events),
    alert: Boolean(value.alert),
    alertReason: cap(value.alertReason, 160),
  }
}

function sanitizeReport(report = {}, site = 'legacy') {
  const normalizedSite = safeSite(site)
  const orphans = Array.isArray(report.orphans)
    ? report.orphans.slice(0, MAX_ORPHANS).map((item) => sanitizeOrphan(item, normalizedSite)).filter(Boolean)
    : []
  return {
    generatedAt: cap(report.generatedAt, 40) || new Date().toISOString(),
    workerConnected: Boolean(report.workerConnected),
    scheduler: report.scheduler && typeof report.scheduler === 'object'
      ? {
          policy: cap(report.scheduler.policy, 40),
          active: safeNumber(report.scheduler.active),
          waiting: safeNumber(report.scheduler.waiting),
          oldestWaitMs: safeNumber(report.scheduler.oldestWaitMs),
          averageWaitMs: safeNumber(report.scheduler.averageWaitMs),
        }
      : null,
    summary: {
      total: orphans.length,
      replayable: orphans.filter((item) => item.replayAvailable).length,
      compute: orphans.filter((item) => item.kind === 'compute').length,
      followUp: orphans.filter((item) => item.kind === 'follow_up').length,
      rpc: orphans.filter((item) => item.kind === 'rpc').length,
      // 2026-09-11：summary 是这里按已清洗的条目重算的，不是原样收下执行面的——
      // 新增字段必须在**两处**（sanitizeReport 与 aggregateReports）都补，
      // 漏一处的表现是统计条恒显示 0，而逐条徽标却是对的，看不出哪边错。
      live: orphans.filter((item) => item.live === true).length,
      liveUnknown: orphans.filter((item) => item.live === null).length,
    },
    orphans,
    sqliteOps: sanitizeSqliteOps(report.sqliteOps),
  }
}

function aggregateReports(reports = {}) {
  const entries = Object.entries(reports).sort(([left], [right]) => left.localeCompare(right))
  const orphans = entries.flatMap(([, report]) => report.orphans || []).slice(0, MAX_ORPHANS)
  const schedulerReports = entries.map(([, report]) => report.scheduler).filter(Boolean)
  const generatedAt = entries
    .map(([, report]) => report.generatedAt)
    .filter(Boolean)
    .sort()
    .at(-1) || new Date().toISOString()
  const primary = reports.dev198 || entries[0]?.[1] || sanitizeReport({})
  return {
    generatedAt,
    workerConnected: entries.length > 0 && entries.every(([, report]) => report.workerConnected),
    scheduler: schedulerReports.length
      ? {
          policy: [...new Set(schedulerReports.map((item) => item.policy).filter(Boolean))].join('+').slice(0, 40),
          active: schedulerReports.reduce((sum, item) => sum + safeNumber(item.active), 0),
          waiting: schedulerReports.reduce((sum, item) => sum + safeNumber(item.waiting), 0),
          oldestWaitMs: schedulerReports.reduce((max, item) => Math.max(max, safeNumber(item.oldestWaitMs)), 0),
          averageWaitMs: schedulerReports.length
            ? Math.round(schedulerReports.reduce((sum, item) => sum + safeNumber(item.averageWaitMs), 0) / schedulerReports.length)
            : 0,
        }
      : null,
    summary: {
      total: orphans.length,
      replayable: orphans.filter((item) => item.replayAvailable).length,
      compute: orphans.filter((item) => item.kind === 'compute').length,
      followUp: orphans.filter((item) => item.kind === 'follow_up').length,
      rpc: orphans.filter((item) => item.kind === 'rpc').length,
      // 2026-09-11：summary 是这里按已清洗的条目重算的，不是原样收下执行面的——
      // 新增字段必须在**两处**（sanitizeReport 与 aggregateReports）都补，
      // 漏一处的表现是统计条恒显示 0，而逐条徽标却是对的，看不出哪边错。
      live: orphans.filter((item) => item.live === true).length,
      liveUnknown: orphans.filter((item) => item.live === null).length,
    },
    orphans,
    sqliteOps: primary.sqliteOps,
  }
}

export function createOrphanRecoveryStore(dir, { log = () => {} } = {}) {
  const file = path.join(dir, 'state.v1.json')
  const ready = fs.mkdir(dir, { recursive: true, mode: 0o700 })

  async function readState() {
    await ready
    try {
      const state = JSON.parse(await fs.readFile(file, 'utf8'))
      const rawReports = state.reports && typeof state.reports === 'object'
        ? state.reports
        : state.report && typeof state.report === 'object'
          ? { legacy: state.report }
          : {}
      const reports = {}
      for (const [site, report] of Object.entries(rawReports)) {
        const normalizedSite = safeSite(site)
        reports[normalizedSite] = sanitizeReport(report, normalizedSite)
      }
      const pending = (Array.isArray(state.pending) ? state.pending : []).map((op) => {
        const matches = Object.entries(reports).filter(([, report]) =>
          report.orphans.some((item) => item.orphanId === op.orphanId))
        return {
          ...op,
          site: safeSite(op.site || (matches.length === 1 ? matches[0][0] : 'legacy')),
        }
      })
      return {
        reports,
        pending,
        audit: Array.isArray(state.audit) ? state.audit : [],
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') log('orphan recovery store read fail', String(error?.message || error).slice(0, 120))
      return { reports: {}, pending: [], audit: [] }
    }
  }

  async function writeState(state) {
    await ready
    await atomicWriteJson(file, state, { mode: 0o600 })
  }

  async function mutate(fn) {
    return withFileMutationQueue(file, async () => {
      const state = await readState()
      const result = await fn(state)
      await writeState(state)
      return result
    })
  }

  async function saveReport(site, report) {
    if (report === undefined && site && typeof site === 'object') {
      report = site
      site = 'legacy'
    }
    const normalizedSite = safeSite(site)
    return mutate((state) => {
      state.reports[normalizedSite] = sanitizeReport(report, normalizedSite)
      if (normalizedSite !== 'legacy') delete state.reports.legacy
      return state.reports[normalizedSite]
    })
  }

  async function enqueue(orphanId, action, { confirm = '' } = {}) {
    const normalizedAction = cap(action, 24)
    if (!ACTIONS.has(normalizedAction)) return { ok: false, error: '不支持的恢复动作' }
    if (normalizedAction === 'rerun' && confirm !== 'RERUN') {
      return { ok: false, error: '重新执行需要二次确认' }
    }
    return mutate((state) => {
      const matches = Object.entries(state.reports).flatMap(([site, report]) =>
        report.orphans.filter((item) => item.orphanId === orphanId).map((orphan) => ({ site, orphan })))
      if (matches.length === 0) return { ok: false, error: '恢复项已消失，请刷新' }
      if (matches.length > 1) return { ok: false, error: '恢复项跨站点冲突，请先刷新并人工处理' }
      const [{ site, orphan }] = matches
      if (normalizedAction === 'rerun' && !orphan.replayAvailable) {
        return { ok: false, error: '该恢复项没有可安全重放的任务胶囊' }
      }
      // 2026-09-11：列表里混着「正在跑的任务」，点重跑＝同一件事跑两遍（实撞）。
      // 只灰按钮不够——页面快照会过期，这里按入队时刻的执行面上报再判一次。
      if (normalizedAction === 'rerun' && orphan.live === true) {
        return { ok: false, error: '该任务仍在执行中，不能重跑；如果确实要中止请先「取消」' }
      }
      if (state.pending.length >= MAX_PENDING) return { ok: false, error: '待执行恢复操作过多' }
      const duplicate = state.pending.find((item) => item.orphanId === orphanId && item.action === normalizedAction)
      if (duplicate) return { ok: true, opId: duplicate.opId, duplicate: true }
      const op = {
        opId: crypto.randomUUID(),
        orphanId,
        site,
        action: normalizedAction,
        requestedAt: new Date().toISOString(),
      }
      state.pending.push(op)
      return { ok: true, opId: op.opId }
    })
  }

  async function pendingOps(site = '') {
    const normalizedSite = site ? safeSite(site) : ''
    const pending = (await readState()).pending
    return pending.filter((item) => !normalizedSite || item.site === normalizedSite).slice(0, MAX_PENDING)
  }

  async function applyResults(site, results) {
    if (Array.isArray(site) && results === undefined) {
      results = site
      site = ''
    }
    const normalizedSite = site ? safeSite(site) : ''
    results = Array.isArray(results) ? results : []
    return mutate((state) => {
      const byId = new Map(results.map((result) => [String(result.opId || ''), result]))
      const nextPending = []
      let applied = 0
      for (const op of state.pending) {
        if (normalizedSite && op.site !== normalizedSite) {
          nextPending.push(op)
          continue
        }
        const result = byId.get(op.opId)
        if (!result) {
          nextPending.push(op)
          continue
        }
        applied += 1
        const entry = {
          ...op,
          ok: Boolean(result.ok),
          code: cap(result.code, 64),
          message: cap(result.message, 240),
          completedAt: new Date().toISOString(),
        }
        state.audit.unshift(entry)
        const orphan = state.reports[op.site]?.orphans.find((item) => item.orphanId === op.orphanId)
        if (orphan && op.action === 'probe' && result.probe) {
          orphan.probe = sanitizeOrphan({ orphanId: orphan.orphanId, site: op.site, probe: result.probe }, op.site)?.probe || null
        }
        if (orphan && result.ok && ['rerun', 'complete', 'cancel'].includes(op.action)) orphan.status = `operator_${op.action}`
      }
      state.pending = nextPending
      state.audit = state.audit.slice(0, MAX_AUDIT)
      return { applied, pending: nextPending.length }
    })
  }

  async function view() {
    const state = await readState()
    return {
      report: aggregateReports(state.reports),
      sites: Object.fromEntries(Object.entries(state.reports).map(([site, report]) => [site, {
        generatedAt: report.generatedAt,
        workerConnected: report.workerConnected,
        summary: report.summary,
      }])),
      pending: state.pending,
      audit: state.audit.slice(0, 50),
    }
  }

  return { saveReport, enqueue, pendingOps, applyResults, view }
}
