import { JOB_MS } from './antigravity-slices.mjs'
import { KIMI_CONTINUE_ROUNDS, KIMI_MAX_RUN_MS } from './kimi-model.mjs'
import { estimateTaskBudget } from './task-budget.mjs'

const MINUTE_MS = 60_000
const MAX_ENVELOPE_MS = 6 * 60 * MINUTE_MS

function positiveNumber(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}

export function estimateRunnerRpcTimeoutMs(prompt, {
  engine = 'grok',
  grokInteractive = false,
  taskMode = null,
  hasMedia = false,
  minimumMs = positiveNumber(process.env.H_RUNNER_RPC_TIMEOUT_MS, 40 * MINUTE_MS),
  graceMs = positiveNumber(process.env.H_RUNNER_RPC_GRACE_MS, 2 * MINUTE_MS),
} = {}) {
  const mode = typeof taskMode === 'string' ? taskMode : taskMode?.mode || 'full'
  const budget = estimateTaskBudget(prompt, { mode, hasMedia })
  let perRoundMs = budget.timeoutMs
  let continueRounds = 0

  if (engine === 'antigravity' || (engine === 'grok' && grokInteractive && mode === 'full')) {
    // Leave time for closing IPC and persisting progress between seat processes.
    perRoundMs = JOB_MS + 60_000
  } else if (engine === 'grok') {
    continueRounds = Math.max(0, Number(process.env.GROK_CONTINUE_ON_MAX_TURNS ?? 3) || 0)
  } else if (engine === 'kimi') {
    perRoundMs = Math.min(perRoundMs, KIMI_MAX_RUN_MS)
    continueRounds = KIMI_CONTINUE_ROUNDS
  }

  const envelopeMs = perRoundMs * (continueRounds + 1) + graceMs
  return Math.min(MAX_ENVELOPE_MS, Math.max(positiveNumber(minimumMs, 40 * MINUTE_MS), envelopeMs))
}
