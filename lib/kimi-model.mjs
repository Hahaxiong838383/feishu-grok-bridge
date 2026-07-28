/** Kimi Code managed subscription model pinned by the bridge. */
export const KIMI_MODEL_ALIAS = 'kimi-code/k3'
export const KIMI_PROVIDER_MODEL = 'k3'
export const KIMI_MAX_CONTEXT_SIZE = 1_048_576
export const KIMI_MODEL_CAPABILITIES = ['thinking', 'always_thinking', 'tool_use']
// OAuth access token 实测 15 分钟；Runner 不持有 refresh_token，单次任务必须
// 留出网络与收尾余量，避免执行中途 401。
export const KIMI_MAX_RUN_MS = 12 * 60 * 1000
// F5.3：12 分钟是单轮墙钟，不是任务死刑——超时后刷新凭据、按 session id 接力
// 续跑（尉鸿轩三连超时 900s/722s/720s 的治本）。默认最多再续 2 轮（总墙钟
// ≤36 分钟）；每轮跑前 syncCredentials 重新拿 15 分钟新 token，约束不破。
export const KIMI_CONTINUE_ROUNDS = Math.max(
  0,
  Number(process.env.KIMI_CONTINUE_ROUNDS ?? 2) || 0,
)
