/**
 * 错误文本限长——**保住头部**，判据关键词全在头部。
 *
 * 2026-08-12 同一族坑第三次发作：三个 runner 都用 `stderr.slice(-N)` 只留尾部，
 * 而 grok 的长 JSON 报错（`Internal error: {…usage/可用模型清单…}`）会把 message
 * 头部的 `already in use` / `Unauthorized (401)` / `spending-limit` 挤出窗口，
 * 于是 isSessionConflictError 与 presentTaskFailure 双双恒 false ——
 * 会话冲突自愈一次都没触发（`session mint` 计数 = 0），用户连收 6 张误导卡。
 *
 * 默认 700 是按**载荷实际走的那跳**定的：下游 runner-worker-ipc(1200) 与
 * runner-rpc(800) 都是**保头**截断，700 + `grok exit N: ` 前缀 + 省略标记能整段
 * 穿过最窄的 800 那跳，判据看得到头、人读得到尾。放大到 1000+ 会被下游切掉尾部，
 * 等于白留。
 */
export function boundedErrorText(text, limit = 700, { headRatio = 0.7 } = {}) {
  const s = String(text ?? '')
  const max = Math.max(40, Number(limit) || 700)
  if (s.length <= max) return s
  const ratio = Number(headRatio) > 0 && Number(headRatio) < 1 ? Number(headRatio) : 0.7
  const head = Math.max(1, Math.min(max - 1, Math.round(max * ratio)))
  const tail = Math.max(1, max - head)
  const omitted = s.length - head - tail
  return `${s.slice(0, head)}\n…[中间省略 ${omitted} 字]…\n${s.slice(-tail)}`
}
