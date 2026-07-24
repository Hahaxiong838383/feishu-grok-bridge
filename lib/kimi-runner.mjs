/**
 * H-P1.4 · Kimi Code headless runner (BYOS, direct-connect).
 *
 * kimi -p <prompt> print mode = non-interactive, permission auto (verified:
 * run-prompt.ts sets permission:'auto'; --yolo/--auto conflict with -p because
 * print mode is already autonomous). Always runs inside the same bwrap sandbox
 * as grok (engine='kimi' mounts /opt/kimi + KIMI_CODE_HOME under the user tree)
 * and NEVER through the xray proxy — kimi reaches api.kimi.com directly.
 *
 * Continuity: kimi sessions are not resumed here; the bridge already injects
 * recent chat history into the prompt (same as grok's history path), which is
 * sufficient for P1. Stateless-per-message keeps the harness simple + correct.
 */
import { spawn } from 'node:child_process'
import { buildBwrapArgs, buildSandboxEnv } from './sandbox.mjs'
import { estimateTaskBudget, formatBudgetMin } from './task-budget.mjs'
import { SANDBOX_SHARED } from './sandbox.mjs'

export function createKimiRunner(deps) {
  const log = deps.log || (() => {})
  const liveTracker = deps.liveTracker
  const sandbox = deps.sandbox || null
  const extraEnv = deps.extraEnv || {}
  const syncCredentials = deps.syncCredentials || null

  if (!sandbox) {
    // kimi engine is BYOS-only (user apps); owner never uses it. Guard loudly.
    throw new Error('kimi runner requires a sandbox spec (user app only)')
  }

  const sandboxEnv = buildSandboxEnv(sandbox, { extraEnv })
  const bwrapArgs = buildBwrapArgs(sandbox, { env: sandboxEnv })
  const hostEnv = { PATH: '/usr/bin:/bin' }

  async function run(
    prompt,
    { sessionKey, chatId, cwd, historyText, sessionRuntime, hasMedia = false } = {},
  ) {
    // 1) refresh BYOS credential into the sandbox before spawning
    if (syncCredentials) {
      const r = await syncCredentials()
      if (!r.ok) {
        if (r.error === 'no_kimi_binding') {
          return '未绑定 Kimi 订阅。请在飞书发「配置」打开控制台，绑定你的 Kimi Code 订阅后再试。'
        }
        if (r.error === 'need_rebind_kimi') {
          return 'Kimi 订阅授权已失效（可能过期或被撤销）。请在飞书发「配置」重新绑定 Kimi 订阅。'
        }
        log('kimi creds sync fail', String(r.error).slice(0, 160))
        // fall through: a last-good config.toml may still be on disk
      }
    }

    const budget = estimateTaskBudget(prompt, { mode: 'full', hasMedia })
    const timeoutMs = budget.timeoutMs
    const budgetLabel = formatBudgetMin(timeoutMs)

    const fullPrompt = historyText
      ? [
          '【近期对话上下文（自动注入，可参考）】',
          historyText,
          '',
          '【当前任务】',
          prompt,
        ].join('\n')
      : prompt

    const kimiArgs = [
      '-p',
      fullPrompt,
      '--output-format',
      'text',
      '--skills-dir',
      `${SANDBOX_SHARED}/skills`,
    ]

    log(
      'kimi start',
      `uid=${sandbox.uid}`,
      `budget=${budgetLabel}`,
      `level=${budget.level}`,
      `skey=${String(sessionKey || '').slice(0, 48)}`,
    )

    return new Promise((resolve, reject) => {
      if (sessionRuntime?.wasStopRequested(sessionKey)) {
        reject(new Error('stopped by user'))
        return
      }
      const trackId = `kimi:${sandbox.uid}:${String(sessionKey || '').slice(0, 24)}`
      liveTracker?.add?.(trackId)
      const child = spawn(sandbox.bwrapBin, [...bwrapArgs, sandbox.kimiBin, ...kimiArgs], {
        env: hostEnv,
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      if (sessionRuntime && sessionKey) sessionRuntime.registerChild(sessionKey, child)

      let stdout = ''
      let stderr = ''
      let settled = false
      const done = (fn, arg) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        liveTracker?.delete?.(trackId)
        fn(arg)
      }
      const killHard = () => {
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
      const timer = setTimeout(() => {
        killHard()
        const err = new Error(`kimi timeout after ${timeoutMs}ms`)
        err.isTimeout = true
        err.partialOutput = stdout.trim()
        done(reject, err)
      }, timeoutMs)

      child.stdout.on('data', (d) => {
        stdout += d.toString('utf8')
      })
      child.stderr.on('data', (d) => {
        stderr += d.toString('utf8')
      })
      child.on('error', (err) => done(reject, err))
      child.on('close', (code) => {
        if (sessionRuntime?.wasStopRequested(sessionKey)) {
          done(reject, new Error('stopped by user'))
          return
        }
        if (code === 0) {
          done(resolve, stdout.trim() || '(kimi 无文本输出，可能已完成工具操作)')
        } else {
          const tail = stderr.slice(-1200).replace(/Bearer\s+\S+/g, 'Bearer ***')
          done(reject, new Error(`kimi exit ${code}: ${tail || stdout.slice(-400)}`))
        }
      })
    })
  }

  return { run }
}
