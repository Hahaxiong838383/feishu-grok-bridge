import { larkPermissionFields } from './tenant-lark-permission.mjs'
import crypto from 'node:crypto'
import { incompleteFields } from './incomplete-outcome.mjs'
// H-HINTS（2026-07-31）：任务级平台要求注入。放在 adapter 是因为
// grok/kimi/omp 三条腿都经过这里，owner 与所有租户一并覆盖，不需要按引擎补。
import { applyTaskHints } from './task-hints.mjs'
import { createAuthSignalWatcher } from './auth-signal.mjs'

export const RUNNER_ADAPTER_VERSION = 1

function engineCapabilities(engine) {
  if (engine === 'grok') {
    return { resume: true, cancel: true, progress: true, usage: true, sessionMode: 'sticky' }
  }
  if (engine === 'kimi' || engine === 'antigravity') {
    return { resume: true, cancel: true, progress: true, usage: engine !== 'antigravity', sessionMode: 'managed' }
  }
  return { resume: false, cancel: true, progress: false, usage: true, sessionMode: 'stateless' }
}

export function normalizeRunnerError(err, engine = 'unknown') {
  const message = String(err?.message || err || 'runner failed').slice(0, 1200)
  return {
    engine,
    message,
    code: err?.code ? String(err.code).slice(0, 80) : null,
    exitCode: Number.isFinite(Number(err?.exitCode)) ? Number(err.exitCode) : null,
    timeout: Boolean(err?.isTimeout || /timeout/i.test(message)),
    stopped: /stopped by user/i.test(message),
    retryable: Boolean(err?.retryable || err?.isTimeout),
    partialText: String(err?.partialOutput || '').slice(0, 12000),
    ...incompleteFields(err),
    ...larkPermissionFields(err),
  }
}

function normalizeResult(raw, engine, taskId, startedAt, endedAt) {
  const objectResult = raw && typeof raw === 'object' && !Array.isArray(raw)
  const text = objectResult ? String(raw.text ?? raw.reply ?? '') : String(raw ?? '')
  return {
    taskId,
    engine,
    text,
    usage: objectResult && raw.usage && typeof raw.usage === 'object' ? raw.usage : null,
    session: objectResult && raw.session && typeof raw.session === 'object' ? raw.session : null,
    meta: objectResult && raw.meta && typeof raw.meta === 'object' ? raw.meta : {},
    startedAt,
    endedAt,
    durationMs: endedAt - startedAt,
  }
}

