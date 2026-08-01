import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {
  BOT_BEHAVIOR_CONTRACT_VERSION,
  ENGINE_ADAPTER_BOUNDARIES,
  SHARED_FIX_POLICY,
  SHARED_BOT_MECHANISMS,
  buildBotBehaviorContractSnapshot,
} from '../lib/bot-behavior-contract.mjs'

const bridgeUrl = new URL('../bridge.mjs', import.meta.url)
const grokSessionUrl = new URL('../lib/grok-session.mjs', import.meta.url)
const ompHarnessUrl = new URL('../lib/omp-harness.mjs', import.meta.url)

test('共享机制契约有单一版本和明确边界', () => {
  assert.match(BOT_BEHAVIOR_CONTRACT_VERSION, /^\d{4}-\d{2}-\d{2}\.\d+$/)
  assert.deepEqual(buildBotBehaviorContractSnapshot(), {
    version: BOT_BEHAVIOR_CONTRACT_VERSION,
    sharedMechanismCount: SHARED_BOT_MECHANISMS.length,
    fixScope: 'all_registered_bots',
  })
  for (const mechanism of [
    'task_mode',
    'isolated_runner_worker',
    'self_background_guard',
    'direct_message_background_yield',
    'new_task_forced_background_yield',
    'final_delivery',
    'permission_recovery',
    'current_bot_direct_authorization',
    'task_session_log',
    'authoritative_task_history',
    'memory_capture',
    'error_redaction',
    'global_fix_propagation',
    'proactive_acceptance_delivery',
    'runner_timeout_envelope',
    'delivery_attempt_deduplication',
    'runner_rpc_replay_capsule',
    'parallel_orphan_rerun',
    'unified_proactive_task_pipeline',
    'base_intake_worker',
    'memory_lifecycle',
    'evolve_card_actions',
  ]) {
    assert.ok(SHARED_BOT_MECHANISMS.includes(mechanism), `共享机制缺失: ${mechanism}`)
  }
  assert.deepEqual(SHARED_FIX_POLICY, {
    scope: 'all_registered_bots',
    implementationBoundary: 'bridge_or_shared_lib',
    acceptanceDelivery: 'every_registered_bot_proactively_messages_bound_user',
    userRetestRequest: 'forbidden',
    forbiddenSelectors: ['uid', 'appId', 'user_name', 'bot_name', 'test_account'],
    requiredReleaseChecks: [
      'contract_version_bump',
      'full_test_suite',
      'all_app_unique_version',
      'cross_engine_real_runner_probe',
      'every_bot_proactive_delivery',
    ],
  })
  assert.deepEqual(Object.keys(ENGINE_ADAPTER_BOUNDARIES).sort(), ['grok', 'kimi', 'omp'])
})

test('全引擎运行提示都禁止按用户打平台补丁', async () => {
  const [grokSource, ompSource] = await Promise.all([
    fs.readFile(grokSessionUrl, 'utf8'),
    fs.readFile(ompHarnessUrl, 'utf8'),
  ])
  const rule = /平台机制缺陷禁止只给当前账号打补丁/g
  assert.equal((grokSource.match(rule) || []).length, 2, 'Grok owner/user 必须各注入一次共享规则')
  assert.equal((ompSource.match(rule) || []).length, 1, 'Kimi/OMP 托管提示必须注入共享规则')
  const proactiveRule = /修复或优化完成后，禁止等待用户重发测试/g
  assert.equal((grokSource.match(proactiveRule) || []).length, 2, 'Grok owner/user 必须主动闭环')
  assert.equal((ompSource.match(proactiveRule) || []).length, 1, 'Kimi/OMP 必须主动闭环')
})

