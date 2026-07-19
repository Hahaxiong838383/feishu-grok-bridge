/**
 * Spawn grok headless with sticky session resume / mint / stop support.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  buildAgentRules,
  classifyMode,
  isAlreadyInUseError,
  isTimeoutError,
  resolveStickySession,
} from './grok-session.mjs'

/**
 * @param {object} deps
 * @param {Function} deps.log
 * @param {{ has: Function, add: Function, delete: Function }} deps.liveTracker
 * @param {Function} deps.archiveSessionDir
 */
export function createGrokRunner(deps) {
  const log = deps.log || (() => {})
  const liveTracker = deps.liveTracker
  const archiveSessionDir = deps.archiveSessionDir

  async function runGrok(
    prompt,
    { sessionKey, chatId, cwd, mapStore, historyText, sessionRuntime },
  ) {
    const bin = process.env.GROK_BIN || `${process.env.HOME}/.grok/bin/grok`
    const timeoutMs = Number(process.env.GROK_TIMEOUT_MS || 600_000)
    const { mode, maxTurns } = classifyMode(prompt)
    const sticky = await resolveStickySession(sessionKey, {
      chatId,
      cwd,
      mapStore,
      liveTracker,
      archiveSessionDir,
      log,
    })
    let sessionId = sticky.sessionId
    const rules = buildAgentRules({ cwd })

    let effectivePrompt = prompt
    if (historyText) {
      effectivePrompt = [
        '【近期对话上下文（自动注入，可参考）】',
        historyText,
        '',
        '【当前任务】',
        prompt,
      ].join('\n')
    }

    const baseArgs = [
      '-p',
      effectivePrompt,
      '--permission-mode',
      'bypassPermissions',
      '--always-approve',
      '--max-turns',
      String(maxTurns),
      '--output-format',
      'plain',
      '--cwd',
      cwd,
      '--rules',
      rules,
      '--no-auto-update',
      '--allow',
      'Bash',
      '--allow',
      'Edit',
      '--allow',
      'Write',
      '--allow',
      'Read',
      '--deny',
      'Bash(rm -rf /*)',
      '--deny',
      'Bash(mkfs*)',
      '--deny',
      'Bash(dd if=*)',
    ]

    const extra = (process.env.GROK_EXTRA_ARGS || '').trim()
    if (mode === 'full' && extra) {
      baseArgs.push(...extra.split(/\s+/).filter(Boolean))
    }

    const env = {
      ...process.env,
      PATH: `${path.dirname(bin)}:${process.env.HOME}/.local/node/bin:${process.env.HOME}/.local/bin:${process.env.PATH || ''}`,
      http_proxy: process.env.HTTP_PROXY || process.env.http_proxy || '',
      https_proxy: process.env.HTTPS_PROXY || process.env.https_proxy || '',
      HTTP_PROXY: process.env.HTTP_PROXY || process.env.http_proxy || '',
      HTTPS_PROXY: process.env.HTTPS_PROXY || process.env.https_proxy || '',
      ALL_PROXY: process.env.ALL_PROXY || process.env.all_proxy || '',
      NO_PROXY: process.env.NO_PROXY || 'localhost,127.0.0.1,.feishu.cn',
      no_proxy: process.env.NO_PROXY || 'localhost,127.0.0.1,.feishu.cn',
      CI: '1',
      GROK_HEADLESS: '1',
    }

    function once(useArgs, wallMs, trackSessionId) {
      return new Promise((resolve, reject) => {
        if (sessionRuntime?.wasStopRequested(sessionKey)) {
          reject(new Error('stopped by user'))
          return
        }
        if (trackSessionId) liveTracker?.add?.(trackSessionId)
        const child = spawn(bin, useArgs, {
          env,
          cwd,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        if (sessionRuntime && sessionKey) {
          sessionRuntime.registerChild(sessionKey, child)
        }
        let stdout = ''
        let stderr = ''
        let settled = false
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
          if (settled) return
          settled = true
          killHard()
          if (trackSessionId) liveTracker?.delete?.(trackSessionId)
          reject(new Error(`grok timeout after ${wallMs}ms`))
        }, wallMs)

        child.stdout.on('data', (d) => {
          stdout += d.toString('utf8')
        })
        child.stderr.on('data', (d) => {
          stderr += d.toString('utf8')
        })
        child.on('error', (err) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (trackSessionId) liveTracker?.delete?.(trackSessionId)
          reject(err)
        })
        child.on('close', (code) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (trackSessionId) liveTracker?.delete?.(trackSessionId)
          if (sessionRuntime?.wasStopRequested(sessionKey)) {
            reject(new Error('stopped by user'))
            return
          }
          if (code === 0) {
            resolve(stdout.trim() || '(grok 无文本输出，可能已完成工具操作)')
          } else {
            const errTail = stderr
              .slice(-1000)
              .replace(/Bearer\s+\S+/g, 'Bearer ***')
            reject(
              new Error(`grok exit ${code}: ${errTail || stdout.slice(-400)}`),
            )
          }
        })
      })
    }

    async function mintNewSession(reason) {
      const next = randomUUID()
      await mapStore.setEntry(sessionKey, {
        sessionId: next,
        rotatedAt: new Date().toISOString(),
        reason,
      })
      log('session mint', next.slice(0, 8), reason)
      return next
    }

    log(
      'grok start',
      `mode=${mode}`,
      `turns=${maxTurns}`,
      `sid=${sessionId.slice(0, 8)}`,
      `skey=${sessionKey.slice(0, 48)}`,
      sticky.exists ? `size=${sticky.size}` : 'new',
      sticky.rotated ? 'rotated' : '',
    )

    if (sticky.exists && !sticky.skipResume) {
      try {
        return await once([...baseArgs, '-r', sessionId], timeoutMs, sessionId)
      } catch (err) {
        const why = isAlreadyInUseError(err)
          ? 'already_in_use'
          : isTimeoutError(err)
            ? 'resume_timeout'
            : 'resume_miss'
        log(
          'grok resume fail fast',
          sessionId.slice(0, 8),
          why,
          String(err.message || err).slice(0, 160),
        )
        sessionId = await mintNewSession(why)
        try {
          return await once([...baseArgs, '-s', sessionId], timeoutMs, sessionId)
        } catch (err2) {
          if (isAlreadyInUseError(err2)) {
            sessionId = await mintNewSession('create_already_in_use')
            try {
              return await once(
                [...baseArgs, '-s', sessionId],
                timeoutMs,
                sessionId,
              )
            } catch (err3) {
              log(
                'grok -s after rotate fail',
                String(err3.message || err3).slice(0, 160),
              )
            }
          } else {
            log(
              'grok -s after rotate fail',
              String(err2.message || err2).slice(0, 160),
            )
          }
          return once(baseArgs, timeoutMs, null)
        }
      }
    }

    try {
      return await once([...baseArgs, '-s', sessionId], timeoutMs, sessionId)
    } catch (err2) {
      log('grok -s failed', String(err2.message || err2).slice(0, 200))
      if (isAlreadyInUseError(err2)) {
        sessionId = await mintNewSession('create_already_in_use')
        try {
          return await once([...baseArgs, '-s', sessionId], timeoutMs, sessionId)
        } catch (err3) {
          log('grok -s mint fail', String(err3.message || err3).slice(0, 160))
        }
      }
      return once(baseArgs, timeoutMs, null)
    }
  }

  return { runGrok }
}
