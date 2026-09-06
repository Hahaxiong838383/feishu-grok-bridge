/**
 * uid 灰度门（通用）。环境变量取值三态：
 *   ""            → off（谁都不命中）
 *   "all"         → 全部租户
 *   "u-a,u-b,…"   → 名单
 *
 * 与 grok-subscription-login 里的 parseSubscriptionLoginUids 同一语义，抽成通用件给后续
 * 灰度开关复用（关自带记忆工具、召回注入…）。不动订阅登录那份——它已在产，改名不值。
 */
export function parseUidGate(raw) {
  const s = String(raw || '').trim()
  if (!s) return { mode: 'off', uids: new Set() }
  if (s === 'all') return { mode: 'all', uids: new Set() }
  const uids = new Set(
    s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  )
  return { mode: uids.size ? 'list' : 'off', uids }
}

export function isUidInGate(uid, gate) {
  if (!gate || gate.mode === 'off') return false
  if (gate.mode === 'all') return Boolean(uid)
  return gate.uids.has(String(uid || ''))
}
