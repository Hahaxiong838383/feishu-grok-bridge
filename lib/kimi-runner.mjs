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
import { SANDBOX_GROK_HOME, SANDBOX_ORG, SANDBOX_SHARED } from './sandbox.mjs'
import { beginTaskTrace, collectKimiUsage } from './trace.mjs'
import { ensureAgentsBlocks } from './omp-harness.mjs'
import { createOutputPublisher } from './interactive-wait.mjs'
import { KIMI_MAX_RUN_MS, KIMI_MODEL_ALIAS, KIMI_PROVIDER_MODEL } from './kimi-model.mjs'
import { resolveTaskMode } from './grok-session.mjs'

export function buildKimiArgs(fullPrompt) {
  return [
    '-p',
    fullPrompt,
    '--model',
    KIMI_MODEL_ALIAS,
    '--output-format',
    'text',
    '--skills-dir',
    `${SANDBOX_GROK_HOME}/skills`,
    '--skills-dir',
    `${SANDBOX_ORG}/skills`,
    '--skills-dir',
    `${SANDBOX_SHARED}/skills`,
  ]
}

export function capKimiTimeout(timeoutMs) {
  return Math.min(Number(timeoutMs), KIMI_MAX_RUN_MS)
}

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
    {
      sessionKey,
      chatId,
      cwd,
      historyText,
      sessionRuntime,
      hasMedia = false,
      onProgress,
      onUserActionRequired,
      taskMode,
    } = {},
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

    // ②（2026-07-27）每任务前 ensure workspace/AGENTS.md 托管块（SOUL 用户
    // 随时可改，几 KB IO——与 omp-runner / grok 每 spawn 重建 rules 的保鲜
    // 语义对齐）。失败不阻断任务，但要留日志。
    await ensureAgentsBlocks(sandbox, { log }).catch((e) =>
      log('kimi agents blocks fail', String(e?.message || e).slice(0, 100)),
    )

    const resolvedMode = resolveTaskMode(prompt, { hasMedia, taskMode })
    const budget = estimateTaskBudget(prompt, { mode: resolvedMode.mode, hasMedia })
    const timeoutMs = capKimiTimeout(budget.timeoutMs)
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

    // F2：平台三层 skills 全接（--skills-dir 可重复；显式传入会替代 kimi 的
    // 自动发现，此前只传 L0 时原生 User 层本就已被替代——行为无回退）。
    // L2 用 .grok/skills 与 grok/omp 共用同一落盘点（skills-sync user 层落
    // 那，一份安装三引擎生效）；/org 目录可能不存在（ro-bind-try），kimi
    // 对不存在目录静默跳过即可。同名 shadow 语义未文档化，E2E 观察为准。
    const kimiArgs = buildKimiArgs(fullPrompt)

    log(
      'kimi start',
      `uid=${sandbox.uid}`,
      `model=${KIMI_MODEL_ALIAS}`,
      `provider_model=${KIMI_PROVIDER_MODEL}`,
      `mode=${resolvedMode.mode}`,
      `mode_reason=${resolvedMode.reason}`,
      `budget=${budgetLabel}`,
      `level=${budget.level}`,
      `skey=${String(sessionKey || '').slice(0, 48)}`,
    )

    // H-F1 · 统一轨迹（同 omp-runner）。kimi 的 usage 落盘口径未实测（平台
    // 尚无真实 kimi 会话），采集器目前只探测留证并返回 null——如实记 null。
    const taskStartMs = Date.now()
    const trace = await beginTaskTrace(
      sandbox.userRootHost,
      {
        engine: 'kimi',
        model: KIMI_MODEL_ALIAS,
        providerModel: KIMI_PROVIDER_MODEL,
        uid: sandbox.uid,
        chatId,
        sessionKey,
        prompt,
        historyText,
      },
      { log },
    )

    return new Promise((resolve, reject) => {
      if (sessionRuntime?.wasStopRequested(sessionKey)) {
        void trace.end({ ok: false, durationMs: 0, error: 'stopped before spawn' })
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
      const finishTrace = (info) => {
        const base = { durationMs: Date.now() - taskStartMs, ...info }
        if (info.ok) {
          void collectKimiUsage(sandbox.kimiHomeHost, taskStartMs, { log })
            .then((usage) => trace.end({ ...base, usage }))
            .catch((e) => log('trace finish fail', String(e?.message || e).slice(0, 100)))
        } else {
          void trace.end(base)
        }
      }
      const done = (fn, arg, tinfo) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        liveTracker?.delete?.(trackId)
        if (tinfo) finishTrace(tinfo)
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
        done(reject, err, {
          ok: false,
          error: `timeout after ${timeoutMs}ms`,
          reply: stdout.trim(),
        })
      }, timeoutMs)

      const publishOutput = createOutputPublisher({
        onProgress,
        onUserActionRequired,
        log: (...args) => log('kimi', ...args, `uid=${sandbox.uid}`),
      })

      child.stdout.on('data', (d) => {
        stdout += d.toString('utf8')
        if (!settled) publishOutput(stdout, stderr)
      })
      child.stderr.on('data', (d) => {
        stderr += d.toString('utf8')
        if (!settled) publishOutput(stdout, stderr)
      })
      child.on('error', (err) =>
        done(reject, err, { ok: false, error: String(err?.message || err) }),
      )
      child.on('close', (code) => {
        // F5-2：close 判定认 child 级标记（理由见 grok-runner 同处注释）
        if (child.hStopRequested) {
          done(reject, new Error('stopped by user'), {
            ok: false,
            exitCode: code,
            error: 'stopped by user',
          })
          return
        }
        if (code === 0) {
          const reply = stdout.trim() || '(kimi 无文本输出，可能已完成工具操作)'
          done(resolve, reply, { ok: true, exitCode: 0, reply })
        } else {
          const tail = stderr.slice(-1200).replace(/Bearer\s+\S+/g, 'Bearer ***')
          done(reject, new Error(`kimi exit ${code}: ${tail || stdout.slice(-400)}`), {
            ok: false,
            exitCode: code,
            error: tail || stdout.slice(-400),
            reply: stdout.trim(),
          })
        }
      })
    })
  }

  return { run }
}
