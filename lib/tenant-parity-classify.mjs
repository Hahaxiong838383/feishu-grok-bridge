/**
 * 租户 fork 与共享版差异的分类（2026-09-11）。
 *
 * 控制面 skills-store 自己有 forkIsPristine（正文 == 当前共享版 / 命中 shaHistory / 等于记录的
 * 「原版 sha256」），且 pristine 的 fork 会自动跟随共享版更新。所以巡检还能看到的「fork ≠ 共享版」
 * 按定义都不是 pristine，此前审计一律写「需人工判定」，每天 7 项谁也判不动。这里分三类：
 *   - frozen：正文仍等于 fork 注释里记录的「原版 sha256」→ 用户没动过却没跟上 = 跟随失效，可安全升级；
 *   - shell：正文长度不到共享版的 shellRatio（默认 30%）→ 疑似同名空壳遮蔽（能力风险），需人工核；
 *   - personalized：其余 → 合法 L2 个性化增量，只报告，不进待办。
 * 纯函数：不读盘、不联网，方便单测；控制面不必为此发版。
 */
export const ACTIONABLE_FORK_KINDS = new Set(['frozen', 'shell'])

export function recordedForkSourceSha(content) {
  const match = String(content || '').match(/原版 sha256:\s*([a-f0-9]{12,64})/i)
  return String(match?.[1] || '').toLowerCase()
}

export function classifyForkBody({ bodySha, srcSha, recordedSourceSha = '', forkLength = 0, srcLength = 0, shellRatio = 0.3 } = {}) {
  const body = String(bodySha || '').toLowerCase()
  const src = String(srcSha || '').toLowerCase()
  if (body && body === src) return 'in_sync'
  const recorded = String(recordedSourceSha || '').toLowerCase()
  if (recorded && body.startsWith(recorded)) return 'frozen'
  const ratio = Number(shellRatio) > 0 && Number(shellRatio) < 1 ? Number(shellRatio) : 0.3
  if (Number(srcLength) > 0 && Number(forkLength) < Math.floor(Number(srcLength) * ratio)) return 'shell'
  return 'personalized'
}

export function describeForkClass(key, kind, { bodySha = '', srcSha = '', recordedSourceSha = '', forkLength = 0, srcLength = 0 } = {}) {
  const b8 = String(bodySha).slice(0, 8)
  const s8 = String(srcSha).slice(0, 8)
  if (kind === 'frozen') return `${key}: fork 正文 ${b8} 仍是记录的原版 ${String(recordedSourceSha).slice(0, 8)}，共享版已到 ${s8}（跟随失效，用户未改，可安全升级）`
  if (kind === 'shell') return `${key}: fork 正文 ${forkLength} 字 vs 共享版 ${srcLength} 字（疑似同名空壳遮蔽，需人工核）`
  if (kind === 'personalized') return `${key}: fork 正文 ${b8} ≠ 共享版 ${s8}（个性化增量，保留，不进待办）`
  return `${key}: fork 与共享版一致`
}
