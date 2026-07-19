export function resolveTimerTimeoutMs(value, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(n, 24 * 60 * 60 * 1000)
}
