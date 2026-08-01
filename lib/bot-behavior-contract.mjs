// 2026-08-01.1：记忆检索作用域改 scopes 双对象（main + _global）——修「用户常驻
// 偏好写进 _global 后 bot 永远查不到」的盲区，三引擎托管块同步（memory-routing
// SCOPE_BLOCK / omp-harness h-mem）。
export const BOT_BEHAVIOR_CONTRACT_VERSION = '2026-08-01.1'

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
  'lark_cli_bootstrap',
  'current_bot_direct_authorization',
  'permission_specific_authorization',
  'task_session_log',
  'authoritative_task_history',
  'memory_capture',
  'profile_topology',
  'error_redaction',
  'global_fix_propagation',
  'proactive_acceptance_delivery',
  'runner_timeout_envelope',
  'delivery_attempt_deduplication',
  'single_terminal_event_after_delivery_ack',
  'runner_rpc_replay_capsule',
  'parallel_orphan_rerun',
  'unified_proactive_task_pipeline',
  'base_intake_worker',
  'memory_lifecycle',
  'evolve_card_actions',
])

export const SHARED_FIX_POLICY = Object.freeze({
  scope: 'all_registered_bots',
  implementationBoundary: 'bridge_or_shared_lib',
  acceptanceDelivery: 'every_registered_bot_proactively_messages_bound_user',
  userRetestRequest: 'forbidden',
  forbiddenSelectors: Object.freeze([
    'uid',
    'appId',
    'user_name',
    'bot_name',
    'test_account',
  ]),
  requiredReleaseChecks: Object.freeze([
    'contract_version_bump',
    'full_test_suite',
    'all_app_unique_version',
    'cross_engine_real_runner_probe',
    'every_bot_proactive_delivery',
  ]),
})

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
    fixScope: SHARED_FIX_POLICY.scope,
  }
}