test('初始启动和热加载共用唯一 startApp', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  assert.equal((source.match(/async function startApp\(/g) || []).length, 1)
  assert.equal((source.match(/startApp\(/g) || []).length, 3)
  assert.match(source, /async function startAndConnect[\s\S]+await startApp\(cred, ctx, shared\)/)
  assert.match(source, /for \(const \{ cred, ctx \} of apps\)[\s\S]+startApp\(cred, ctx, shared\)/)
})

test('引擎只做适配，之后统一进入守卫和送达', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  const runnerBranch = source.indexOf('const runnerAdapter = runnerWorkerClient.forApp')
  const sharedRun = source.indexOf('runWithSelfBackgroundGuard({')
  const sharedDelivery = source.indexOf('deliverFinalResult({')
  assert.ok(runnerBranch > 0)
  assert.ok(sharedRun > runnerBranch)
  assert.ok(sharedDelivery > sharedRun)
  assert.equal((source.match(/deliverFinalResult\(\{/g) || []).length, 2)
})

test('所有 Bot 私聊共用 120 秒后台移交，不再按 owner/user 分叉', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  const start = source.indexOf('function bgYieldMsFor(')
  const end = source.indexOf('\n}\n', start)
  const helper = source.slice(start, end + 2)
  assert.match(helper, /chatType !== 'p2p'/)
  assert.match(helper, /H_BG_YIELD_MS/)
  assert.doesNotMatch(helper, /ctx\.kind|H_BG_YIELD_OWNER/)
})

test('同会话新任务在容量允许时立即触发前台转后台，而不是固定等待 120 秒', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  assert.match(source, /foregroundYields\.activeCount\(\) < maxParallel/)
  assert.match(source, /foregroundYields\.request\(yieldControlKey, 'new_task'\)/)
  assert.match(source, /appKey: cred\.appId/)
  assert.match(source, /engine: ctx\.engine/)
  assert.match(source, /workConcurrency: foregroundYields\.snapshot\(\)/)
  assert.match(source, /foregroundYields\.open\(yieldControlKey/)
  assert.match(source, /yieldLease\.signal\.then/)
  assert.match(source, /reason=\$\{outcome\.reason\}/)
})

test('health 对所有 App 暴露相同共享契约版本', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  assert.match(source, /BOT_BEHAVIOR_CONTRACT_VERSION/)
  assert.match(source, /appsSection\[h\.appId\][\s\S]+behaviorContractVersion: BOT_BEHAVIOR_CONTRACT_VERSION/)
  assert.match(source, /extra:\s*\{[\s\S]+behaviorContractVersion: BOT_BEHAVIOR_CONTRACT_VERSION/)
  assert.match(source, /runnerWorker: runnerWorkerClient\.snapshot\(\)/)
})

test('所有 Bot 的 lark-cli 授权只使用当前机器人直授权页', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  assert.match(source, /ctx\.kind === 'owner'[\s\S]{0,260}uid: 'owner'/)
  // owner 的 userRoot 必须来自环境，且**不得再兜底成写死的家目录**：
  // 那个值只在 dev198 恰好正确，换台机器就会静默指向不存在的路径，
  // 而「长得像真值的兜底值」出错时不报错，只会安静地做错事。(2026-08-01)
  assert.match(source, /userRoot: process\.env\.H_OWNER_ROOT \|\| process\.env\.HOME/)
  assert.doesNotMatch(source, /userRoot:[^\n]*'\/home\/chuan'/)
  // 取不到时必须留下可检索的日志，不能静默跳过授权配置
  assert.match(source, /lark auth skipped/)
  // 3 处：权限卡路径 + 真实消息任务路径 + proactive 探针路径（2026-07-30 补齐，
  // 验收通道必须与生产同构，否则授权卡行为永远测不到）
  assert.equal((source.match(/larkAuthTarget && larkAuthBroker/g) || []).length, 3)
  assert.match(source, /user action delivered \(proactive\)/)
  assert.match(source, /request\.kind === 'feishu_cli_auth' \? '' : request\.url/)
  assert.match(source, /domains: request\.domains \|\| \[\]/)
  assert.match(source, /scopes: request\.scopes \|\| \[\]/)
  assert.match(source, /recommend: Boolean\(request\.recommend\)/)
  assert.match(source, /授权当前机器人/)
  assert.match(source, /不会让你选择已有机器人或创建新机器人/)
})

test('所有 Bot 共用独立 Runner worker，Bridge 不再直接创建引擎 Runner', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  assert.match(source, /createRunnerWorkerClient\(/)
  assert.match(source, /runnerWorkerClient\.registerApp\(runnerWorkerKey/)
  assert.match(source, /runnerWorkerClient\.forApp\(runnerWorkerKey\)/)
  assert.doesNotMatch(source, /create(?:Grok|Kimi|Omp)Runner\(/)
  assert.doesNotMatch(source, /createRunnerAdapter\(/)
  assert.doesNotMatch(source, /createRunnerRpcWorker\(/)
})

test('共享行为代码禁止固化具体用户或 App 标识', async () => {
  const files = [
    '../bridge.mjs',
    '../lib/bot-behavior-contract.mjs',
    '../lib/self-background-guard.mjs',
    '../lib/task-delivery.mjs',
    '../lib/task-failure.mjs',
    '../lib/task-session-log.mjs',
  ]
  for (const relative of files) {
    const source = await fs.readFile(new URL(relative, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /\b(?:cli|ou|oc)_[A-Za-z0-9]{12,}\b/, `${relative} 固化了用户标识`)
  }
})
