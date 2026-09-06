/**
 * 分批并发（2026-09-06 重启机制 Phase 0 第 1 项）：18 个 App 串行建连 ≈ 30 s 无人接消息，
 * 改成每批 size 个并发、批间串行。结果按输入顺序返回；任一失败即抛（与原串行 for-await 语义一致）。
 */
export async function runInBatches(items, size, fn) {
  const list = Array.isArray(items) ? items : []
  const n = Math.max(1, Math.floor(Number(size) || 1))
  const out = []
  for (let i = 0; i < list.length; i += n) {
    const chunk = list.slice(i, i + n)
    const results = await Promise.all(chunk.map((item, j) => fn(item, i + j)))
    out.push(...results)
  }
  return out
}
