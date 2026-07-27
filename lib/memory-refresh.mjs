/**
 * 记忆捕获后的短 debounce 刷新器。
 *
 * 同一个用户连续完成多条任务时只跑最后一次；不同用户互不阻塞。刷新失败只回报
 * 给调用方，下一次捕获或周期兜底仍可继续恢复。
 */
export function createMemoryRefreshScheduler({
  delayMs = 2_000,
  run,
  onError = () => {},
} = {}) {
  if (typeof run !== 'function') throw new TypeError('run is required')
  const timers = new Map()
  const waitMs = Math.max(0, Number(delayMs) || 0)

  function schedule(uid, org) {
    const key = String(uid || '').trim()
    if (!key) return false
    const previous = timers.get(key)
    if (previous) clearTimeout(previous)
    const timer = setTimeout(async () => {
      timers.delete(key)
      try {
        await run(key, org)
      } catch (err) {
        onError(key, err)
      }
    }, waitMs)
    timer.unref?.()
    timers.set(key, timer)
    return true
  }

  function cancelAll() {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  }

  return {
    schedule,
    cancelAll,
    pendingCount: () => timers.size,
  }
}
