/**
 * Outbound send rate limiter + retry with Feishu-aware backoff.
 */
export function createSendRateLimiter(opts = {}) {
  const minIntervalMs = Math.max(0, Number(opts.minIntervalMs ?? 120))
  const maxTries = Math.max(1, Number(opts.maxTries ?? 4))
  const log = opts.log || (() => {})
  let lastAt = 0
  let chain = Promise.resolve()

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms))
  }

  function isRateLimited(err) {
    const m = String(err?.message || err || '')
    return (
      /429|rate.?limit|too many|99991400|99991401|11232/i.test(m) ||
      /\bcode[=:\s]+(99991400|99991401)\b/i.test(m)
    )
  }

  function backoffMs(attempt, err) {
    const base = isRateLimited(err) ? 800 : 350
    const exp = base * 2 ** attempt
    const jitter = Math.floor(Math.random() * 120)
    return Math.min(exp + jitter, 12_000)
  }

  /**
   * Serialize + throttle + retry a send function.
   * @template T
   * @param {() => Promise<T>} fn
   * @param {{ label?: string }} [opt]
   * @returns {Promise<T>}
   */
  function schedule(fn, opt = {}) {
    const label = opt.label || 'send'
    const run = chain.then(async () => {
      const now = Date.now()
      const waitGap = lastAt + minIntervalMs - now
      if (waitGap > 0) await sleep(waitGap)

      let lastErr
      for (let i = 0; i < maxTries; i++) {
        try {
          const result = await fn()
          lastAt = Date.now()
          return result
        } catch (err) {
          lastErr = err
          if (i + 1 >= maxTries) break
          const wait = backoffMs(i, err)
          log(label, 'retry', i + 1, `wait=${wait}ms`, String(err.message || err).slice(0, 100))
          await sleep(wait)
        }
      }
      lastAt = Date.now()
      throw lastErr
    })
    chain = run.then(
      () => {},
      () => {},
    )
    return run
  }

  return { schedule, isRateLimited }
}
