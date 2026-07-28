export const BOT_BEHAVIOR_CONTRACT_VERSION = '2026-07-28.7'

export const SHARED_BOT_MECHANISMS = Object.freeze([
  'task_mode',
  'inbound_debounce',
  'session_queue',
  'weighted_fair_capacity',
  'orphan_operator_recovery',
  'sqlite_maintenance_visibility',
  'isolated_runner_worker',
  'self_background_guard',
  'direct_message_background_yield',
  'new_task_forced_background_yield',
  'final_delivery',
  'permission_recovery',
  'task_session_log',
  'authoritative_task_history',
  'memory_capture',
  'profile_topology',
  'error_redaction',
])

export const ENGINE_ADAPTER_BOUNDARIES = Object.freeze({
  grok: Object.freeze([
    'sticky_session',
    'session_conflict_recovery',
  ]),
  kimi: Object.freeze([
    'short_token_refresh',
    'timeout_continuation',
  ]),
  omp: Object.freeze([
    'provider_model_adapter',
  ]),
})

export function buildBotBehaviorContractSnapshot() {
  return {
    version: BOT_BEHAVIOR_CONTRACT_VERSION,
    sharedMechanismCount: SHARED_BOT_MECHANISMS.length,
  }
}
