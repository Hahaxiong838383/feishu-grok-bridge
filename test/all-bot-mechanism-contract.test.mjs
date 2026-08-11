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
    'orphan_terminal_reconciliation',
    'unified_proactive_task_pipeline',
    'base_intake_worker',
    'base_intake_validation_gate',
    'context_runtime_truth',
    'memory_lifecycle',
    'profile_editable_boundary',
    'evolve_card_actions',
    'verified_new_session_command',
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

test('所有租户共享自进化卡片协议，但状态、摩擦和提案按租户隔离', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  assert.match(source, /scoreTenantEvolveReadiness/)
  assert.match(source, /applyTenantEvolveProposal/)
  assert.match(source, /loadTenantEvolveState/)
  assert.match(source, /ctx\.kind === 'owner' \|\| ctx\.kind === 'user'/)
  assert.match(source, /不读取对话正文/)
  assert.match(source, /tenant_context_unavailable/)
  assert.ok(SHARED_BOT_MECHANISMS.includes('evolve_card_actions'))
})

test('新会话按钮和纯文本命令共用真实 CLI 初始化链', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  const start = source.indexOf('function queueNewSessionCommand(')
  const end = source.indexOf('\n  async function sendNewSessionResult', start)
  const helper = source.slice(start, end)
  assert.ok(start > 0 && end > start)
  assert.match(helper, /executeNewSessionCommand\(\{/)
  assert.match(helper, /sessionQueue\.enqueue\(sessionKey/)
  assert.doesNotMatch(helper, /ctx\.kind|uid|appId|bot_name|test_account/)
  assert.equal((source.match(/queueNewSessionCommand\(\{/g) || []).length, 3)
  assert.match(source, /已实际启动并完成新会话初始化（\/new）/)
})

test('同会话新任务在容量允许时立即触发前台转后台，而不是固定等待 120 秒', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  assert.match(source, /foregroundYields\.activeCount\(\) < parallelPolicy\.effectiveMax\(\)/)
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
  // 4 处：权限卡 + 真实消息任务 + proactive 探针（2026-07-30 补齐，验收通道
  // 必须与生产同构，否则授权卡行为永远测不到）+ 对账补发（2026-08-01 新增：
  // Bot 声称发了卡而平台没发时兜底）
  assert.equal((source.match(/larkAuthTarget && larkAuthBroker/g) || []).length, 4)
  assert.match(source, /user action delivered \(proactive\)/)
  assert.match(source, /request\.kind === 'feishu_cli_auth' \? '' : request\.url/)
  assert.match(source, /domains: request\.domains \|\| \[\]/)
  assert.match(source, /scopes: request\.scopes \|\| \[\]/)
  assert.match(source, /recommend: Boolean\(request\.recommend\)/)
  assert.match(source, /授权当前机器人/)
  assert.match(source, /不会让你选择已有机器人或创建新机器人/)
})

// 2026-08-01 真机：新建测试 Bot 应用侧只有 2 个 scope，日志出现
// `lark auth needs console missing=510`——引导对象**造出来了**，却没有一条
// `guidance sent`。原因是引导只接在权限卡那一条路径上，另外两条拿到 flow 后
// 只取了 .url，.guidance 直接丢掉。用户侧的现象就是川哥反复说的那句：
// 「点了授权卡直接完成，还是没有引导我去做应用权限授权」。
// 上面那条测试锁的是「3 处都创建 broker」，锁不住「3 处都发引导」——
// 少一个消费端，前面建得再对也白搭。
test('三条授权路径都必须发权限引导，不能只建不发', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  // 1 处定义 + 4 处调用（三条发卡路径 + 对账补发路径）
  assert.equal(
    (source.match(/deliverConsoleGuidance\(/g) || []).length,
    5,
    'deliverConsoleGuidance 应为 1 处定义 + 4 处调用；新增发卡入口必须一并接上',
  )
  // 三处都要真的从 flow 里取出 guidance，否则调用了也是传 null
  assert.equal((source.match(/authGuidance = flow\.guidance/g) || []).length, 3)
  // 卡片只承载「为什么/去哪/几步」，JSON **一律单独送**：贴在卡片代码块里
  // 只能框选，手机端几乎选不准；单独一条消息长按即可整条复制。
  // 四条缺一不可，否则用户拿不到可用的 JSON：
  //（2026-08-11 起 body 允许追加「导入助手」按钮提示行，但基底仍必须是
  //  renderGuidanceText，JSON 绝不进卡。）
  assert.match(source, /const body =\s+renderGuidanceText\(guidance\)/, '卡片 body 只放文案')
  assert.doesNotMatch(
    source,
    /```json\\n\$\{JSON\.stringify\(guidance\.importJson/,
    'JSON 不该再拼进卡片 body——那样只能框选',
  )
  assert.match(source, /if \(guidance\.importJson\)[\s\S]{0,120}deliverGuidanceJson/, 'JSON 一律单独送')
  assert.match(source, /if \(!guidance\.deliverAsFile\)[\s\S]{0,260}sendText\(/, '装得下发纯文本，长按可整条复制')
  assert.match(source, /splitImportJsonByDomain/, '发文件失败必须能降级分批——最缺权限的用户恰恰最可能发不出文件')
  // 域从审计补：解析 grok 的 stdout 推不出「这次要什么权限」（授权墙那段只有
  // device code），审计是平台自己落的真实调用记录
  assert.match(source, /auditedDomains\(audited\)/)
  assert.match(source, /recommend: Boolean\(request\.recommend\) && !domains\.length/, '推出域了就不该退回推荐集')
})

// 2026-08-01：Bot 声称「已触发授权卡」而平台一张都没发（grok 照抄历史里自己
// 上次的话）。补的这道对账要守住三件事，少一件就白做。
test('声称发了授权卡但平台没发 → 必须对账补发', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  // ① 触发条件：本轮没发过卡 + Bot 声称发了
  assert.match(source, /!userActionSeen && larkAuthTarget && larkAuthBroker && claimsLarkAuthTriggered\(reply\)/)
  // ② 判据必须是平台自己的探测，不是 Bot 的措辞
  assert.match(source, /larkAuthBroker\.probe\?\./)
  assert.match(source, /grantableByReauth/, 'token 侧缺口也算 gap——应用侧齐备≠用户能用')
  // ③ 补发后必须置 userActionSeen，否则授权完成时 retryAfterAuth 会
  //    因「主跑已成功且没撞过授权墙」skip 掉，卡上承诺的自动续跑就落空
  assert.match(source, /if \(reissued\) userActionSeen = true/)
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

// 跨作用域引用会在**运行时**才炸，node --check 和 import 都抓不到。
// 2026-08-01 真机：权限对账命令上线即 `handler crash probeScopesForAuth is not
// defined`——那个函数定义在 main 作用域，而命令分发在 startApp 里够不着。
// 用户发「权限」完全没反应，而 healthz 一切正常、测试全绿。
//
// 这条测试用括号配对定位「包含命令分发的最内层具名函数」，再确认它引用的
// 每个本地函数都定义在同一函数体内。比正则和括号深度可靠——那两种我都错过。

// 跨作用域引用只在**运行时**炸，node --check 和 import 都抓不到。
// 2026-08-01 真机：权限对账命令上线即 `handler crash probeScopesForAuth is not
// defined`——那个函数定义在 main 里，而命令分发在 startApp，两者是**兄弟作用域**，
// 够不着。用户发「权限」毫无反应，而 healthz 正常、测试全绿、部署也"成功"。
//
// 判据不是「定义在同一函数体内」（那样会误杀 log 这类从外层捕获的闭包变量），
// 而是「定义所在的作用域必须**包含**引用点」——祖先可见，兄弟不可见。
test('命令分发引用的本地函数，其作用域必须包含引用点', async () => {
  const src = await fs.readFile(bridgeUrl, 'utf8')
  const mark = src.indexOf("=== 'scopes'")
  assert.ok(mark > 0, '找不到权限对账分支')

  const bodyRangeOf = (defIdx) => {
    const open = src.indexOf('{', defIdx)
    if (open < 0) return null
    let depth = 0
    for (let i = open; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1
      else if (src[i] === '}') {
        depth -= 1
        if (depth === 0) return [open, i]
      }
    }
    return null
  }

  // 某位置的最内层包含作用域；不在任何函数体内 → 模块顶层（对全文件可见）
  const enclosingScope = (idx) => {
    let best = [0, src.length]
    for (const m of src.matchAll(/\bfunction\s+[A-Za-z_$][\w$]*\s*\(/g)) {
      const r = bodyRangeOf(m.index)
      if (r && r[0] < idx && idx < r[1] && r[0] > best[0]) best = r
    }
    return best
  }

  // 分支正文，剔除注释（注释里提函数名不算引用）
  const blk = src
    .slice(mark, src.indexOf("=== 'menu'", mark))
    .split('\n')
    .filter((l) => {
      const t = l.trim()
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*')
    })
    .join('\n')

  const offenders = []
  for (const m of src.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[1]
    if (!new RegExp(`\\b${name}\\s*\\(`).test(blk)) continue
    const scope = enclosingScope(m.index)
    if (!(scope[0] <= mark && mark <= scope[1])) offenders.push(name)
  }
  assert.deepEqual(
    offenders,
    [],
    `这些函数定义在兄弟作用域，命令分支调用它们会 ReferenceError：${offenders.join(', ')}`,
  )
})

test('授权后续跑信箱：缺权发卡存闭包，AUTH 完成式消息取出续跑（2026-08-11 测试 bot「已授权你继续」只收到状态卡实锤）', async () => {
  const source = await fs.readFile(bridgeUrl, 'utf8')
  // 信箱三件套：声明 / 发卡时压入 / flow 成功续跑时清除（防双跑）
  assert.match(source, /const pendingAuthRetry = new Map\(\)/)
  assert.match(source, /pendingAuthRetry\.set\(chatId, \{ retry: onAuthorized, at: Date\.now\(\) \}\)/)
  assert.match(source, /pendingAuthRetry\.delete\(chatId\) \/\/ flow 路径续跑了/)
  // AUTH 代答的完成式分流：命中即取信箱续跑，且 24h TTL
  assert.match(source, /已授权\|授权好了\|授权完成\|继续/)
  assert.match(source, /正在续跑刚才被权限拦住的任务/)
  assert.match(source, /24 \* 3600 \* 1000/)
  // 调用点必须把消息文本穿进 handleAuthCommand（否则完成式判定永远空转）
  assert.match(source, /handleAuthCommand\(client, chatId, cleaned\)/)
})
