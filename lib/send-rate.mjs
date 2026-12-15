/**
 * Outbound send rate limiter + retry with Feishu-aware backoff.
 */
// Only an explicit Feishu reply can permanently stop delivery. An HTTP 400,
// a timeout or arbitrary text in the error message is not sufficient.
export function isFeishuRecipientUnavailable(err) {
  const response = err?.response ?? err?.cause?.response
  const code = response?.data?.code ?? err?.code
  return (code === 230013 || code === '230013') &&
    (response?.status == null || Number(response.status) === 400)
}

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

  /**
   * 从 SDK / axios 的层层包装里抠出飞书业务码与 HTTP 状态。
   *
   * 为什么值得单独写：出事那次日志里只留下一句
   * `Request failed with status code 400`，真正有用的
   * `code: 230099 / the card contains images but no imagekey` 藏在
   * err.response.data 里，靠 SDK 自己 dump 对象才偶然看到——排障时得从三十行
   * 上下文里捞（2026-07-27 路宁卡片故障实录）。
   */
  function errInfo(err) {
    const resp = err?.response || err?.cause?.response
    const data = resp?.data || {}
    const httpStatus = Number(resp?.status ?? err?.status) || null
    const rawCode = data.code ?? err?.code
    const code = typeof rawCode === 'number' ? rawCode : Number(rawCode)
    return {
      httpStatus,
      code: Number.isFinite(code) ? code : null,
      // Node 的网络错误码是字符串（ECONNRESET/ETIMEDOUT），单独留着好判因
      sysCode: typeof err?.code === 'string' ? err.code : null,
      msg: String(data.msg ?? err?.msg ?? '').slice(0, 300),
    }
  }

  /**
   * 这个错误重试还有意义吗？
   *
   * 内容类 4xx（卡片格式、图片缺 image_key、参数非法）**重试必然是同样结果**：
   * 白等三轮退避（实测 ~4 秒），期间用户那边一片死寂，最后才降级。所以除了
   * 限流，4xx 一律首次即放弃，把降级路径让出来。
   * 5xx / 网络抖动 / 说不清的错误仍然重试——那些确实可能下一次就好。
   */
  function isRetryable(err) {
    if (isFeishuRecipientUnavailable(err)) return false
    if (isRateLimited(err)) return true // 429 也是 4xx，但它值得等
    const { httpStatus } = errInfo(err)
    if (httpStatus && httpStatus >= 400 && httpStatus < 500) return false
    return true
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
          const info = errInfo(err)
          // 日志带上飞书业务码与原话：没有它，排障只能看到「status code 400」
          const detail = [
            info.httpStatus ? `http=${info.httpStatus}` : '',
            info.code != null ? `code=${info.code}` : '',
            info.sysCode ? `sys=${info.sysCode}` : '',
            info.msg ? `msg=${info.msg}` : String(err.message || err).slice(0, 120),
          ]
            .filter(Boolean)
            .join(' ')
          if (!isRetryable(err)) {
            log(label, 'give-up (not retryable)', detail)
            break
          }
          if (i + 1 >= maxTries) break
          const wait = backoffMs(i, err)
          log(label, 'retry', i + 1, `wait=${wait}ms`, detail)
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

  return { schedule, isRateLimited, isRetryable, errInfo }
}
