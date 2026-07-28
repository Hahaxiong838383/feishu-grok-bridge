import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {
  BOT_BEHAVIOR_CONTRACT_VERSION,
  ENGINE_ADAPTER_BOUNDARIES,
  SHARED_BOT_MECHANISMS,
  buildBotBehaviorContractSnapshot,
} from '../lib/bot-behavior-contract.mjs'

const bridgeUrl = new URL('../bridge.mjs', import.meta.url)

test('共享机制契约有单一版本和明确边界', () => {
  assert.match(BOT_BEHAVIOR_CONTRACT_VERSION, /^\d{4}-\d{2}-\d{2}\.\d+$/)
  assert.deepEqual(buildBotBehaviorContractSnapshot(), {
    version: BOT_BEHAVIOR_CONTRACT_VERSION,
    sharedMechanismCount: SHARED_BOT_MECHANISMS.length,
  })
  for (const mechanism of [
    'task_mode',
    'isolated_runner_worker',
    'self_background_guard',
    'direct_message_background_yield',
    'new_task_forced_background_yield',
    'final_delivery',
    'permission_recovery',
    'task_session_log',
    'authoritative_task_history',
    'memory_capture',
    'error_redaction',
  ]) {
    assert.ok(SHARED_BOT_MECHANISMS.includes(mechanism), `共享机制缺失: ${mechanism}`)
  }
  assert.deepEqual(Object.keys(ENGINE_ADAPTER_BOUNDARIES).sort(), ['grok', 'kimi', 'omp'])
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
