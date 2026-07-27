/** Kimi Code managed subscription model pinned by the bridge. */
export const KIMI_MODEL_ALIAS = 'kimi-code/k3'
export const KIMI_PROVIDER_MODEL = 'k3'
export const KIMI_MAX_CONTEXT_SIZE = 1_048_576
export const KIMI_MODEL_CAPABILITIES = ['thinking', 'always_thinking', 'tool_use']
// OAuth access token 实测 15 分钟；Runner 不持有 refresh_token，单次任务必须
// 留出网络与收尾余量，避免执行中途 401。
export const KIMI_MAX_RUN_MS = 12 * 60 * 1000