export function createRunnerAdapter({
  engine = 'grok',
  runner,
  sandbox = null,
  sessionRuntime = null,
  log = () => {},
  terminalTtlMs = 6 * 60 * 60_000,
  maxTerminal = 256,
} = {}) {
  const runLegacy = runner?.runGrok || runner?.run
  if (typeof runLegacy !== 'function') throw new Error('RunnerAdapter requires runner.runGrok or runner.run')
  const tasks = new Map()
  const capabilities = engineCapabilities(engine)

  function compactTasks() {
    const cutoff = Date.now() - Math.max(60_000, Number(terminalTtlMs) || 0)
    const terminal = [...tasks.values()]
      .filter((state) => !['running', 'cancelling'].includes(state.status))
      .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0))
    for (const state of terminal) {
      if ((state.endedAt || 0) < cutoff) tasks.delete(state.taskId)
    }
    for (const state of terminal.slice(Math.max(1, Number(maxTerminal) || 1))) {
      tasks.delete(state.taskId)
    }
  }

  async function run(request = {}) {
    compactTasks()
    const rawPrompt = String(request.prompt || '')
    // 平台要求注入：只**追加信息**，不改用户原文、不拦任何动作。
    // 背景见 task-hints.mjs —— 已知「prompt 带要求就写得对」，所以由平台每次补上，
    // 而不是指望 Bot 从 skill / 托管块里自己记起来。
    const { prompt, hints: appliedHints } = applyTaskHints(rawPrompt, process.env, engine)
    const options = request.options && typeof request.options === 'object' ? { ...request.options } : {}
    const taskId = String(request.taskId || options.runnerTaskId || crypto.randomUUID()).slice(0, 128)
    const startedAt = Date.now()
    const state = {
      taskId,
      engine,
      status: 'running',
      intent: request.intent === 'resume' ? 'resume' : 'run',
      sessionKey: options.sessionKey || null,
      hints: appliedHints,
      progressText: '',
      progressAt: null,
      usage: null,
      session: null,
      startedAt,
      endedAt: null,
      error: null,
    }
    tasks.set(taskId, state)
    const originalProgress = options.onProgress
    options.onProgress = (text) => {
      state.progressText = String(text || '').slice(-12000)
      state.progressAt = Date.now()
      try {
        originalProgress?.(text)
      } catch {
        // Runner progress is observational and must not fail execution.
      }
    }
    // 授权墙信号通道（方案 2′）：grok 的 stdout 只有最终回复、**没有工具输出**
    // （真机实测），所以检测器只能看见 agent 复述的东西。这里另开一条不经过 agent
    // 的通道——盯自己租户的 lark-cli 审计日志，wrapper 拦下 auth login 时会写
    // authreq= 记录，看到就直接走发卡路径。审计没开则本通道自然失效（退回旧路）。
    let authorizationPending = false
    if (engine === 'grok') options.authorizationPending = () => authorizationPending
    const authWatcher =
      engine === 'antigravity' || String(process.env.H_AUTH_SIGNAL || '') === '0' || !sandbox?.larkAuditLogHost
        ? null
        : createAuthSignalWatcher({
            logPath: sandbox.larkAuditLogHost,
            log,
            onSignal: (plan) => {
              const notify = options.onUserActionRequired
              if (typeof notify !== 'function') return
              authorizationPending = true
              // 与真实消息路径同构：kind 决定 bridge 走 broker 起流发卡；
              // url 留空是对的——bridge 对 feishu_cli_auth 显式忽略 request.url，
              // 实际发卡用 broker 自己那条 flow.url。
              return notify({
                kind: 'feishu_cli_auth',
                url: '',
                source: 'audit-log',
                authPlan: plan,
                message: '任务需要你完成飞书授权，完成后会自动继续。',
              })
            },
          })
    try {
      await authWatcher?.start()
      const raw = await runLegacy(prompt, options)
      const result = normalizeResult(raw, engine, taskId, startedAt, Date.now())
      state.status = 'completed'
      state.endedAt = result.endedAt
      state.usage = result.usage
      state.session = result.session
      state.progressText = result.text.slice(-12000)
      authWatcher?.stop()
      return result
    } catch (err) {
      authWatcher?.stop()
      const normalized = normalizeRunnerError(err, engine)
      state.status = normalized.status || (normalized.stopped ? 'cancelled' : 'failed')
      state.endedAt = Date.now()
      state.error = normalized
      const wrapped = new Error(normalized.message, { cause: err })
      Object.assign(wrapped, normalized, {
        partialOutput: normalized.partialText,
        isTimeout: normalized.timeout,
      })
      throw wrapped
    }
  }

  function runText(prompt, options = {}) {
    return run({ taskId: options.runnerTaskId, prompt, options, intent: 'run' }).then((result) => result.text)
  }

  function resume(request = {}) {
    return run({ ...request, intent: 'resume' })
  }

  function cancel({ taskId = '', sessionKey = '' } = {}) {
    const state = taskId ? tasks.get(taskId) : null
    const key = sessionKey || state?.sessionKey || ''
    if (!key || typeof sessionRuntime?.stop !== 'function') {
      return { ok: false, taskId: taskId || null, sessionKey: key || null, reason: 'not_cancellable' }
    }
    const killed = sessionRuntime.stop(key)
    if (state && state.status === 'running') state.status = 'cancelling'
    return { ok: Boolean(killed), taskId: taskId || null, sessionKey: key, reason: killed ? null : 'not_running' }
  }

  function progress(taskId) {
    const state = tasks.get(taskId)
    if (!state) return null
    return {
      taskId: state.taskId,
      engine: state.engine,
      status: state.status,
      text: state.progressText,
      updatedAt: state.progressAt,
      startedAt: state.startedAt,
      endedAt: state.endedAt,
    }
  }

  function usage(taskId) {
    return tasks.get(taskId)?.usage || null
  }

  function session(taskId) {
    const state = tasks.get(taskId)
    if (!state) return null
    return {
      taskId,
      sessionKey: state.sessionKey,
      mode: capabilities.sessionMode,
      details: state.session,
    }
  }

  function lifecycle(taskId) {
    const state = tasks.get(taskId)
    return state ? { ...state, progressText: undefined } : null
  }

  function active(sessionKey = '') {
    return [...tasks.values()]
      .filter((state) => ['running', 'cancelling'].includes(state.status))
      .filter((state) => !sessionKey || state.sessionKey === sessionKey)
      .sort((a, b) => b.startedAt - a.startedAt)[0] || null
  }

  function snapshot() {
    const counts = { running: 0, cancelling: 0, completed: 0, failed: 0, cancelled: 0, partial: 0, awaiting_confirmation: 0 }
    for (const state of tasks.values()) {
      if (Object.prototype.hasOwnProperty.call(counts, state.status)) counts[state.status] += 1
    }
    return { version: RUNNER_ADAPTER_VERSION, engine, capabilities, counts }
  }

  log('runner adapter', `engine=${engine}`, `session=${capabilities.sessionMode}`)
  return { version: RUNNER_ADAPTER_VERSION, engine, capabilities, run, runText, resume, cancel, progress, usage, session, lifecycle, active, snapshot }
}
