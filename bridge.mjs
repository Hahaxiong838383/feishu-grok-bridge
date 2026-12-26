#!/usr/bin/env node
import { createLarkPermissionWaits } from './lib/lark-permission-waits.mjs'
import { LARK_PERMISSION_REQUIRED } from './lib/tenant-lark-permission.mjs'
/**
 * feishu-grok-bridge
 * 飞书 PersonalAgent Bot (WS 长连接) ↔ Grok Build headless
 *
 * 流程：收 im.message.receive_v1 → 白名单 → grok -p → 回飞书
 * 凭据：复用 feishu-qr-login-module 的 AES 加密 accounts.json
 *
 * P0/P1: 进程锁 · 持久 dedupe · per-session 队列 · session 冲突 · key · history · @ 校验
 * P2: 发送限速 · debounce · /stop /new · 进度卡片
 * P3: 模块拆分 · health 探针 · 媒体入站（Webhook/多账号延后）
 * L: 身份通道 leader 默认 · 产品/AI 短粘滞 · 自然前缀
 * H-P1: 多 App 连接池（owner + 内测 user）· users.json 注册表 · 显式 owner 锚定
 */
import { buildHelpCard } from './lib/help-card.mjs'
import { clickToolReview, sendToolReview, isToolReviewCommand } from './lib/antigravity-review-card.mjs'
import { createSeatModeCommand } from './lib/antigravity-mode.mjs'
import { clickScopeCard, seatCardIdentity, scopeCardCommand, sendScopeCard } from './lib/antigravity-scope-card.mjs'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { readFileSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as Lark from '@larksuiteoapi/node-sdk'

import { acquireAppLock, defaultLockPath, releaseAppLock } from './lib/app-lock.mjs'
import { createAppPlacementLease, shouldUseAppPlacement } from './lib/app-placement.mjs'
import { createParallelPolicy } from './lib/parallel-policy.mjs'
import { createSafeLarkLogger, installSafeProcessHandlers, safeFormat } from './lib/safe-logger.mjs'
import {
  buildAllowSet,
  ctxVolatileChanged,
  filterUsersForExecutionSite,
  loadAllCredentials,
  loadUserRegistry,
  mergeControlUsers,
  patchVolatileCtx,
  selectApps,
  usersFilePath,
  usersRootPath,
} from './lib/app-registry.mjs'
import {
  appendHistory,
  formatHistoryForPrompt,
  loadHistory,
} from './lib/chat-history.mjs'
import { MessageDedupe } from './lib/dedupe.mjs'
import { createControlClient } from './lib/control-client.mjs'
import {
  ensureScheduleCliInstalled,
  startScheduleActionGateway,
} from './lib/schedule-action-gateway.mjs'
import { createSkillsSync } from './lib/skills-sync.mjs'
import {
  analyzeSkillOpportunity,
  collectRecentSuccessfulTasks,
  formatSkillProposalBody,
  parseSkillProposalUidAllowlist,
} from './lib/skill-proposal-engine.mjs'
import { createSkillActionGateway } from './lib/skill-action-gateway.mjs'
import {
  classifyMode,
  parseCwdDirective,
} from './lib/grok-session.mjs'
import {
  ensureGrokMemoryEnabled,
  ensureLarkStrictMode,
  syncGrokModelPin,
  ensureUserGrokHooks,
  ensureUserGrokScaffold,
  ensureUserMemoryMcp,
  ensureUserKimiScaffold,
  isOmpEngine,
  larkAuditEnabledFor,
  resolveSandboxSpec,
  buildBwrapArgs,
  buildSandboxEnv,
  toSandboxPath,
} from './lib/sandbox.mjs'
import { auditLogPathFor, auditedDomains, createLarkAudit } from './lib/lark-audit.mjs'
import { resolveLarkFactLine } from './lib/delivery-claim-gate.mjs'
import {
  buildHealthSnapshot,
  createHealthState,
  startHealthServer,
} from './lib/health-server.mjs'
import { deployVersion, loadDeployMeta } from './lib/deploy-meta.mjs'
import { createSystemMetricsCollector } from './lib/system-metrics.mjs'
import { createLarkBaseAdapter } from './lib/lark-base-adapter.mjs'
import { createBaseIntakeWorker, parseIntakeTargets } from './lib/base-intake-worker.mjs'
import { createProactiveAcceptanceRunner } from './lib/proactive-acceptance.mjs'
import { createReleaseAnnouncementDelivery } from './lib/release-announcement-delivery.mjs'
import {
  createArrivalBatches,
  createInboundDebounce,
  mergeDebouncedTexts,
} from './lib/inbound-debounce.mjs'
import {
  prepareInboundAttachments,
  formatMediaPrompt,
} from './lib/media-inbound.mjs'
import {
  extractText,
  mentionsBot,
  parseInboundContent,
} from './lib/message-parse.mjs'
import { createDirectoryLookup } from './lib/directory-lookup.mjs'
import { buildDigest, digestHash } from './lib/memory-digest.mjs'
import { ensureUserMemory } from './lib/memory-provision.mjs'
import { ensureAgentsBlocks, ensureOmpMemoryMcp, ensureKimiMemoryMcp } from './lib/omp-harness.mjs'
import { ensureMemorySeed, ensureMemoryScaffold } from './lib/memory-seed.mjs'
import { captureExchange } from './lib/memory-capture.mjs'
import { backfillMemoryFromHistory } from './lib/memory-history-backfill.mjs'
import { createMemoryRefreshScheduler } from './lib/memory-refresh.mjs'
import { ensureMemoryRouting } from './lib/memory-routing.mjs'
import { syncUserGrokMemory } from './lib/memory-sync.mjs'
import { buildContextReport } from './lib/context-report.mjs'
import { applyMemoryOps, buildMirror, classifyUnlabeledPages, mirrorHash, sweepExpiredMemory } from './lib/memory-mirror.mjs'
import { createMirrorFailureTracker } from './lib/memory-mirror-alert.mjs'
import { recallForTask } from './lib/memory-recall.mjs'
import { createMemoryGauge } from './lib/memory-gauge.mjs'
import { conflictStats } from './lib/memory-conflict.mjs'
import { startEnvHotReload } from './lib/env-hot-reload.mjs'
import { createRestartReporter } from './lib/restart-report.mjs'
import { createPersistedMap } from './lib/persisted-map.mjs'
import { createForwardedMediaIntake } from './lib/forwarded-media-batch.mjs'
import { runInBatches } from './lib/batched.mjs'
import { createWorkerRestartStateReader } from './lib/worker-restart-state.mjs'
import { createDispatchHold } from './lib/dispatch-hold.mjs'
import { createEngineEgress } from './lib/egress-health.mjs'
import { createSandboxSelfTest } from './lib/sandbox-selftest.mjs'
import {
  DEFAULT_WORKSPACE_AGENTS,
  ensureProfileScaffold,
} from './lib/profile-files.mjs'
import {
  authorizationPlanForPermission,
  buildPermissionCard,
  classifyThrown,
} from './lib/feishu-permission.mjs'
import {
  buildCommandCard,
  FAILURE_COMMAND_KEYS,
  buildCommandButtonRowsV1,
  buildCommandButtonRowsV2,
  buildSnapshotListCard,
  buildSnapshotConfirmCard,
  buildBgYieldCard,
  buildBgTasksPanel,
} from './lib/feishu-card.mjs'
import { maybeSnapshot, listSnapshots, restoreSnapshot } from './lib/config-snapshot.mjs'
import { createFeishuSender } from './lib/feishu-send.mjs'
import { claimsLarkAuthTriggered } from './lib/interactive-wait.mjs'
import { createSendRateLimiter } from './lib/send-rate.mjs'
import { createTenantLarkCli } from './lib/tenant-lark-cli.mjs'
import { stickyMapKey } from './lib/session-key.mjs'
import { SessionMapStore } from './lib/session-map.mjs'
import { createSessionQueue } from './lib/session-queue.mjs'
import { createSessionRuntime } from './lib/session-runtime.mjs'
import {
  buildNewSessionSuccessBody,
  engineCliLabel,
  executeNewSessionCommand,
  personalNewSessionSource,
} from './lib/new-session-command.mjs'
import { createForegroundYieldController } from './lib/foreground-yield-controller.mjs'
import { parseWeightMap } from './lib/fair-capacity-scheduler.mjs'
import { createBackgroundRegistry, fmtElapsed } from './lib/background-tasks.mjs'
import { deliverFinalResult, deliverIncompleteCard } from './lib/task-delivery.mjs'
import { runWithSelfBackgroundGuard } from './lib/self-background-guard.mjs'
import { resolveReminderFactLine } from './lib/reminder-receipt.mjs'
import { createTaskSessionLog } from './lib/task-session-log.mjs'
import { createDeliveryOutbox } from './lib/delivery-outbox.mjs'
import { createRecoveryPlanner, recoverIncompleteFollowUps } from './lib/recovery-planner.mjs'
import { boundedRequestId, createRunnerRpc } from './lib/runner-rpc.mjs'
import { createRunnerWorkerClient } from './lib/runner-worker-ipc.mjs'
import { DOCUMENT_PROMPT, documentInventoryEligible, documentRequestFromInbound } from './lib/segmented-document-route.mjs'
import { estimateRunnerRpcTimeoutMs } from './lib/runner-timeout.mjs'
import { createOrphanRecoveryCoordinator } from './lib/orphan-recovery-coordinator.mjs'
import { classifyFollowUp, createDurableFollowUpQueue } from './lib/durable-follow-up.mjs'
import { isQuoteSession, quotePilotEnabled, resolveDmQuote } from './lib/dm-quote-task.mjs'
import { createSqliteEventStore } from './lib/sqlite-event-store.mjs'
import { readSqliteMaintenanceStatus } from './lib/sqlite-maintenance.mjs'
import { createNativeKimiShadow } from './lib/kimi-native-shadow.mjs'
import { BOT_BEHAVIOR_CONTRACT_VERSION } from './lib/bot-behavior-contract.mjs'
import { createLarkAuthBroker } from './lib/lark-auth-broker.mjs'
import { renderGuidanceText, splitImportJsonByDomain, buildConsoleGapOwnerCard } from './lib/lark-scope-guidance.mjs'
import { buildScopeTableCard } from './lib/lark-scope-card.mjs'
import { createReauthFollowUp } from './lib/lark-reauth-followup.mjs'
import { ensureLarkCliConfig } from './lib/lark-cli-scaffold.mjs'
import { presentTaskFailure } from './lib/task-failure.mjs'
import { incompleteDelivery, incompleteLabel, incompleteStatus } from './lib/incomplete-outcome.mjs'
import { appendFriction } from './lib/evolve-log.mjs'
import { appendUserFriction, classifyFailure } from './lib/user-friction.mjs'
import { recordAlertTarget, loadAlertTarget } from './lib/alert-target.mjs'
import { createTunnelAlert, DEFAULT_TUNNEL_ALERT_INTERVAL_MS } from './lib/tunnel-alert.mjs'
import {
  parseEvolveDecision,
  scoreEvolveReadiness,
  buildDecisionPackage,
  formatDecisionCard,
  evolveDecisionButtons,
  evolveProposalButtons,
  shouldNotify,
  loadAdvisorState,
  saveAdvisorState,
} from './lib/evolve-advisor.mjs'
import { resolveEvolveCardAction } from './lib/evolve-card-action.mjs'
import { createEvolveCardAcceptanceRunner } from './lib/evolve-card-acceptance.mjs'
import {
  applyTenantEvolveProposal,
  buildTenantDecisionPackage,
  createTenantEvolveProposal,
  formatTenantDecisionCard,
  loadTenantEvolveState,
  readTenantEvolveProposal,
  saveTenantEvolveState,
  scoreTenantEvolveReadiness,
  supersedeTenantProposal,
} from './lib/tenant-evolve.mjs'
import { spawn } from 'node:child_process'
import { matchCommand } from './lib/command-probe.mjs'
import { GreetingState } from './lib/greeting-state.mjs'
import { createScheduler, parseOnceReminderUidAllowlist } from './lib/schedule-runner.mjs'
import { evolveRoot } from './lib/evolve-log.mjs'
import { createStreamCard } from './lib/stream-card.mjs'
import {
  createRoleStickyStore,
  cwdForRole,
  parseRoleDirectives,
  resolveRole,
  roleBadge,
  roleStickyKey,
  stickyMs,
  ROLE_META,
} from './lib/role-identity.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// A versioned executable can reuse the existing state paths and Feishu session keys.
const ROOT = process.env.H_BRIDGE_STATE_ROOT || __dirname

// ─── env / log ───────────────────────────────────────────────

async function loadEnvFile(filePath) {
  try {
    const text = await fs.readFile(filePath, 'utf8')
    for (const line of text.split('\n')) {
      const t = line.trim()
      if (!t || t.startsWith('#')) continue
      const i = t.indexOf('=')
      if (i <= 0) continue
      const k = t.slice(0, i).trim()
      let v = t.slice(i + 1).trim()
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1)
      }
      if (process.env[k] === undefined) process.env[k] = v
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err
  }
}

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.map(String).join(' ')}`
  console.log(line)
  const file = process.env.LOG_FILE
  if (file) fs.appendFile(file, `${line}\n`).catch(() => {})
}

/**
 * lark-cli 调用审计（A 方案，2026-07-30）。无状态单例。
 * 采集在沙箱内的 wrapper，这里只负责"任务前记偏移 / 任务后读增量 / 转成一行事实"。
 * 灰度由 `H_LARK_AUDIT` 控制（首发只给 owner）。
 */
const larkAudit = createLarkAudit({ log })

/**
 * F5 · 两阶段 yield 的窗口时长。0 = 关（任务跑完才回，老行为）。
 * - 所有 Bot 单聊默认 120s（H_BG_YIELD_MS 可调）；
 * - 群聊一律关：流式卡本就单聊 only，群里「转后台」多人语义混乱，单聊先行。
 */
function bgYieldMsFor(_ctx, chatType) {
  if (chatType !== 'p2p') return 0
  const ms = Number(process.env.H_BG_YIELD_MS ?? 120_000)
  if (!(ms > 0)) return 0
  return ms
}

// ─── H-P3.5 grok 原生记忆 → ai-memory 同步调度（写侧管线的桥）──────────
// 会话完成后 debounce 90s 触发（grok 的记忆落盘发生在进程收尾，给它留窗），
// main() 里另有 30min 兜底轮询。模块级定义：startApp 的 handler 与 main 的
// 定时器都要用（两者不同函数作用域）。
const memSyncTimers = new Map()

async function runMemorySync(uid, org) {
  try {
    const r = await syncUserGrokMemory(uid, { root: ROOT, log })
    if (r?.synced || r?.quarantined) {
      log('memory sync', uid, `synced=${r.synced}`, `quarantined=${r.quarantined}`, `skipped=${r.skipped}`)
    }
  } catch (e) {
    log('memory sync fail', uid, String(e.message || e).slice(0, 140))
  }
  // org 要一路带下来：漏了它，这条路径推出去的报告里「部门共享 skills」（l1）恒为
  // null —— 同一个用户的报告会随哪条路先推而反复横跳。
  // ⚠️ 2026-07-26 复盘：这段注释原先写「定时器那条路径带了 org」，是反的。
  // 真相是 bootPush 带、30 分钟兜底定时器和 memory-ops 那两条都漏了。
  // 教训已固化成 test/context-org-passing.test.mjs —— 注释不算数，测试才算。
  await pushMirror(uid, org)
  await pushMemoryDigest(uid)
}

// ── H-P1 全文镜像上行（用户后台查看/编辑的数据源）。memCtl 由 main() 启动时
// 指向 controlClient（模块级函数与 main 定时器共用）。hash 门控防重复推。──
let memCtl = null
// 2026-09-06 镜像连续失败告警：一个租户 09-03 起连续 413 了 154 次、三天没人知道
// （只进 bridge.log）。追踪器按 uid 计连续失败，≥3 次发 owner 卡（24h 冷却），恢复发绿卡；
// summary() 进 /health（匿名，只有计数与时长）。告警出口由 main() 在 sendOwnerAlert
// 可用后挂上（与 memCtl 同一套「模块级变量、main 里赋值」的接线）。
const mirrorAlerts = createMirrorFailureTracker()
// 记忆生效仪表（评估文档 §3.6）：召回/捕获/镜像/冲突四路匿名计数，挂 /health.memory
const memoryGauge = createMemoryGauge()
let mirrorAlertSink = null
function sendMirrorAlertCard(card) {
  if (typeof mirrorAlertSink !== 'function') {
    log('memory mirror alert skipped', 'no owner sink yet')
    return
  }
  Promise.resolve(mirrorAlertSink(card)).catch((e) =>
    log('memory mirror alert fail', String(e?.message || e).slice(0, 120)),
  )
}
// 探针开关：`workspace/.state/memory-mirror-fault-uids`（宿主侧 0600，沙箱不可达）里列出的
// uid，推送前直接抛错——用来在生产真机触发一次告警分支（新增分支必须真机触发过才算验收）。
// 文件不存在 = 关闭；每次推送现读，改开关不用重启。
const MIRROR_FAULT_FILE = path.join(ROOT, 'workspace', '.state', 'memory-mirror-fault-uids')
async function failMirrorIfInjected(uid) {
  let text = ''
  try {
    text = await fs.readFile(MIRROR_FAULT_FILE, 'utf8')
  } catch {
    return
  }
  const hit = text.split('\n').map((s) => s.trim()).filter(Boolean).includes(String(uid))
  if (hit) {
    log('memory mirror fault injected', uid)
    throw new Error('fault injected (workspace/.state/memory-mirror-fault-uids)')
  }
}
// 2026-09-06 Phase 0：已推哈希落盘（此前进程内 Map，每次重启 17 个镜像不论有无变化全部重推 = 开机风暴主料）
const mirrorSent = createPersistedMap(path.join(ROOT, 'workspace', '.state', 'memory-mirror-sent.json'), { log })
// 重启伤害报告：停机时刻落盘，下次启动算断连窗口；入站时延识别「断连期产生、事后送到」的消息
const restartReport = createRestartReporter({ stateFile: path.join(ROOT, 'workspace', '.state', 'last-shutdown.json') })
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// worker 重启状态（deployed-commit / pending / 夜间结果 / 派发保持）→ healthz.workerRestart，5 s 缓存
const readWorkerRestartState = createWorkerRestartStateReader(path.join(ROOT, 'workspace', '.state'))
// 派发保持（Phase 0 第 4b 项）：ops/worker-restart.sh 落文件期间只收消息不派任务；上限走 env（main 里才加载 .env，故用函数）
const dispatchHold = createDispatchHold({
  file: path.join(ROOT, 'workspace', '.state', 'runner-dispatch-hold.json'),
  maxWaitMs: () => Number(process.env.H_DISPATCH_HOLD_MAX_WAIT_MS || 180_000),
  log,
})

// 2026-09-11 出口事故：模型调用全挂 3 小时，healthz 一直 18/18 connected——
// 飞书流量在 NO_PROXY 白名单里不走代理，「Bot 在线」证明不了「模型调用通」。
const egress = createEngineEgress({ log })

// 2026-09-17 事故：grok 自动更新删掉旧版本，冻结的 bwrap 参数变死路径，
// 全部沙箱租户任务在模型启动前就挂七天，而 healthz 一直 18/18 connected。
// 「连接绿」证明不了「程序能起来」——这里定期空跑一次沙箱补上那个盲区。
// 触发点按川哥 2026-09-17 拍板：每天凌晨 3–4 点 + 引擎二进制更新后，各一次。
let stopSandboxSelfTest = null
const liveSandboxSpecs = new Map()
const sandboxSelfTest = createSandboxSelfTest({
  specs: () => [...liveSandboxSpecs.values()],
  buildArgs: (spec) => buildBwrapArgs(spec, { env: buildSandboxEnv(spec, { extraEnv: {} }), log }),
  resolveBin: () => {
    const spec = [...liveSandboxSpecs.values()].find((s) => s && s.runtime !== 'native')
    const source = spec?.grokBinHostSource || spec?.grokBinHost
    return source ? realpathSync(source) : null
  },
  run: (bin, args, { timeoutMs } = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(bin, args, { stdio: 'ignore', env: { PATH: '/usr/bin:/bin' } })
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error(`sandbox selftest timeout after ${timeoutMs}ms`))
      }, timeoutMs)
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.once('close', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve({ ok: true })
        else reject(new Error(`sandbox selftest exit ${code}`))
      })
    }),
  log,
})

const digestSent = new Map()
// uid → engine。给 pushContext 用：上下文报告必须按引擎出（2026-07-27 尉鸿轩
// 事故：kimi 用户被 grok 尺子量出满屏「不存在」）。不走参数透传——org 就是
// 三条调用路径漏了两条的前科（见上），改为 startApp 登记单点、这里查表。
const engineByUid = new Map()
// uid → 租户实际运行环境。上下文白盒必须展示租户在 Runner 里真正看到的入口，
// 不能再把执行站宿主机的 `/home/chuan/.grok/bin/grok` 当成租户路径。
const runtimeByUid = new Map()

async function pushMirror(uid, org) {
  // 镜像与上下文报告是**两件事**，去重策略也不同：镜像有 hash 去重（内容没变
  // 就别推），上下文报告没有（engine 版本 / skills 目录 / 摩擦统计都会静默变化）。
  //
  // ⚠️ 这里原先是一串 early return，`if (mirrorSent.get(uid) === h) return`
  // 顺手把末尾的 pushContext 一起跳过了 —— 于是**只要记忆内容没变，白盒数据
  // 就一直停在旧快照上**，而记忆不变才是常态。2026-07-26 真机验收时撞见：
  // 用户任务跑完、摩擦记录也写了，后台却还显示 0 次。
  // 所以改成：镜像那段自己包起来，pushContext 无论如何都要走到。
  if (memCtl?.enabled && process.env.H_MEMORY_MIRROR !== '0') {
    try {
      // engine 必传：健康判据按引擎分派，不传会把 kimi/omp 用户按 grok 判成故障
      const m = await buildMirror(uid, { engine: engineByUid.get(uid) })
      if (m) {
        // H-D3 双真源冲突检测（SOUL vs 常驻记忆）：吃 mirror 的 pages（同源，
        // excerpt 与后台展示的正文必然对得上），结论随 mirror 推给用户后台。
        // 指纹门控在 detect 内部——内容没变零开销。失败只降级（mirror 里
        // scanOk=false 可见），不拖垮镜像推送。
        if (process.env.H_MEMORY_CONFLICT !== '0') {
          try {
            const { detectMemoryConflicts, conflictsForMirror } = await import('./lib/memory-conflict.mjs')
            const cState = await detectMemoryConflicts(uid, { pages: m.pages, log })
            m.conflicts = conflictsForMirror(cState)
          } catch (e) {
            log('memory conflict detect fail', uid, String(e.message || e).slice(0, 120))
          }
        }
        const h = mirrorHash(m)
        if (mirrorSent.get(uid) !== h) {
          await failMirrorIfInjected(uid)
          await memCtl.pushMemoryMirror(uid, m)
          mirrorSent.set(uid, h)
          log('memory mirror pushed', uid, `pages=${m.totals.pages}`, `soul=${m.soul ? m.soul.length : 0}B`)
          memoryGauge.mirrorPushed()
          const rec = mirrorAlerts.recordOk(uid)
          if (rec.recovered) {
            log('memory mirror recovered', uid, `afterStreak=${rec.streak}`)
            sendMirrorAlertCard({
              title: '✅ 记忆镜像同步已恢复',
              template: 'green',
              body: [`uid=${uid}`, `此前连续失败 ${rec.streak} 次，现已推送成功`, `pages=${m.totals.pages}`].join('\n'),
            })
          }
        }
        // H-0065 同步链补标：给还没分类来源的页补自动分类。fire-and-forget——
        // 分类 LLM 最坏 30s/页，绝不拖住镜像与上下文推送；函数自带 uid 重入锁
        // 与每页 3 次尝试上限。H_MEMORY_AUTO_CLASSIFY=0 熔断。
        if (process.env.H_MEMORY_AUTO_CLASSIFY !== '0') {
          void classifyUnlabeledPages(uid, m, { log }).catch(() => {})
        }
      }
    } catch (e) {
      const msg = String(e.message || e).slice(0, 120)
      log('memory mirror fail', uid, msg)
      const r = mirrorAlerts.recordFail(uid, msg)
      if (r.alert) {
        // 只发 uid/引擎/次数/时长/错误头部，不带任何记忆正文——owner 单聊不是租户数据的通道。
        sendMirrorAlertCard({
          title: '⚠️ 记忆镜像连续同步失败',
          template: 'orange',
          body: [
            `uid=${uid}`,
            `engine=${engineByUid.get(uid) || '?'}`,
            `连续失败 ${r.streak} 次，自 ${new Date(r.firstFailAt).toISOString()}`,
            `err=${r.lastReason}`,
            '影响：该租户后台记忆页停在最后一次成功的快照；助手召回不受影响（镜像不参与召回）。',
            // 卡片渲染会把尖括号当标签吞掉（真机实测 `<uid>` 消失），占位写成中文
            '排查：bridge.log 搜「memory mirror fail 该 uid」；413 看 nginx 限额，502 看控制面。',
          ].join('\n'),
        })
      }
    }
  }
  await pushContext(uid, org)
}

async function pushMemoryDigest(uid) {
  if (!memCtl?.enabled || process.env.H_MEMORY_DIGEST === '0') return
  try {
    const d = await buildDigest(uid)
    if (!d) return
    const hash = digestHash(d)
    if (digestSent.get(uid) === hash) return
    await memCtl.pushMemoryDigest(uid, d)
    digestSent.set(uid, hash)
    log('memory digest pushed', uid, `pages=${d.totals.pages}`, `projects=${d.totals.projects}`)
  } catch (e) {
    log('memory digest fail', uid, String(e.message || e).slice(0, 120))
  }
}

/**
 * 上下文装配实况（管理员白盒 B 档）：跟 mirror 同一时机推。
 * 失败只记日志不影响任何主流程 —— 这是观测数据，不该反过来拖累被观测的系统。
 * 没有 hash 去重：报告里有 engine 版本、skills 目录等会静默变化的东西，
 * 每次都推才能看出「什么时候变的」。体积很小（无正文）。
 */
async function pushContext(uid, org) {
  if (!memCtl?.enabled || process.env.H_CONTEXT_REPORT === '0') return
  try {
    // org 由调用方从 handle 的 ctx 传入（userCtx 带 org 字段）。
    // 刻意不去读模块外的 registry —— 它是某个函数内的 const，引用它只会在
    // 运行时 ReferenceError，而 node --check 抓不到这种错。
    // engine 查 engineByUid（startApp 登记）；没登记到 = 该 uid 没有在跑的
    // user app，按 grok 兜底（与 sanitizeEngine 的缺省一致）。
    const r = await buildContextReport(uid, {
      org,
      root: ROOT,
      engine: engineByUid.get(uid),
      runtime: runtimeByUid.get(uid),
    })
    await memCtl.pushContextReport(uid, r)
    log('context report pushed', uid, `engine=${r.engine.name} ${r.engine.version || '?'}`)
  } catch (e) {
    log('context report fail', uid, String(e.message || e).slice(0, 120))
  }
}

function scheduleMemorySync(uid, org) {
  if (process.env.H_MEMORY_SYNC === '0') return
  clearTimeout(memSyncTimers.get(uid))
  const t = setTimeout(
    () => {
      memSyncTimers.delete(uid)
      void runMemorySync(uid, org)
    },
    Number(process.env.MEMORY_SYNC_DEBOUNCE_MS || 90_000),
  )
  t.unref?.()
  memSyncTimers.set(uid, t)
}

const capturedMemoryRefresh = createMemoryRefreshScheduler({
  delayMs: Number(process.env.MEMORY_CAPTURE_SYNC_DEBOUNCE_MS || 2_000),
  run: runMemorySync,
  onError: (uid, err) =>
    log('memory capture sync fail', uid, String(err?.message || err).slice(0, 140)),
})

// ─── helpers ─────────────────────────────────────────────────

function parseAllowEnv() {
  return (process.env.ALLOW_OPEN_IDS || '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 卡片标题拼徽章：badge 为空（user app 无三身份）时不留前导空格。 */
function bt(badge, text) {
  return badge ? `${badge} ${text}` : text
}

/** user app 关闭三身份时的 roleSticky 替身（永不读写磁盘）。 */
const NOOP_ROLE_STICKY = {
  get: async () => null,
  set: async () => null,
  clear: async () => null,
}

function sessionMapPath() {
  return (
    process.env.GROK_SESSION_MAP ||
    path.join(ROOT, 'workspace', '.session-map.json')
  )
}

function dedupePath() {
  return (
    process.env.GROK_MSG_DEDUPE ||
    path.join(ROOT, 'workspace', '.msg-dedupe.json')
  )
}

function greetingStatePath() {
  return (
    process.env.H_GREETING_STATE ||
    path.join(ROOT, 'workspace', '.greeting-state.json')
  )
}

/** 开场白冷却：默认 7 天。设 0 可关闭开场白（每次都不打）。 */
function greetingCooldownMs() {
  const raw = process.env.H_GREETING_COOLDOWN_MS
  if (raw === undefined || raw === '') return 7 * 24 * 60 * 60 * 1000
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : 7 * 24 * 60 * 60 * 1000
}

/**
 * 流式回复开关。默认开；真机若发现卡片显示"请升级客户端"（飞书 <7.20 对
 * JSON 2.0 卡片的兜底文案，服务端探测不到）→ 设 H_STREAM_REPLY=0 一键关。
 */
function streamReplyEnabled() {
  return !/^(0|false|off|no)$/i.test(String(process.env.H_STREAM_REPLY ?? '1'))
}

function historyRoot(cwd) {
  return path.join(cwd, '.chat-history')
}

function groupSessionsPerUser() {
  const v = (process.env.GROUP_SESSIONS_PER_USER || 'true').toLowerCase()
  return v !== '0' && v !== 'false' && v !== 'no'
}

function groupSessionScope() {
  const s = (process.env.GROUP_SESSION_SCOPE || '').trim()
  if (
    s === 'group' ||
    s === 'group_sender' ||
    s === 'group_topic' ||
    s === 'group_topic_sender'
  ) {
    return s
  }
  return groupSessionsPerUser() ? 'group_sender' : 'group'
}

async function ensureWorkspaceScaffold(cwd) {
  await fs.mkdir(cwd, { recursive: true })
  const agents = path.join(cwd, 'AGENTS.md')
  try {
    await fs.access(agents)
  } catch {
    // 模板与用户后台「恢复默认」共用同一真源（profile-files.mjs），防漂移
    await fs.writeFile(agents, DEFAULT_WORKSPACE_AGENTS, 'utf8')
  }
}

async function fetchBotOpenId(client) {
  try {
    const res = await client.request({
      method: 'GET',
      url: '/open-apis/bot/v3/info',
      data: {},
    })
    const data = res?.data || res
    const bot = data?.bot || data?.data?.bot || data?.data || data
    const openId =
      bot?.open_id || bot?.bot?.open_id || data?.open_id || ''
    if (openId) return String(openId)
  } catch (err) {
    log('bot info fail', String(err.message || err).slice(0, 120))
  }
  return ''
}

// ─── per-App startup（原 main 主体参数化，H-P1）──────────────

async function startApp(cred, ctx, shared) {
  const {
    dedupe,
    greetingState,
    sender,
    sessionRuntime,
    inboundDebounce,
    sessionQueue,
    foregroundYields,
    parallelPolicy,
    debounceMs,
    healthPort,
    appCount,
    healthRef,
    controlClient,
    bgTasks,
    taskSessionLog,
    deliveryOutbox,
    recoveryPlanner,
    durableEventStore,
    followUpQueue,
    kimiShadow,
    larkAuthBroker,
    runnerWorkerClient,
    orphanRecovery,
    appPlacement,
    sendOwnerAlert,
  } = shared
  const arrivals = createArrivalBatches({delayMs:debounceMs, maxBatch:Math.max(1, Number(process.env.INBOUND_DEBOUNCE_MAX_BATCH) || 8)})
  const { sendText, sendCard, updateCard, sendActionCard, sendRawCard, sendReply, sendJsonFile } = sender
  const seatModeCommand = createSeatModeCommand({ctx,cred,call:controlClient?.antigravityEngine})
  const reserveForwarded = createForwardedMediaIntake({
    list: async (chat, start, end) => {
      const result = await client.im.message.list({params:{container_id_type:'chat',container_id:chat,
        start_time:String(start),end_time:String(end),sort_type:'ByCreateTimeAsc',page_size:50}})
      if (result.code !== 0 || result.data?.has_more || !Array.isArray(result.data?.items)) throw Error('无法核对飞书附件清单')
      return result.data.items
    },
    onIncomplete: (chat, received, expected) => sendText(client,chat,
      `本批飞书消息已就绪 ${received}/${expected} 条，未提交给助手。请重新转发整批附件及说明。`),
  })
  const deliveryScope = `${cred.appId}:${ctx.uid || 'owner'}`
  const feedbackUrl = String(process.env.H_FEEDBACK_FORM_URL || '').trim()

  /**
   * 标准包项数（对账卡的分母）。
   * ⚠️ 必须定义在**这个**作用域：命令分发也在这里，而 main 作用域的函数它够不着
   * （2026-08-01 真机 handler crash "probeScopesForAuth is not defined" 就是这么来的）。
   * 读不到就退 0——宁可少一行数字，不编一个。
   */
  let _standardCountCache = null
  function larkStandardScopeCount() {
    if (_standardCountCache !== null) return _standardCountCache
    try {
      const p = path.join(ROOT, 'ops', 'data', 'lark-scope-baseline.json')
      _standardCountCache = (JSON.parse(readFileSync(p, 'utf8'))?.scopes || []).length
    } catch {
      _standardCountCache = 0
    }
    return _standardCountCache
  }

  /**
   * 窄流授权完成后的「一次补齐」跟发（P2b 事件驱动化，2026-08-03）。
   * 逻辑在 lib/lark-reauth-followup.mjs（阈值/去重/预占回滚）；这里只做接线：
   * bust 缓存 → 复扫 → 待重新授权 ≥ 阈值就发完整对账卡（「重新授权」按钮
   * 走 lark_reauth 回调 + 200/批链，点击时才起流，卡片不过期不怕重启）。
   * 调用点一律 `void`——观测性通道，绝不拖慢或搞挂续跑链。
   */
  const reauthFollowUp = createReauthFollowUp({ log })
  async function followUpFullReauth(receiveId, receiveIdType = 'chat_id') {
    if (!receiveId || !larkAuthTarget?.userRoot || !larkAuthBroker?.probe) return
    await reauthFollowUp.maybeFollowUp({
      uid: larkAuthTarget.uid,
      bust: () => larkAuthBroker.bustProbeCache?.(larkAuthTarget.uid),
      probe: () => larkAuthBroker.probe(larkAuthTarget.uid, larkAuthTarget.userRoot),
      buildCard: (p) =>
        buildScopeTableCard({
          requiredCount: larkStandardScopeCount(),
          appScopeCount: p.appScopeCount,
          tokenScopeCount: p.tokenScopeCount,
          missingInApp: p.missingInApp || [],
          grantableByReauth: p.grantableByReauth || [],
          forbidden: p.forbidden || [],
          consoleUrl: p.consoleUrl || null,
          title: '✅ 刚才的授权已生效 · 剩余权限可一次补齐',
        }),
      send: (card) => sendRawCard(client, receiveId, card, receiveIdType),
    })
  }

  /**
   * 「应用未配置」的 owner 摘要告警（P2b 事件驱动化，2026-08-03）。
   * 用户侧引导卡（deliverConsoleGuidance）解决「用户该做什么」；这条解决
   * 「管理员怎么知道谁卡住了」——后台补勾是只有管理员能做的动作，名单
   * 从「定期扫表」改为事件送达。同一应用 24h 去重；owner 自己的缺口不告警
   * （引导卡本来就发在他对话里）。发失败回滚去重窗口，不烧掉下一次机会。
   */
  let consoleGapNotifiedAt = 0
  async function notifyOwnerConsoleGap(guidance) {
    if (typeof sendOwnerAlert !== 'function' || ctx.kind === 'owner') return
    const nowTs = Date.now()
    if (nowTs - consoleGapNotifiedAt < Number(process.env.H_CONSOLE_GAP_ALERT_DEDUPE_MS || 24 * 3600 * 1000)) return
    consoleGapNotifiedAt = nowTs
    try {
      await sendOwnerAlert(
        buildConsoleGapOwnerCard({
          userName: ctx.name || '',
          uid: larkAuthTarget?.uid || ctx.uid || '',
          appId: cred.appId,
          guidance,
        }),
      )
      log('console gap owner alert sent', `uid=${ctx.uid}`, `missing=${guidance.missingCount}`)
    } catch (e) {
      consoleGapNotifiedAt = 0
      log('console gap owner alert fail', `uid=${ctx.uid}`, String(e?.message || e).slice(0, 120))
    }
  }

  /**
   * 发「这些权限得先去开发者后台开通」引导卡。
   *
   * 抽成函数是因为 `feishu_cli_auth` 的发卡入口有**三个**（权限申请卡 / proactive
   * 探针 / 真实任务），而 2026-08-01 真机踩实：引导只接在权限卡那一条上，另外两条
   * 明明拿到了 `flow.guidance` 却没人负责发。日志形态是
   * `lark auth needs console missing=510` 有、`guidance sent` 一条没有——
   * 用户侧看到的就是「点了授权卡还是不行，也没人告诉我为什么」。
   * 新增发卡入口时**必须**调这个函数，契约测试锁了这一点。
   */
  async function deliverConsoleGuidance(receiveId, guidance, receiveIdType = 'chat_id') {
    if (!guidance) return
    // owner 摘要与用户投递互相独立：最缺权限的用户可能连引导卡都收不到，
    // 但管理员必须照样知道有人卡在后台配置上。
    void notifyOwnerConsoleGap(guidance)
    try {
      // 卡片只承载「为什么/去哪/几步」，**JSON 一律单独送**：
      // 贴在卡片代码块里的内容只能框选，手机上几乎选不准；单独一条消息
      // 长按就能整条复制。装不下的则走文件。无论哪种，内容都一字不减
      //（曾经的兜底是让用户「后台全选」，那会勾上 corehr/payroll/acs 等
      //  11 个禁止域，等于先开一个隐私风险窗口再让巡检收拾）。
      //
      // 2026-08-11 起再加一条**网页通道**：JSON 暂存到控制面换助手页 URL，
      // 卡片按钮点开一键复制。飞书消息里的复制受尽形态之苦（sendText 3500
      // 切块 / 折叠 / 框选），浏览器 clipboard 是唯一 100% 可靠的。
      // 拿不到 URL 照旧发卡——助手页是增强，不是引导的前置依赖。
      let helperUrl = ''
      if (guidance.importJson && controlClient?.enabled) {
        try {
          const r = await controlClient.createScopeImportHelper({
            uid: larkAuthTarget?.uid || '',
            appId: guidance.appId || '',
            importJson: guidance.importJson,
            consoleUrl: guidance.url || '',
            summary: guidance.summary || '',
            missingCount: guidance.missingCount || 0,
          })
          if (typeof r?.url === 'string') helperUrl = r.url
        } catch (e) {
          log('scope import helper fail', `uid=${larkAuthTarget?.uid}`, String(e?.message || e).slice(0, 120))
        }
      }
      const body =
        renderGuidanceText(guidance) +
        (helperUrl ? '\n\n最省事的方式：点下面「**打开导入助手**」，网页里一键复制完整 JSON。' : '')
      if (helperUrl) {
        await sendActionCard(
          client,
          receiveId,
          {
            title: '🔧 这些权限要先在开发者后台开通',
            template: 'orange',
            body,
            buttons: [
              { text: '打开导入助手', url: helperUrl, primary: true },
              ...(guidance.url ? [{ text: '打开权限页', url: guidance.url }] : []),
            ],
          },
          receiveIdType,
        )
      } else {
        await sendCard(
          client,
          receiveId,
          { title: '🔧 这些权限要先在开发者后台开通', template: 'orange', body },
          receiveIdType,
        )
      }
      log(
        'lark console guidance sent',
        `uid=${larkAuthTarget?.uid}`,
        `missing=${guidance.missingCount}`,
        `domains=${guidance.domainCount}`,
        `asFile=${guidance.deliverAsFile ? 1 : 0}`,
        `json=${guidance.jsonChars}`,
        `helper=${helperUrl ? 1 : 0}`,
      )
      if (guidance.importJson) {
        await deliverGuidanceJson(receiveId, guidance, receiveIdType)
      }
    } catch (e) {
      log('lark console guidance fail', `uid=${larkAuthTarget?.uid}`, String(e.message || e).slice(0, 120))
    }
  }

  /**
   * 把超容量的导入 JSON 交到用户手里：优先当文件发，失败则按域拆成多条完整 JSON。
   *
   * 降级不是可选项——发文件本身要 im 相关权限，而**最缺权限的用户恰恰最可能
   * 发不出文件**。没有降级的话，这类用户会收到一张说「文件在下一条」的卡，
   * 然后什么都等不到。
   */
  async function deliverGuidanceJson(receiveId, guidance, receiveIdType = 'chat_id') {
    const pretty = JSON.stringify(guidance.importJson, null, 2)
    // 装得下就发纯文本：飞书里长按整条消息即可复制全文，比在卡片代码块里
    // 框选可靠得多（手机端基本选不准）。scope 串不含反斜杠，过 sendText 的
    // 换行清理后 JSON 仍可解析——已验证。
    if (!guidance.deliverAsFile) {
      await sendText(client, receiveId, pretty, receiveIdType)
      log('lark console guidance json sent', `uid=${larkAuthTarget?.uid}`, `bytes=${pretty.length}`)
      return
    }
    try {
      await sendJsonFile(
        client,
        receiveId,
        { fileName: `lark-scopes-${guidance.appId || 'app'}.json`, content: pretty },
        receiveIdType,
      )
      log('lark console guidance file sent', `uid=${larkAuthTarget?.uid}`, `bytes=${pretty.length}`)
      return
    } catch (e) {
      log('lark console guidance file fail', `uid=${larkAuthTarget?.uid}`, String(e.message || e).slice(0, 140))
    }
    const parts = splitImportJsonByDomain(guidance.importJson)
    log('lark console guidance chunked', `uid=${larkAuthTarget?.uid}`, `parts=${parts.length}`)
    for (const p of parts) {
      const chunk = JSON.stringify(p.json, null, 2)
      await sendCard(
        client,
        receiveId,
        {
          title: `🔧 权限导入 JSON（${p.part}/${p.total}）`,
          template: 'orange',
          // 每一份都独立完整，说清楚可以分次导入，别让用户以为要先拼起来
          body: `文件发不出去（应用还缺发文件的权限），改成分批给你。\n**这 ${p.total} 份各自都是完整的，逐份导入即可，不用拼。**\n\n\`\`\`json\n${chunk}\n\`\`\``,
        },
        receiveIdType,
      ).catch((e) => log('lark console guidance chunk fail', `part=${p.part}`, String(e.message || e).slice(0, 120)))
    }
  }

  /**
   * Bot 说「已给你发授权卡」，可平台这一轮一张都没发——补发。
   *
   * 2026-08-01 真机：grok 照抄历史里自己上次的话，turns 15→5、一次 lark-cli
   * 都没调，没有授权 URL 输出，检测器自然不触发。用户看着「平台会给你发授权卡」
   * 等一场空。历史截断拿掉了最强诱因，但模型凭空这么说仍然可能。
   *
   * **判据是平台自己的探测，不是 Bot 的措辞**——这跟既有的「不做撒谎判定」
   * 决策不冲突：我们不告诉用户 Bot 撒了谎，只是去核一遍权限，真缺才补卡。
   * 探测拿不到时保守补发：漏发=用户永远等不到，多发=一次轻打扰。
   *
   * @returns {Promise<boolean>} 是否真的补发了卡（调用方据此置 userActionSeen）
   */
  async function reconcileClaimedAuth({ chatId, onAuthorized } = {}) {
    if (!larkAuthTarget?.userRoot || !larkAuthBroker || !chatId) return false
    const probe = await larkAuthBroker.probe?.(larkAuthTarget.uid, larkAuthTarget.userRoot).catch(() => null)
    const gap = probe
      ? (probe.missingInApp?.length || 0) > 0 ||
        (probe.grantableByReauth?.length || 0) > 0 ||
        (probe.blockedByScopes?.length || 0) > 0 ||
        probe.tokenStatus !== 'valid'
      : true // 探测不可用 → 保守补发
    if (!gap) {
      log('auth claim reconcile skipped: no gap', `uid=${larkAuthTarget.uid}`)
      return false
    }
    const flow = await larkAuthBroker.start({
      uid: larkAuthTarget.uid,
      userRoot: larkAuthTarget.userRoot,
      domains: [],
      scopes: [],
      recommend: true,
      onComplete: async ({ ok }) => {
        if (ok) await onAuthorized?.('飞书权限授权')
      },
    })
    await sendActionCard(client, chatId, {
      title: flow.consoleOnly ? '🔐 权限缺口说明' : '🔐 补发飞书授权卡',
      template: 'orange',
      body: flow.consoleOnly
        ? '你当前的权限缺口全部是应用侧未开通的权限——需要管理员在开发者后台批量导入并审批，用户授权解决不了（所以这次不再发授权按钮）。导入方法见下面的引导。'
        : '上面那条回复说会给你发授权卡，但平台这一轮其实没发出去。这是按你当前权限缺口补的一张，点按钮完成授权后原任务会自动续跑。',
      buttons: flow.url ? [{ text: '授权当前机器人', url: flow.url, primary: true }] : [],
    }).catch(() =>
      sendText(client, chatId, flow.url ? `补发授权链接：${flow.url}` : '权限缺口需管理员在开发者后台导入开通，见引导消息。'),
    )
    await deliverConsoleGuidance(chatId, flow.guidance || null)
    log(
      'auth claim reconciled',
      `uid=${larkAuthTarget.uid}`,
      `missingInApp=${probe?.missingInApp?.length ?? 'unknown'}`,
      `reauth=${probe?.grantableByReauth?.length ?? 'unknown'}`,
      `token=${probe?.tokenStatus || 'unknown'}`,
    )
    return true
  }

  /**
   * P2b（契约 2026-08-03.5）· 自助重授权链：把「待重新授权」的全部 scope 分批
   * 补进 user token。飞书设备流有 scope 数量上限（2026-08-03 实测 250 过 350 拒），
   * 取 200/批；每批授权完成（broker onComplete）自动发下一批的卡，最后一批完成后
   * 重探并回发刷新的对账卡——用户全程只需要逐张点按钮。
   *
   * 只请求 grantableByReauth（应用侧已配、token 缺）：飞书授权按 user×app 累积，
   * 已持有的 scope 不会因新授权丢失（历史 171 项即多轮小额授权累积的结果）；
   * 若真机出现回退（token 项数不升反降），先停链再排查，不要重试。
   */
  const LARK_REAUTH_CHUNK = Math.max(50, Number(process.env.H_LARK_REAUTH_CHUNK || 200))
  async function startLarkReauthChain({ chatId, scopes, index = 0, total = 0 }) {
    if (!larkAuthTarget?.userRoot || !larkAuthBroker || !chatId) return
    const chunks = Math.max(1, Math.ceil(scopes.length / LARK_REAUTH_CHUNK))
    const batch = scopes.slice(index * LARK_REAUTH_CHUNK, (index + 1) * LARK_REAUTH_CHUNK)
    if (!batch.length) return
    const flow = await larkAuthBroker.start({
      uid: larkAuthTarget.uid,
      userRoot: larkAuthTarget.userRoot,
      scopes: batch,
      onComplete: async ({ ok }) => {
        if (!ok) {
          await sendText(
            client,
            chatId,
            `第 ${index + 1}/${chunks} 批授权未完成（超时或失败）。发「权限」可重新查看状态并再次发起。`,
          ).catch(() => {})
          return
        }
        larkAuthBroker.bustProbeCache?.(larkAuthTarget.uid)
        if (index + 1 < chunks) {
          await startLarkReauthChain({ chatId, scopes, index: index + 1, total }).catch((e) =>
            log('lark reauth chain fail', `uid=${larkAuthTarget.uid}`, String(e?.message || e).slice(0, 120)),
          )
          return
        }
        // 最后一批完成：重探，回发刷新后的对账卡（拿真实读数收口，不说"应该好了"）
        const after = await larkAuthBroker.probe?.(larkAuthTarget.uid, larkAuthTarget.userRoot).catch(() => null)
        if (after?.reachable) {
          const card = buildScopeTableCard({
            requiredCount: larkStandardScopeCount(),
            appScopeCount: after.appScopeCount,
            tokenScopeCount: after.tokenScopeCount,
            missingInApp: after.missingInApp,
            grantableByReauth: after.grantableByReauth,
            forbidden: after.forbidden,
            consoleUrl: after.consoleUrl,
            title: '✅ 重新授权完成 · 最新对账',
          })
          await sendRawCard(client, chatId, card).catch(() =>
            sendText(client, chatId, `重新授权完成：token 现有 ${after.tokenScopeCount} 项权限。`).catch(() => {}),
          )
        } else {
          await sendText(client, chatId, '重新授权完成，但对账探测暂时不可用，稍后发「权限」复核。').catch(() => {})
        }
        log('lark reauth chain done', `uid=${larkAuthTarget.uid}`, `token=${after?.tokenScopeCount ?? '?'}`)
      },
    })
    await sendActionCard(client, chatId, {
      title: `🔐 重新授权（第 ${index + 1}/${chunks} 批）`,
      template: 'orange',
      body:
        chunks > 1
          ? `本批补 ${batch.length} 项权限（共 ${scopes.length} 项分 ${chunks} 批）。点按钮完成授权后，**下一批的卡会自动发来**，请依次点完。链接约 10 分钟内有效。`
          : `本次补齐 ${batch.length} 项权限（应用侧已开通、你的授权还没带上的部分）。点按钮完成即可，链接约 10 分钟内有效。`,
      buttons: flow.url ? [{ text: '授权当前机器人', url: flow.url, primary: true }] : [],
    }).catch(() =>
      sendText(client, chatId, flow.url ? `授权链接（第 ${index + 1}/${chunks} 批）：${flow.url}` : '授权卡发送失败，请稍后再试。').catch(() => {}),
    )
    log('lark reauth chunk sent', `uid=${larkAuthTarget.uid}`, `batch=${index + 1}/${chunks}`, `scopes=${batch.length}`)
  }
  const outboxRetryMs = Math.max(1_000, Number(process.env.H_DELIVERY_OUTBOX_RETRY_MS || 15_000))
  let outboxRetryTimer = null
  let placementLease = null

  async function runDurableDelivery({
    taskJournal,
    deliveryId,
    receiveId,
    receiveIdType = 'chat_id',
    kind,
    background,
    payload,
    terminalEvent = null,
    deliver,
    throwPending = true,
  }) {
    const outboxRecord = await deliveryOutbox.enqueue(deliveryScope, {
      deliveryId,
      taskId: taskJournal.taskId,
      runId: taskJournal.runId,
      engine: ctx.engine,
      receiveId,
      receiveIdType,
      payload,
      terminalEvent,
    })
    await taskJournal.event('delivery_started', {
      deliveryId,
      channel: 'feishu',
      kind,
      background: Boolean(background),
    })
    if (incompleteLabel(outboxRecord.terminalEvent?.type.slice(5))) {
      await taskJournal.event(outboxRecord.terminalEvent.type, outboxRecord.terminalEvent.payload)
    }
    let deliveryResult = null
    const attempt = await deliveryOutbox.attempt(
      deliveryScope,
      deliveryId,
      async (delivery) => {
        deliveryResult = await deliver(delivery)
        const messageId = typeof deliveryResult === 'string' ? deliveryResult : deliveryResult?.messageId
        if (!messageId) throw new Error('final delivery returned no message id')
        return messageId
      },
      {
        onAck: async (delivery) => {
          const terminalEvent = delivery.terminalEvent
          await taskJournal.event('delivery_acked', {
            deliveryId,
            messageId: delivery.messageId,
            inline: Boolean(deliveryResult?.deliveredInline),
          })
          if (terminalEvent) {
            await taskJournal.event(terminalEvent.type, terminalEvent.payload)
          }
        },
      },
    )
    if (attempt.ok) {
      const messageId = attempt.messageId || attempt.delivery?.messageId || ''
      return { pending: false, result: deliveryResult || messageId, messageId }
    }
    if (attempt.delivery?.status === 'blocked') {
      const error = new Error(attempt.delivery.lastSafeError)
      error.code = 'DELIVERY_BLOCKED'
      error.cause = attempt.error
      if (!throwPending) return { blocked: true, pending: false, error }
      throw error
    }
    if (!throwPending) return { pending: true, error: attempt.error }
    const pendingError = new Error('任务回执进入可靠补发队列')
    pendingError.code = 'DELIVERY_PENDING'
    pendingError.cause = attempt.error
    throw pendingError
  }

  function deliverIncomplete(outcome, { taskJournal, receiveId, receiveIdType, title = outcome.card.title,
    streamCard = null, streaming = false, backgroundHandle = null }) {
    const payload = { ...outcome.card, title }
    return runDurableDelivery({
      taskJournal, receiveId, receiveIdType, kind: outcome.status,
      deliveryId: boundedRequestId(`incomplete:${taskJournal.taskId}`, 128),
      background: outcome.terminalEvent.payload.background,
      payload, terminalEvent: outcome.terminalEvent, throwPending: false,
      deliver: (record) => deliverIncompleteCard(record, {
        streamCard, streaming, backgroundHandle,
        sendStored: (delivery) => sender.sendStoredDelivery(client, delivery),
      }),
    })
  }

  let replayPendingDeliveriesInflight = null
  function replayPendingDeliveries() {
    if (replayPendingDeliveriesInflight) return replayPendingDeliveriesInflight
    const run = (async () => {
      const results = await recoveryPlanner.recoverDeliveries({
        uid: ctx.uid || '',
        scope: deliveryScope,
        send: (delivery) => sender.sendStoredDelivery(client, delivery),
      })
      const delivered = results.filter((result) => result.ok && !result.skipped).length
      if (delivered) {
        health.lastOutboundOkAt = Date.now()
        health.lastError = null
        log('delivery outbox replayed', `count=${delivered}`, `app=${cred.appId}`)
      }
      return results
    })()
    replayPendingDeliveriesInflight = run
    return run.finally(() => {
      if (replayPendingDeliveriesInflight === run) replayPendingDeliveriesInflight = null
    })
  }

  async function runRecoveryCycle(backgroundOrphans = []) {
    const [rpcSnapshot, rpcOrphans, followUpState] = await Promise.all([
      runnerRpc.inspect(deliveryScope),
      runnerRpc.orphans(deliveryScope),
      followUpQueue.inspect(deliveryScope),
    ])
    const plan = await recoveryPlanner.plan({
      uid: ctx.uid || '',
      scope: deliveryScope,
      backgroundOrphans,
      rpcSnapshot,
    })
    orphanRecovery.updateApp({
      appKey: cred.appId,
      scope: deliveryScope,
      engine: ctx.engine,
      userName: ctx.kind === 'owner' ? '川哥' : (ctx.name || '未知用户'),
      botName: ctx.kind === 'owner' ? 'Owner Bot' : (ctx.botName || `${ctx.name || '用户'} Bot`),
      plan,
      followUpState,
      rpcOrphans,
      handler: {
        probe: async ({ identity }) => {
          const [pendingDeliveries, currentRpcOrphans] = await Promise.all([
            deliveryOutbox.pending(deliveryScope),
            runnerRpc.orphans(deliveryScope),
          ])
          return {
            ok: true,
            code: 'PROBE_OK',
            probe: {
              state: 'orphaned',
              checkedAt: new Date().toISOString(),
              workerConnected: Boolean(runnerWorkerClient.snapshot().connected),
              deliveryPending: pendingDeliveries.some((delivery) => delivery.taskId === identity) ||
                currentRpcOrphans.some((rpc) => rpc.requestId === identity || rpc.taskId === identity),
            },
          }
        },
        rerun: async ({ replayRecord, rpcRecord, identity }) => {
          if (isQuoteSession(replayRecord?.sessionKey)) return { ok: false, code: 'REPLAY_UNAVAILABLE', message: '请在原私聊重新引用原任务；不能无上下文重跑。' }
          if (!replayRecord?.prompt || !replayRecord?.receiveId) {
            return { ok: false, code: 'REPLAY_UNAVAILABLE', message: '缺少私有任务重放胶囊' }
          }
          const taskMode = replayRecord.taskMode
            ? { mode: replayRecord.taskMode, reason: 'orphan_recovery' }
            : classifyMode(replayRecord.prompt, { hasMedia: false })
          const taskJournal = await taskSessionLog.accept({
            uid: ctx.kind === 'user' ? ctx.uid : '',
            engine: replayRecord.engine || ctx.engine,
            taskMode,
            promptChars: replayRecord.prompt.length,
            hasMedia: false,
            mergedCount: 1,
            intent: 'new_task',
          })
          const recoverySessionKey = `orphan-recovery:${identity}:${randomUUID()}`
          const lease = await foregroundYields.open(`${cred.appId}:${recoverySessionKey}`, {
            yieldable: false,
            maxActive: parallelPolicy.effectiveMax(),
            appKey: cred.appId,
            sessionKey: recoverySessionKey,
            engine: replayRecord.engine || ctx.engine,
            reason: 'orphan_recovery',
          })
          const started = Date.now()
          let runnerCompleted = false
          try {
            const reply = await runTask(replayRecord.prompt, {
              runnerTaskId: taskJournal.taskId,
              runnerRpcRequestId: `orphan:${taskJournal.runId}`,
              sessionKey: recoverySessionKey,
              chatId: replayRecord.receiveId,
              cwd: defaultCwd,
              mapStore,
              sessionRuntime,
              taskMode,
              onChildSpawn: (child) => sessionRuntime.registerChild(recoverySessionKey, child),
              isStopped: () => sessionRuntime.wasStopRequested(recoverySessionKey),
            })
            runnerCompleted = true
            const terminalEvent = {
              type: 'task_completed',
              payload: { durationMs: Date.now() - started, replyChars: reply.length, background: true },
            }
            try {
              await runDurableDelivery({
                taskJournal,
                deliveryId: `orphan-recovery-${taskJournal.taskId}`,
                receiveId: replayRecord.receiveId,
                kind: 'success',
                background: true,
                payload: {
                  kind: 'card',
                  title: '✅ 恢复任务已完成',
                  body: reply,
                  template: 'green',
                },
                terminalEvent,
                deliver: (delivery) => sendCard(client, replayRecord.receiveId, {
                  title: '✅ 恢复任务已完成',
                  template: 'green',
                  body: reply,
                }, 'chat_id', delivery.requestUuid),
              })
            } catch (error) {
              if (error?.code === 'DELIVERY_BLOCKED') {
                return { ok: false, code: error.code, message: error.message }
              }
              if (error?.code !== 'DELIVERY_PENDING') throw error
            }
            if (replayRecord.requestId) {
              await followUpQueue.ack(deliveryScope, replayRecord.requestId, 'recovered')
            }
            if (rpcRecord?.requestId) {
              await runnerRpc.resolve(deliveryScope, rpcRecord.requestId, 'completed')
            }
            const originalTaskId = replayRecord.taskId || rpcRecord?.taskId || ''
            if (originalTaskId) {
              await taskSessionLog.append(ctx.kind === 'user' ? ctx.uid : '', {
                taskId: originalTaskId,
                engine: replayRecord.engine || ctx.engine,
                type: 'task_completed',
                payload: { durationMs: Date.now() - started, replyChars: reply.length, background: true },
              })
            }
            return {
              ok: true,
              code: 'RERUN_DELIVERED',
              message: '原 Bot 已通过真实 Runner 重跑，结果已送达或进入可靠补发队列',
            }
          } catch (error) {
            const incomplete = incompleteDelivery(error, { durationMs: Date.now() - started, background: true })
            if (incomplete) {
              await deliverIncomplete(incomplete, { taskJournal, receiveId: replayRecord.receiveId })
              if (replayRecord.requestId) await followUpQueue.ack(deliveryScope, replayRecord.requestId, incomplete.status)
              if (rpcRecord?.requestId) await runnerRpc.resolve(deliveryScope, rpcRecord.requestId, error)
              const originalTaskId = replayRecord.taskId || rpcRecord?.taskId
              if (originalTaskId) await taskSessionLog.append(ctx.uid || '', {
                taskId: originalTaskId, engine: replayRecord.engine || ctx.engine, ...incomplete.terminalEvent,
              })
              return { ok: false, code: error.code, message: incomplete.card.title }
            }
            if (!runnerCompleted) {
              await taskJournal.event('task_failed', {
                durationMs: Date.now() - started,
                partialChars: String(error?.partialOutput || '').length,
                background: true,
                retryable: Boolean(error?.retryable),
              })
            }
            throw error
          } finally {
            lease.finish()
            sessionRuntime.clearStop(recoverySessionKey)
          }
        },
        resolve: async ({ replayRecord, rpcRecord, identity }, action) => {
          if (replayRecord?.requestId) {
            if (action === 'cancel') await followUpQueue.cancel(deliveryScope, replayRecord.requestId)
            else await followUpQueue.ack(deliveryScope, replayRecord.requestId, 'operator_completed')
          }
          if (rpcRecord?.requestId) {
            await runnerRpc.resolve(deliveryScope, rpcRecord.requestId, action === 'cancel' ? 'cancelled' : 'completed')
          }
          const originalTaskId = replayRecord?.taskId || rpcRecord?.taskId || identity || ''
          if (originalTaskId) {
            await taskSessionLog.append(ctx.kind === 'user' ? ctx.uid : '', {
              taskId: originalTaskId,
              engine: replayRecord?.engine || ctx.engine,
              type: action === 'cancel' ? 'task_cancelled' : 'task_completed',
              payload: { durationMs: 0, replyChars: 0, background: true },
            })
          }
          return {
            ok: true,
            code: action === 'cancel' ? 'ORPHAN_CANCELLED' : 'ORPHAN_COMPLETED',
            message: action === 'cancel' ? '恢复项已取消并保留审计' : '恢复项已标记完成并保留审计',
          }
        },
      },
    })
    if (plan.actions.length) {
      log(
        'recovery plan',
        `delivery=${plan.summary.replayDelivery}`,
        `terminal=${plan.summary.reconcileTerminal}`,
        `auth=${plan.summary.awaitAuthorization}`,
        `orphan=${plan.summary.orphanedCompute}`,
        `followup=${plan.summary.replayFollowUp}`,
        `followup_orphan=${plan.summary.orphanedFollowUp}`,
        `rpc=${plan.summary.orphanedRpc}`,
      )
    }
    await replayPendingDeliveries()
    await recoveryPlanner.recoverTerminalEvents({ uid: ctx.uid || '', scope: deliveryScope })
    return plan
  }

  function recoveryJournal(record) {
    return {
      taskId: record.taskId,
      runId: null,
      event: (type, payload = {}) => taskSessionLog.append(ctx.kind === 'user' ? ctx.uid : '', {
        taskId: record.taskId, engine: record.engine || ctx.engine, type, payload,
      }),
    }
  }

  async function replayPendingFollowUps() {
    const pending = (await followUpQueue.pending(deliveryScope)).slice(
      0,
      Math.max(1, Number(process.env.H_FOLLOW_UP_RECOVERY_LIMIT || 8)),
    )
    const results = []
    for (const record of pending) {
      const taskJournal = recoveryJournal(record)
      await followUpQueue.markApplied(deliveryScope, record.requestId, record.taskId)
      const started = Date.now()
      try {
        if (isQuoteSession(record.sessionKey)) throw new Error('未恢复引用上下文；请在原私聊回复原结果，未自动执行。')
        const taskMode = classifyMode(record.prompt, { hasMedia: false })
        const reply = await runTask(record.prompt, {
          runnerTaskId: record.taskId,
          runnerRpcRequestId: `${record.requestId}:startup-recovery`,
          sessionKey: record.sessionKey || `recovery:${record.taskId}`,
          chatId: record.receiveId,
          cwd: defaultCwd,
          mapStore,
          sessionRuntime,
          taskMode,
          onChildSpawn: (child) => sessionRuntime.registerChild(record.sessionKey || record.taskId, child),
          isStopped: () => sessionRuntime.wasStopRequested(record.sessionKey || record.taskId),
        })
        const terminalEvent = {
          type: 'task_completed',
          payload: { durationMs: Date.now() - started, replyChars: reply.length, background: true },
        }
        await runDurableDelivery({
          taskJournal,
          deliveryId: `recovery-${record.requestId}`.slice(0, 128),
          receiveId: record.receiveId,
          kind: 'success',
          background: true,
          payload: {
            kind: 'card',
            title: '✅ 恢复任务已完成',
            body: reply,
            template: 'green',
          },
          terminalEvent,
          deliver: (delivery) => sendCard(client, record.receiveId, {
            title: '✅ 恢复任务已完成',
            template: 'green',
            body: reply,
          }, 'chat_id', delivery.requestUuid),
        })
        await followUpQueue.ack(deliveryScope, record.requestId, 'completed')
        results.push({ requestId: record.requestId, ok: true })
      } catch (err) {
        if (err?.code === 'DELIVERY_BLOCKED') {
          await followUpQueue.ack(deliveryScope, record.requestId, 'delivery_blocked')
          results.push({ requestId: record.requestId, ok: false, deliveryBlocked: true })
          continue
        }
        if (err?.code === 'DELIVERY_PENDING') {
          await followUpQueue.ack(deliveryScope, record.requestId, 'delivery_pending')
          results.push({ requestId: record.requestId, ok: true, deliveryPending: true })
          continue
        }
        const incomplete = incompleteDelivery(err, { durationMs: Date.now() - started, background: true })
        if (incomplete) {
          await deliverIncomplete(incomplete, { taskJournal, receiveId: record.receiveId })
          await followUpQueue.ack(deliveryScope, record.requestId, incomplete.status)
          results.push({ requestId: record.requestId, ok: false, status: incomplete.status })
          continue
        }
        const terminalEvent = {
          type: 'task_failed',
          payload: {
            durationMs: Date.now() - started,
            partialChars: String(err?.partialOutput || '').length,
            background: true,
            retryable: Boolean(err?.retryable),
          },
        }
        await runDurableDelivery({
          taskJournal,
          deliveryId: `recovery-fail-${record.requestId}`.slice(0, 128),
          receiveId: record.receiveId,
          kind: 'failed',
          background: true,
          payload: {
            kind: 'card',
            title: '⚠️ 恢复任务执行失败',
            body: presentTaskFailure(err?.message, err?.partialOutput).body,
            template: 'red',
          },
          terminalEvent,
          throwPending: false,
          deliver: (delivery) => sendCard(client, record.receiveId, {
            title: '⚠️ 恢复任务执行失败',
            template: 'red',
            body: presentTaskFailure(err?.message, err?.partialOutput).body,
          }, 'chat_id', delivery.requestUuid),
        })
        await followUpQueue.ack(deliveryScope, record.requestId, 'failed')
        results.push({ requestId: record.requestId, ok: false })
      }
    }
    if (results.length) log('follow-up recovery processed', `count=${results.length}`, `app=${cred.appId}`)
    return results
  }

  // owner ctx.cwd = 现有 GROK_CWD 解析值；user ctx.cwd = /srv/h-platform/users/<uid>/workspace
  const defaultCwd = ctx.cwd

  const allow = buildAllowSet(ctx.allowExtra, cred.openId)
  log(
    'credential loaded',
    `appId=${cred.appId}`,
    `openId=${cred.openId || '(none)'}`,
    `allow=${allow.size}`,
    `defaultCwd=${defaultCwd}`,
  )

  const lockPath = defaultLockPath(ROOT, cred.appId)
  const lock = acquireAppLock(lockPath, {
    appId: cred.appId,
    brand: cred.brand,
  })
  if (!lock.ok) {
    console.error(`[fatal] ${lock.message}`)
    process.exit(2)
  }
  const lockRelease = lock.release
  log('app lock acquired', lockPath)

  const domain = cred.brand === 'lark' ? Lark.Domain.Lark : Lark.Domain.Feishu
  const client = new Lark.Client({
    appId: cred.appId,
    appSecret: cred.appSecret,
    appType: Lark.AppType.SelfBuild,
    domain,
    loggerLevel: Lark.LoggerLevel.info,
    // SDK 默认 logger 会 util.inspect 整个 error 对象，其中 config.data
    // 正是 {app_id, app_secret} —— 2026-07-31 真实把某个 Bot 的凭据反复写进 journald。
    logger: createSafeLarkLogger(log),
  })

  try {
    const tokenRes = await client.auth.tenantAccessToken.internal({
      data: { app_id: cred.appId, app_secret: cred.appSecret },
    })
    log(
      'tenant_token',
      tokenRes?.code === 0 ? 'ok' : `code=${tokenRes?.code} msg=${tokenRes?.msg}`,
    )
  } catch (e) {
    log('tenant_token error', String(e.message || e).slice(0, 200))
  }

  await ensureWorkspaceScaffold(defaultCwd)

  const health = createHealthState({
    appId: cred.appId,
    mode: 'ws',
  })

  const botOpenId = await fetchBotOpenId(client)
  health.botOpenId = botOpenId
  log('bot open_id', botOpenId || '(unknown — group @ falls back to any mention)')

  const mapStore = new SessionMapStore(ctx.sessionMapPath, { log })
  const roleStickyPath =
    process.env.ROLE_STICKY_FILE ||
    path.join(ROOT, 'workspace', '.role-sticky.json')
  const roleSticky = ctx.roleEnabled
    ? createRoleStickyStore(roleStickyPath, { log })
    : NOOP_ROLE_STICKY
  if (ctx.roleEnabled) {
    log(
      'role L',
      `default=leader stickyMs=${stickyMs()}`,
      `leader=${cwdForRole('leader', { root: ROOT, defaultCwd })}`,
      `pm=${cwdForRole('pm', { root: ROOT, defaultCwd })}`,
      `ai=${cwdForRole('ai', { root: ROOT, defaultCwd })}`,
    )
  } else {
    log(
      'user app',
      `uid=${ctx.uid}`,
      `engine=${ctx.engine}`,
      `cwd=${ctx.cwd}`,
      `roots=${(ctx.allowedRoots || []).join(':')}`,
    )
  }
  // 上下文报告按引擎出的登记单点（startApp 是冷启动与热加载的共同必经点，
  // 引擎切换触发 hot-reload → 重新走这里 → 映射自动更新）。
  if (ctx.kind === 'user' && ctx.uid) engineByUid.set(ctx.uid, ctx.engine)

  function helpControls() {
    if (!ctx.roleEnabled) {
      return [
        ctx.engine === 'antigravity' ? '可在本人席位处理任务和附件，工具按已授范围运行。' : '可改文件 / 跑命令，直接下任务即可。支持图片/文件附件。',
        '',
        '**口语控制**',
        '- `停` — 中止当前任务',
        '- `新话题` — 开新 session',
        ...(ctx.kind === 'user' ? ['- `快照` — 配置版本备份 / 一键恢复（人格、托管块、技能）'] : []),
        ...(ctx.kind === 'user' ? ['- `创建 Skill` — 分析近 7 天成功任务，建议复用、创建或更新个人 Skill'] : []),
        '- `帮助` — 本说明',
        '- 发两个字 菜单 — 调出常用命令按钮面板（点按钮即可，不用打字）',
        '',
        `**兼容命令** /stop /new /help${ctx.kind === 'user' ? ' /skill' : ''}`,
        '',
        ...(ctx.engine === 'antigravity' ? [] : [`工作区：\`${ctx.cwd}\``]),
      ].join('\n')
    }
    const mins = Math.round(stickyMs() / 60000)
    return [
      '可改文件 / 跑命令，直接下任务即可。支持图片/文件附件。',
      '',
      '**身份（方案 L）**',
      '- 默认 **管理**（直接说事即可）',
      '- 进产品：`产品：…` /「换产品」/「换产品身份」/「产品身份」',
      '- 进 AI：`AI：…` /「换 AI」/「换AI身份」/「换技术身份」/「工程身份：…」',
      `- 产品/AI 粘滞 **${mins} 分钟**；「换管理 / 换管理身份 / 回到管理」立刻回默认`,
      '- 卡片标题带【管理】/【产品】/【AI】徽章',
      '- 自迭代：AI：跑一次自迭代（prompt-skill-evolve）',
      '',
      '**口语控制**',
      '- `停` — 中止当前任务',
      '- `新话题` — 同身份新 session',
      '- `帮助` — 本说明',
      '- 发两个字 菜单 — 调出常用命令按钮面板（点按钮即可，不用打字）',
      '',
      '**兼容命令** `/stop` `/new` `/help` `/cwd`',
      '',
      `默认管理 cwd：\`${cwdForRole('leader', { root: ROOT, defaultCwd })}\``,
      `产品 cwd：\`${cwdForRole('pm', { root: ROOT, defaultCwd })}\``,
      `AI cwd：\`${cwdForRole('ai', { root: ROOT, defaultCwd })}\``,
      `parallel=${parallelPolicy.effectiveMax()}/${parallelPolicy.cap} · health=:${healthPort || 'off'}`,
    ].join('\n')
  }


  // H-P1.4：user app「配置」命令 → 控制面后台。卡片上直接放**按钮**一键打开
  // （原来是把 magic link 贴在正文里让用户自己点文字链）。
  //
  // H-P5（2026-07-25）：加 kind='memory' 分支。跟随气泡「我的记忆」点击后会变成
  // 用户发出的一条**文本**消息，而此前「我的记忆」只有卡片回调、没有文本命令 ——
  // 不补这条，气泡点下去会被当普通任务丢给 agent。
  const BACKEND_COPY = {
    config: {
      title: '⚙️ 我的配置中心',
      body: [
        '点下面的按钮进你的专属后台，可以：',
        '',
        '- 绑定你自己的 **xAI SuperGrok** / **Kimi Code** 订阅（BYOS）',
        '- 切换对话引擎（Grok / Kimi）',
        '- 装卸你自己的 skills',
      ].join('\n'),
    },
    memory: {
      title: '🧠 我的记忆',
      body: [
        '点下面的按钮进后台的记忆面板，可以：',
        '',
        '- 查看助手记住了什么，逐条**编辑或删除**',
        '- 改助手人格（SOUL.md）与两份行为约定（AGENTS.md）',
        '- 看被隐私门拦下、没有入库的内容',
      ].join('\n'),
    },
  }

  async function handleConfigCommand(client, chatId, senderOpenId, kind = 'config') {
    const copy = BACKEND_COPY[kind] || BACKEND_COPY.config
    // owner 没有「用户后台」（dashboardUrl 对 owner 恒返回空，by design）→ 给管理台。
    if (ctx.kind === 'owner') {
      const base = String(process.env.H_CONTROL_URL || '').replace(
        /^(https?:\/\/[^/]*).*$/,
        '$1',
      )
      if (base) {
        await sendActionCard(client, chatId, {
          title: copy.title,
          template: 'blue',
          buttons: [{ text: '打开管理台', url: `${base}/admin`, primary: true }],
          body: `${copy.body}\n\n（你是平台管理员，这里进的是**管理台**，需要管理员密码。）`,
        }).catch(() => {})
        return
      }
    }
    if (!controlClient?.enabled) {
      await sendText(
        client,
        chatId,
        '配置中心暂未启用（控制面未接入），请联系管理员。',
      ).catch(() => {})
      return
    }
    try {
      // 先确保控制面有这个账号（顺带回填 openId/appId），再签免登链接
      await controlClient
        .issueMagicLink(ctx.uid, { name: ctx.name, openId: senderOpenId, appId: cred.appId })
        .catch(() => {})
      const url = await dashboardUrl()
      if (!url) throw new Error('取不到后台链接')
      await sendActionCard(client, chatId, {
        title: copy.title,
        template: 'blue',
        buttons: [{ text: '打开我的后台', url, primary: true }],
        body: copy.body,
      })
    } catch (err) {
      await sendText(
        client,
        chatId,
        `生成配置链接失败：${String(err.message || err).slice(0, 160)}`,
      ).catch(() => {})
    }
  }

  /**
   * 「授权好了吗」——网关层直接拿控制面真值回答（2026-07-26 加）。
   *
   * 为什么不交给助手：它在 bwrap 沙箱里，看不到控制面的用户记录，答不了这个
   * 问题；而「授权」这个词在本产品里被三方争用（平台补授权 / 订阅绑定 /
   * lark-cli 登录），它只对最后一个有工具，于是必然猜到那上面去——真机就这么
   * 翻车过：跑了 `lark-cli config init --new`，给了条无关链接，还挂了两个进程。
   */
  async function handleModelCommand(client, chatId) {
    // 「什么模型」网关代答（川哥 2026-08-03 拍板）：拿真值不过 LLM。
    // 配置意图（config.toml 钉定值）与最近实际调用（unified.jsonl 的
    // model changed 事件）**并示**——两值不一致本身就是排障信号（2026-08-03
    // resume 粘旧模型事故：trace 记 4.5、8 租户实际在 4.20 上跑了大半天）。
    // v1.50.2：端点模式下再说「xAI 通道」就是在骗人——请求实际打的是用户
    // 自己填的网关。通道这一行必须跟着绑定模式走。
    // v1.51.0：owner 的端点绑定不走 /internal/users（ctx 上没有这组字段），
    // 卡片现查控制面 meta。租户路径：局部变量=ctx 原值，语义零变化。
    let epMode = Boolean(ctx.endpointMode)
    let epHost = ctx.endpointHost || ''
    let epModel = ctx.grokEndpointModel || ''
    let epCw = Number(ctx.endpointContextWindow) || 0
    if (ctx.kind === 'owner' && (ctx.engine || 'grok') === 'grok' && controlClient?.enabled) {
      try {
        const m = await controlClient.fetchOwnerEndpoint()
        if (m?.ok && m.bound && m.model) {
          epMode = true
          epHost = m.host || ''
          epModel = m.model
          epCw = Number(m.contextWindow) || 0
        }
      } catch (err) {
        log('owner endpoint meta fail', String(err?.message || err).slice(0, 120))
      }
    }
    const engineChannel = epMode
      ? `自定义接口${epHost ? `（${epHost}）` : ''}`
      : { grok: 'xAI 通道', kimi: 'Kimi Code 订阅', zhipu: '智谱订阅', minimax: 'MiniMax 订阅' }[
          ctx.engine
        ] || String(ctx.engine || 'grok')
    const lines = [`- 引擎：H 引擎 · ${engineChannel}`]
    if (ctx.engine === 'kimi') {
      const km = await import('./lib/kimi-model.mjs')
      lines.push(`- 模型：${km.KIMI_MODEL_ALIAS}（provider ${km.KIMI_PROVIDER_MODEL}，订阅固定档）`)
    } else if (ctx.engine === 'zhipu' || ctx.engine === 'minimax') {
      lines.push(
        '- 模型：由订阅方模型目录动态选择（默认自动·最新）；当前选择与可选列表见后台「对话引擎」区',
      )
    } else {
      const grokHome = sandbox
        ? path.join(sandbox.userRootHost, '.grok')
        : path.join(process.env.HOME || '', '.grok')
      let pinned = null
      try {
        const toml = await fs.readFile(path.join(grokHome, 'config.toml'), 'utf8')
        pinned =
          (toml.match(/\[models\][^[]*/)?.[0] || '').match(
            /(?:^|\n)\s*default\s*=\s*"([^"]+)"/,
          )?.[1] || null
      } catch {}
      let actual = null
      let actualTs = null
      try {
        // unified.jsonl 会长到几十 MB——只读尾部 512KB 找最后一条 model changed
        const fh = await fs.open(path.join(grokHome, 'logs', 'unified.jsonl'), 'r')
        try {
          const size = (await fh.stat()).size
          const start = Math.max(0, size - 512 * 1024)
          const buf = Buffer.alloc(size - start)
          await fh.read(buf, 0, buf.length, start)
          for (const l of buf.toString('utf8').split('\n')) {
            if (!l.includes('model changed')) continue
            try {
              const e = JSON.parse(l)
              if (e?.ctx?.model) {
                actual = String(e.ctx.model)
                actualTs = e.ts || null
              }
            } catch {}
          }
        } finally {
          await fh.close()
        }
      } catch {}
      let whenCn = ''
      if (actualTs) {
        const t = Date.parse(actualTs)
        // 服务端存 UTC、用户在北京——裸切 ISO 会差 8 小时（时间显示老教训）
        if (Number.isFinite(t))
          whenCn = ` · ${new Date(t + 8 * 3600e3).toISOString().slice(5, 16).replace('T', ' ')}（北京时间）`
      }
      // v1.50.2 · 川哥定的验收标准是「后台设什么，bot 就用什么」。所以这里
      // **三个值并列**，让「一不一致」自己现形，而不是由平台断言一句「一致」：
      //   后台设置   = 控制面真源（端点模式在 grokEndpointModel，否则 grokModel）
      //   本机钉定   = 这台执行机 config.toml 的 [models] default
      //   最近实际调用 = grok 自己在 unified.jsonl 记的 model changed
      // 任何两者不同都必须显式标出来——只报一个值，说谎时没人看得见。
      const backendModel = (epMode ? epModel : ctx.grokModel) || ''
      const backendLabel = backendModel
        ? `${backendModel}（${ctx.kind === 'owner' ? '管理台设置' : '你在后台自选'}）`
        : `${pinned || '—'}（平台默认）`
      lines.push(`- 后台设置：${backendLabel}`)
      // v1.50.6 ·「本机钉定」（config.toml 的 [models] default）**只在 device 模式
      // 下才决定行为**。端点模式下 runner 每任务显式传 `-m <后台设置的模型>`，
      // 而 grok 的解析优先级是 CLI > env > config —— config 里写什么都被压过，
      // 它是个纯粹的中间态，且只在有真实任务时才被重写（命令代答不走任务路径，
      // 所以它必然滞后）。
      //
      // 川哥 2026-08-08 真机撞到：切模型后这一行卡在旧值上，把告警行也带了出来。
      // 拿一个**不影响结果**的值去报警，只会训练用户忽略告警——那比不显示更糟。
      // 所以端点模式下不展示它，判据也只比「后台设置 ↔ 最近实际调用」这两个
      // 真正决定与真正发生的值。
      if (!epMode) lines.push(`- 本机钉定：${pinned || '（读取失败）'}`)
      lines.push(`- 最近实际调用：${actual || '暂无记录'}${whenCn}`)
      if (epMode && epCw) {
        lines.push(`- 上下文窗口：${epCw} token（后台设置）`)
      }
      const compared = epMode
        ? [backendModel, actual].filter(Boolean)
        : [backendModel || pinned, pinned, actual].filter(Boolean)
      if (compared.length >= 2 && new Set(compared).size > 1) {
        lines.push(
          '',
          '⚠️ 上面几个值不一致：最近没发过消息则属正常（新设置从下一条消息起生效）；发过消息仍不一致请反馈管理员。',
        )
      }
    }
    lines.push(
      '',
      ctx.kind === 'owner'
        ? '可在管理台「Owner Bot 引擎」区查看或切换模型。'
        : '可在后台「对话引擎」区查看或切换模型（发「配置」获取后台入口）。',
    )
    await sendCard(client, chatId, {
      title: '🔎 引擎与模型',
      template: 'blue',
      body: lines.join('\n'),
    }).catch((err) => log('model card fail', String(err?.message || err).slice(0, 120)))
  }

  async function handleAuthCommand(client, chatId, text = '') {
    // 「已授权，你继续」类完成式：状态卡照答，但答完必须把被缺权拦住的原任务
    // 接上（2026-08-11 测试 bot 真机：用户授权完说继续，只收到状态卡，任务死在
    // 半路）。重试闭包在信箱里；过期(24h)只清不跑。
    const wantsResume = /已授权|授权好了|授权完成|继续/.test(String(text || ''))
    const pending = permissionWaits.forChat(chatId)
    if (pending.length && wantsResume) {
      await sendCard(client, chatId, {
        title: '▶️ 正在续跑刚才被权限拦住的任务',
        template: 'green',
        body: '收到。正在自动重新执行上一个因权限中断的任务，不用重新发送；如果权限仍有缺口，会再收到精确的申请卡。',
      }).catch(() => {})
      void Promise.resolve()
        .then(() => Promise.allSettled(pending.map(entry=>entry.resume())))
        .catch((e) => log('auth resume retry fail', `uid=${ctx.uid}`, String(e?.message || e).slice(0, 120)))
      return
    }
    if (ctx.kind !== 'user' || !controlClient?.enabled) {
      await sendText(client, chatId, '这个账号没有平台授权状态可查。').catch(() => {})
      return
    }
    let st
    try {
      st = await controlClient.fetchAuthStatus(ctx.uid)
      if (!st?.ok) throw new Error(st?.error || '取不到授权状态')
    } catch (err) {
      await sendText(
        client,
        chatId,
        `查授权状态失败：${String(err.message || err).slice(0, 140)}`,
      ).catch(() => {})
      return
    }
    const bindLine = (name, b) =>
      b.needRebind ? `${name}：已失效，需要重新绑定` : b.bound ? `${name}：已绑定` : `${name}：未绑定`
    const ok = st.addons.upToDate
    const lines = [
      ok
        ? '**机器人权限：已是最新，不用再操作。**'
        : '**机器人权限：还差一次确认。**',
      '',
      `- ${bindLine('xAI SuperGrok', st.xai)}`,
      `- ${bindLine('Kimi Code', st.kimi)}`,
      `- ${bindLine('智谱 GLM Coding Plan', st.zhipu)}`,
      `- ${bindLine('MiniMax Coding Plan', st.minimax)}`,
      `- 当前对话引擎：${
        { grok: 'Grok', kimi: 'Kimi', zhipu: 'GLM（智谱）', minimax: 'MiniMax' }[st.engine] || 'Grok'
      }`,
    ]
    if (!ok) {
      lines.push(
        '',
        st.addons.everGranted
          ? '平台新增了权限或事件订阅，需要你**本人再确认一次**才生效。点下面的按钮即可，不会新建应用。'
          : '你还没确认过机器人的权限。点下面的按钮完成即可。',
      )
    }
    const buttons = [
      ...(ok ? [] : [{ text: '去确认授权', url: st.upgradeUrl, primary: true }]),
      { text: '打开我的后台', url: st.dashboardUrl },
    ]
    // ⚠️ 不要写成 `.catch(() => {})` 后面无条件打「answered」——那条日志是我
    // 事后判断"用户到底收没收到"的唯一依据，发失败了还报 answered 就是骗自己。
    // （sendActionCard 内部发卡失败会自己降级发纯文本并记一行，两条合起来才
    //   还原得出真实结果。）
    try {
      await sendActionCard(client, chatId, {
        title: ok ? '授权状态：正常' : '授权状态：待确认',
        template: ok ? 'green' : 'orange',
        buttons,
        body: lines.join('\n'),
      })
      log('auth status answered', `uid=${ctx.uid}`, ok ? 'up-to-date' : 'stale')
    } catch (err) {
      log('auth status send fail', `uid=${ctx.uid}`, String(err.message || err).slice(0, 140))
    }
  }

  /** 免登后台链接（7 天可重复点）。缓存住，别每张卡片都去控制面签一次。 */
  let dashCache = { url: '', at: 0 }
  /**
   * @param {''|'memory'|'skills'} [to] 直达后台的哪一块。控制面 /go 只认这张
   *   写死的白名单（GO_SECTIONS），表外的值它会忽略 —— 故意不做成通用 next
   *   参数，省掉开放重定向这一整类问题。
   */
  async function dashboardUrl(to = '') {
    if (!controlClient?.enabled || ctx.kind !== 'user') return ''
    const age = Date.now() - dashCache.at
    let base = dashCache.url
    if (!base || age >= 6 * 24 * 3600 * 1000) {
      try {
        const r = await controlClient.issueAutoLogin(ctx.uid)
        dashCache = { url: r.url, at: Date.now() }
        base = r.url
      } catch (err) {
        log('autologin link fail', String(err.message || err).slice(0, 120))
        return ''
      }
    }
    if (!to) return base
    return `${base}${base.includes('?') ? '&' : '?'}to=${encodeURIComponent(to)}`
  }

  let skillProposalInFlight = false

  async function visibleSkillsForProposal() {
    if (!controlClient?.enabled || ctx.kind !== 'user') return []
    const listed = await controlClient.fetchSkills()
    const visible = (Array.isArray(listed?.skills) ? listed.skills : [])
      .filter((skill) =>
        skill.layer === 'platform' ||
        skill.layer === `user:${ctx.uid}` ||
        (ctx.org && skill.layer === `org:${ctx.org}`),
      )
      .slice(0, 80)
    const out = []
    for (const meta of visible) {
      try {
        const body = await controlClient.fetchSkillContent(meta.key)
        out.push({ ...meta, ...(body?.skill || {}) })
      } catch (error) {
        log('skill proposal content skip', meta.key, String(error?.message || error).slice(0, 100))
      }
    }
    return out
  }

  function skillProposalPreview(proposal) {
    const content = String(proposal.content || '')
    if (!content) return ''
    const marker = content.lastIndexOf('## 对话沉淀更新')
    const preview = marker >= 0 ? content.slice(marker) : content
    return preview.slice(0, 2800)
  }

  async function prepareSkillProposal({ force = false, focusLatest = false, requesterOpenId = '' } = {}) {
    if (!skillActionGateway || !sandbox?.userRootHost || skillProposalInFlight) return null
    skillProposalInFlight = true
    try {
      const days = Math.max(1, Math.min(30, Number(process.env.H_SKILL_REPEAT_DAYS || 7)))
      const minimum = Math.max(2, Math.min(10, Number(process.env.H_SKILL_REPEAT_MIN || 3)))
      const tasks = await collectRecentSuccessfulTasks(sandbox.userRootHost, { days })
      if (!tasks.length) return { ok: false, reason: '近 7 天还没有可分析的成功任务。先完成一次想沉淀的任务，再发「创建 Skill」。' }
      const skills = await visibleSkillsForProposal()
      const analyzed = analyzeSkillOpportunity({
        tasks,
        skills,
        uid: ctx.uid,
        force,
        focusLatest,
        minimum,
      })
      if (!analyzed.ok) return analyzed
      const cooldownDays = Math.max(1, Math.min(30, Number(process.env.H_SKILL_SUGGEST_COOLDOWN_DAYS || 7)))
      if (!force && !(await skillActionGateway.canSuggest(analyzed.patternId, {
        cooldownMs: cooldownDays * 24 * 60 * 60 * 1000,
        label: analyzed.label,
      }))) {
        return { ok: false, silent: true, reason: 'cooldown' }
      }
      const proposal = await skillActionGateway.create({ ...analyzed, requesterOpenId })
      return { ok: true, proposal }
    } finally {
      skillProposalInFlight = false
    }
  }

  async function sendSkillProposal(client, chatId, {
    force = false,
    focusLatest = false,
    requesterOpenId = cred.openId || '',
    receiveIdType = 'chat_id',
  } = {}) {
    const prepared = await prepareSkillProposal({ force, focusLatest, requesterOpenId })
    if (!prepared?.ok) {
      if (!prepared?.silent && force) {
        const url = await dashboardUrl('skills').catch(() => '')
        await sendActionCard(client, chatId, {
          title: '🧩 Skill 分析',
          template: 'blue',
          body: prepared?.reason || '暂时无法分析重复任务。',
          buttons: url ? [{ text: '打开 Skills 后台', url, primary: true }] : [],
        }, receiveIdType)
      }
      return null
    }
    const proposal = prepared.proposal
    const url = await dashboardUrl('skills').catch(() => '')
    const verb = proposal.action === 'create'
      ? '确认创建'
      : proposal.action === 'update'
        ? '确认更新'
        : proposal.action === 'fork_update'
          ? '确认复制并更新'
          : '确认直接使用'
    const preview = skillProposalPreview(proposal)
    const messageId = await sendActionCard(client, chatId, {
      title: '🧩 Skill 建议（请你确认）',
      template: proposal.action === 'use_existing' ? 'blue' : 'orange',
      body: [
        formatSkillProposalBody(proposal),
        ...(preview ? ['', '**正文 / 变更预览**', '```', preview, '```'] : []),
      ].join('\n'),
      buttons: [
        { text: verb, value: { cmd: 'skill_proposal_apply', proposalId: proposal.id }, primary: true },
        { text: '暂不处理', value: { cmd: 'skill_proposal_cancel', proposalId: proposal.id } },
        ...(url ? [{ text: '打开 Skills 后台', url }] : []),
      ],
    }, receiveIdType)
    if (messageId && !force) {
      await skillActionGateway.markSuggested(proposal.patternId, proposal.id, { label: proposal.label })
    }
    log('skill proposal delivered', `uid=${ctx.uid}`, proposal.action, proposal.id, `message=${messageId || 'fallback'}`)
    return proposal
  }

  async function waitForSkillInstalled(key, sha256, timeoutMs = 70_000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const status = await controlClient.fetchSkillStatus(key)
        if (status.sha256 === sha256 && status.installedSha === sha256) return { ok: true, status }
      } catch {
        // 下一轮重试；保存成功和状态取不到必须分开。
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000))
    }
    return { ok: false }
  }

  async function handleSkillProposalCardAction(client, chatId, data, cmd) {
    if (!skillActionGateway || ctx.kind !== 'user') {
      return { toast: { type: 'error', content: '当前 Bot 未启用 Skill 建议能力' } }
    }
    const openId = data?.operator?.open_id || data?.operator_id?.open_id || ''
    if (allow.size && (!openId || !allow.has(openId))) {
      log('skill proposal action deny', `uid=${ctx.uid}`, `by=${String(openId).slice(0, 12)}`)
      return { toast: { type: 'error', content: '没有权限操作这条 Skill 建议' } }
    }
    const proposalId = String(data?.action?.value?.proposalId || data?.action?.form_value?.proposalId || '')
    if (!proposalId) return { toast: { type: 'error', content: '建议参数缺失' } }
    const proposal = await skillActionGateway.read(proposalId)
    if (!proposal || !proposal.requesterOpenId || proposal.requesterOpenId !== openId) {
      log('skill proposal actor mismatch', `uid=${ctx.uid}`, proposalId, `by=${String(openId).slice(0, 12)}`)
      return { toast: { type: 'error', content: '只有生成这条建议的用户本人可以确认' } }
    }
    // 重复点击在这里就分流：刚成功的场景绝不能回「无法应用」（2026-08-06 真机反馈，
    // 用户点完没看到即时反馈会再点一次，收到误导文案以为失败了）。
    if (proposal.status !== 'pending') {
      const st = proposal.status
      if (st === 'applying') return { toast: { type: 'info', content: '⏳ 正在应用中，请稍候，完成后会发结果卡' } }
      if (st === 'applied' || st === 'unchanged') return { toast: { type: 'success', content: '✅ 这条建议已应用完成，不需要重复点击' } }
      if (st === 'cancelled') return { toast: { type: 'info', content: '这条建议此前已选择暂不处理，可重新发「创建 Skill」' } }
      if (st === 'failed') return { toast: { type: 'warning', content: '上次应用失败，请重新发「创建 Skill」生成新建议' } }
      if (st === 'stale') return { toast: { type: 'warning', content: '这条建议已因内容变化被拒绝，请重新发「创建 Skill」' } }
      return { toast: { type: 'warning', content: '这条建议已过期，请重新发「创建 Skill」' } }
    }
    const decision = cmd === 'skill_proposal_cancel' ? 'cancel' : 'apply'
    void (async () => {
      // 过程卡：写入+执行站点回读最长要等一分钟量级，toast 一闪即逝压不住
      // 这段空白；发一条真实消息，确保「已受理」一定送达。
      if (decision === 'apply') {
        await sendCard(client, chatId, {
          title: '⏳ 正在应用 Skill 建议',
          template: 'blue',
          body: '已收到确认，正在写入控制面并等待执行站点回读同版本。完成后会发结果卡，请不要重复点击。',
        }).catch(() => {})
      }
      const result = await skillActionGateway.decide(proposalId, decision, { operatorOpenId: openId })
      if (!result.ok) {
        if (result.error === 'proposal_not_pending' && ['applying', 'applied', 'unchanged'].includes(result.status)) {
          // 并发重复点击挤过了上面的 pending 检查：另一路正在发结果卡，这里静默。
          log('skill proposal duplicate click', proposalId, result.status)
          return
        }
        const text = result.error === 'stale'
          ? '这条建议生成后 Skill 已发生变化，为避免覆盖你的新内容，平台已拒绝旧建议。请重新发「创建 Skill」分析。'
          : result.error === 'proposal_expired'
            ? '这条建议已经过期，请重新发「创建 Skill」。'
            : '这条建议已经处理过或暂时无法应用。'
        await sendCard(client, chatId, { title: '⚠️ Skill 建议未应用', template: 'orange', body: text }).catch(() => {})
        return
      }
      if (result.status === 'cancelled') {
        await sendCard(client, chatId, { title: '已暂不处理', template: 'grey', body: '没有修改任何 Skill。之后仍可重新发「创建 Skill」分析。' }).catch(() => {})
        return
      }
      const proposal = result.proposal
      const url = await dashboardUrl('skills').catch(() => '')
      if (proposal.action === 'use_existing') {
        await sendActionCard(client, chatId, {
          title: '✅ 已确认复用已有 Skill',
          template: 'green',
          body: `将继续使用 \`${proposal.targetKey}\`，没有创建重复副本，也没有修改共享 Skill。`,
          buttons: url ? [{ text: '查看 Skills', url, primary: true }] : [],
        }).catch(() => {})
        return
      }
      const installed = await waitForSkillInstalled(proposal.appliedKey, proposal.appliedSha)
      await sendActionCard(client, chatId, {
        title: installed.ok ? '✅ Skill 已创建并生效' : '🟡 Skill 已保存，等待执行站点同步',
        template: installed.ok ? 'green' : 'orange',
        body: installed.ok
          ? [
              `Skill：\`${proposal.appliedKey}\``,
              `版本：\`${proposal.appliedSha.slice(0, 12)}\``,
              '控制面记录与执行站点安装版本已回读一致。',
            ].join('\n')
          : [
              `Skill：\`${proposal.appliedKey}\``,
              `版本：\`${proposal.appliedSha.slice(0, 12)}\``,
              '控制面已经保存，后台可见；执行站点尚未在等待窗口内回报相同 SHA，暂不宣称已生效。',
            ].join('\n'),
        buttons: url ? [{ text: '打开 Skills 后台', url, primary: true }] : [],
      }).catch(() => {})
    })().catch((error) => log('skill proposal action fail', proposalId, String(error?.message || error).slice(0, 140)))
    return { toast: { type: 'info', content: decision === 'apply' ? '正在安全写入并验证…' : '已取消' } }
  }

  /**
   * 需求 2：撞到飞书权限问题就主动推授权卡片。
   * 授权链接优先用**飞书自己在错误报文里给的**官方链接（见 feishu-permission）。
   * 同一类权限 30 分钟内只推一次，避免连续失败刷屏。
   * @returns {boolean} 是否确实是权限问题（是则调用方不用再发通用报错）
   */
  const permissionWaits = createLarkPermissionWaits()
  // 授权后续跑信箱（2026-08-11）：console 缺口场景不起 device flow、没有
  // onComplete 回调——用户在后台导入+审批完成后说「已授权，你继续」，网关
  // 代答只回了状态卡，原任务断在半路（测试 bot 真机实锤）。缺权失败时把
  // 重试闭包存这里，AUTH 代答命中完成式消息时取出续跑。内存态：重启丢失
  // = 退化为用户重发，可接受；取用时校验 24h TTL 防陈旧任务复活。
  async function maybeSendPermissionCard(client, chatId, err, { onAuthorized } = {}) {
    let notification
    try {
      const cls = classifyThrown(err)
      if (cls.kind === 'none') return false
      const key = JSON.stringify([cls.kind,cls.identity,cls.domain || '',[...cls.scopes].sort()])
      const {entry,fresh} = permissionWaits.join(chatId,key,onAuthorized)
      if (!fresh) return entry.ready
      notification = entry
      let userAuthUrl = ''
      let authGuidance = null
      const authPlan = authorizationPlanForPermission(cls)
      if (authPlan && larkAuthTarget && larkAuthBroker) {
        try {
          const flow = await larkAuthBroker.start({
            uid: larkAuthTarget.uid,
            userRoot: larkAuthTarget.userRoot,
            ...authPlan,
            onComplete: async ({ ok }) => {
              if (ok) {
                await sendCard(client, chatId, {
                  title: '✅ 飞书权限已生效，正在自动续跑',
                  template: 'green',
                  body: '平台已收到用户身份授权，正在自动重新执行刚才的任务；不用重新发送。',
                }).catch(() => {})
                // 窄流刚通、注意力在场——跟发「一次补齐」对账卡（不阻塞续跑）
                void followUpFullReauth(chatId)
                await entry.resume()
              } else {
                entry.discard()
                await sendCard(client, chatId, {
                  title: '⚠️ 飞书权限授权未完成',
                  template: 'orange',
                  body: '授权链接已过期或未完成。平台会在下一次检测到缺权时重新生成申请卡。',
                })
              }
            },
          })
          userAuthUrl = flow.url
          authGuidance = flow.guidance || null
        } catch (authErr) {
          log('permission user auth start fail', `uid=${larkAuthTarget.uid}`, String(authErr.message || authErr).slice(0, 120))
        }
      }
      const card = buildPermissionCard(cls, {
        appId: cred.appId,
        brand: cred.brand,
        dashboardUrl: await dashboardUrl(),
        userAuthUrl,
      })
      if (!card) throw Error('授权卡生成失败')
      const messageId = await sendActionCard(client, chatId, card)
      // 应用侧就没配的权限，点这张授权卡是拿不到的（2026-07-31 某租户连点三轮）。
      // 单独发一条把「为什么点了没用 + 去哪改 + 粘什么」说清楚，不改授权卡本身。
      entry.delivered(true)
      await deliverConsoleGuidance(chatId, authGuidance).catch(() => {})
      log(
        'permission card sent',
        cls.kind,
        cls.scopes.join(',') || `code=${cls.code}`,
        `message_id=${messageId || '(missing)'}`,
      )
      return true
    } catch (e) {
      notification?.discard()
      notification?.delivered(false)
      log('permission card fail', String(e.message || e).slice(0, 120))
      return false
    }
  }

  function runEvolveScript(script, args = []) {
    return new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [path.join(ROOT, 'scripts/evolve', script), ...args],
        {
          cwd: ROOT,
          env: process.env,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
      let out = ''
      let err = ''
      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM')
        } catch {
          /* */
        }
        resolve({ ok: false, out, err: err || 'timeout' })
      }, Number(process.env.EVOLVE_SCRIPT_TIMEOUT_MS || 300000))
      child.stdout.on('data', (d) => {
        out += d.toString()
      })
      child.stderr.on('data', (d) => {
        err += d.toString()
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve({ ok: code === 0, code, out, err })
      })
    })
  }

  async function maybeProactiveEvolveAdvise(
    client,
    receiveId,
    { role, force = false, receiveIdType = 'chat_id' } = {},
  ) {
    try {
      if (process.env.EVOLVE_ADVISOR_ENABLE === '0') return { ok: false, skipped: 'disabled' }
      if (ctx.kind === 'user' && (!ctx.uid || !sandbox?.userRootHost)) {
        log('evolve advisor skip', 'tenant_context_unavailable')
        return { ok: false, skipped: 'tenant_context_unavailable' }
      }
      const tenant = ctx.kind === 'user' && ctx.uid && sandbox?.userRootHost
      const score = tenant
        ? await scoreTenantEvolveReadiness(ROOT, ctx.uid, { days: 7 })
        : await scoreEvolveReadiness(ROOT, { days: 7 })
      const state = tenant
        ? await loadTenantEvolveState(sandbox.userRootHost)
        : await loadAdvisorState(ROOT)
      const gate = await shouldNotify(ROOT, score, state, { force })
      if (!gate.yes) {
        log('evolve advisor skip', gate.why, `score=${score.score}`)
        return { ok: false, skipped: gate.why }
      }
      const decisionId = randomUUID().slice(0, 12)
      // 覆盖 state.pending 之前先把旧提案记平账：新 decisionId 一写，旧卡片按钮
      // 就再也点不动了（decisionId 不匹配=已过期），此前旧提案文件却一直停在
      // pending，用户那次「接受」被静默作废。作废掉并在新卡上明说。
      const supersededAt = tenant && state.pending?.proposeOk && state.pending?.id
        ? await supersedeTenantProposal(sandbox.userRootHost, state.pending.id, { by: decisionId }).catch(() => '')
        : ''
      if (supersededAt) log('evolve proposal superseded', `old=${state.pending.id}`, `new=${decisionId}`)
      const pkg = tenant ? buildTenantDecisionPackage(score, { supersededAt }) : buildDecisionPackage(score)
      const body = tenant ? formatTenantDecisionCard(pkg) : formatDecisionCard(pkg)
      const scopedRole = tenant ? 'all' : (role || 'all')
      state.lastNotifyAt = new Date().toISOString()
      state.lastScore = score.score
      state.pending = { id: decisionId, at: state.lastNotifyAt, score: score.score, role: scopedRole }
      state.cooldownUntil = new Date(
        Date.now() + Number(process.env.EVOLVE_ADVISOR_COOLDOWN_MS || 86400000),
      ).toISOString()
      if (tenant) await saveTenantEvolveState(sandbox.userRootHost, state)
      else await saveAdvisorState(ROOT, state)
      const messageId = await sendActionCard(client, receiveId, {
        title: pkg.title,
        template: 'purple',
        body,
        buttons: evolveDecisionButtons({ decisionId, role: scopedRole }),
      }, receiveIdType).catch(() => sendText(client, receiveId, body.slice(0, 3500), receiveIdType))
      log('evolve advisor notified', `score=${score.score}`, `message_id=${messageId || '(missing)'}`)
      return { ok: Boolean(messageId), decisionId, messageId, role: scopedRole, score: score.score }
    } catch (e) {
      log('evolve advisor err', String(e.message || e).slice(0, 160))
      return { ok: false, error: String(e.message || e).slice(0, 200) }
    }
  }

  async function handleTenantEvolveDecision(client, chatId, dec) {
    const userRoot = sandbox?.userRootHost
    if (!ctx.uid || !userRoot) throw new Error('tenant evolve root unavailable')
    const state = await loadTenantEvolveState(userRoot)
    if (dec.kind === 'skip') {
      state.lastUserDecision = 'skip'
      state.cooldownUntil = new Date(Date.now() + Number(process.env.EVOLVE_ADVISOR_COOLDOWN_MS || 86400000) * 2).toISOString()
      state.pending = null
      await saveTenantEvolveState(userRoot, state)
      await sendCard(client, chatId, {
        title: '暂不进化', template: 'grey',
        body: '已记录。冷却期内不再主动打扰；下一次达到门槛时会重新给出可点击的建议卡。',
      })
      return
    }
    if (dec.kind === 'agree') {
      const decisionId = dec.decisionId || state.pending?.id || randomUUID().slice(0, 12)
      await sendCard(client, chatId, {
        title: '🧬 正在生成你的助手进化提案', template: 'wathet',
        body: '只分析当前 Bot 的任务成败、耗时与失败类型，不读取对话正文；生成后仍需你再次点击“应用提案”。',
      }).catch(() => {})
      const made = await createTenantEvolveProposal({ bridgeRoot: ROOT, uid: ctx.uid, userRoot, decisionId })
      state.lastUserDecision = 'agree'
      state.pending = { id: decisionId, at: new Date().toISOString(), role: 'all', proposeOk: true }
      await saveTenantEvolveState(userRoot, state)
      await sendActionCard(client, chatId, {
        title: '提案已生成 · 等待你拍板',
        // 证据弱的提案不要用绿色卡冒充「已验证」——颜色本身就是一种断言
        template: made.proposal.evidence?.weak ? 'orange' : 'green',
        body: [
          '建议只会追加到你自己的“行为规则”中；应用前自动建立快照，写后回读验证，失败会尝试回滚。',
          '',
          // 证据强度在应用这一步再说一次：建议卡可能是几分钟前看的
          made.proposal.evidence?.note || '',
          '',
          ...made.proposal.additions.map((line) => `- ${line}`),
        ].filter((line, i, all) => !(line === '' && all[i - 1] === '')).join('\n'),
        buttons: evolveProposalButtons({ decisionId, role: 'all' }),
      })
      return
    }
    if (dec.kind === 'apply') {
      const decisionId = dec.decisionId || state.pending?.id || ''
      const result = await applyTenantEvolveProposal({ uid: ctx.uid, userRoot, decisionId, log })
      state.lastUserDecision = 'apply'
      if (result.ok) state.pending = null
      await saveTenantEvolveState(userRoot, state)
      await sendCard(client, chatId, {
        title: result.ok ? '进化应用完成' : '进化应用未完成',
        template: result.ok ? 'green' : 'orange',
        body: result.ok
          ? result.changed
            ? `已把 ${result.additions} 条改进写入你的行为规则，并完成读回验证。快照版本：${result.snapshotVersion || '已建立'}。`
            : '这些规则已经存在，没有重复叠加。'
          : `未应用：${result.error || '未知错误'}${result.rolledBack ? '；已尝试恢复到应用前快照。' : ''}`,
      })
    }
  }

  async function handleEvolveDecision(client, chatId, dec) {
    if (ctx.kind === 'user') return handleTenantEvolveDecision(client, chatId, dec)
    const state = await loadAdvisorState(ROOT)
    if (dec.kind === 'skip') {
      state.lastUserDecision = 'skip'
      state.cooldownUntil = new Date(
        Date.now() + Number(process.env.EVOLVE_ADVISOR_COOLDOWN_MS || 86400000) * 2,
      ).toISOString()
      state.pending = null
      await saveAdvisorState(ROOT, state)
      await sendCard(client, chatId, {
        title: '暂不进化',
        template: 'grey',
        body: '已记录。冷却期内不再主动打扰；下一次达到门槛时会重新给出可点击的建议卡。',
      })
      return
    }
    if (dec.kind === 'agree') {
      const role = dec.role || 'all'
      await sendCard(client, chatId, {
        title: '🧬 开始生成进化提案（仍不自动应用）',
        template: 'wathet',
        body: `身份范围：**${role}**\n正在 mine + propose…`,
      }).catch(() => {})
      const r = await runEvolveScript('run-evolve.mjs', [
        '--role',
        role,
        '--days',
        '7',
      ])
      state.lastUserDecision = 'agree'
      const decisionId = dec.decisionId || state.pending?.id || randomUUID().slice(0, 12)
      state.pending = {
        id: decisionId,
        at: new Date().toISOString(),
        role,
        proposeOk: r.ok,
      }
      await saveAdvisorState(ROOT, state)
      await sendActionCard(client, chatId, {
        title: r.ok ? '提案已生成 · 等待你拍板' : '提案生成异常',
        template: r.ok ? 'green' : 'orange',
        body: [
          r.ok
            ? '已写入 `workspace/evolve/proposals/`。'
            : `失败：${(r.err || r.out || '').slice(0, 400)}`,
          '',
          r.ok ? '可直接点击下方按钮应用、查看详情或忽略。' : '请查看详情后再决定是否重试。',
          '',
          '```',
          (r.out || '').slice(0, 1200),
          '```',
        ].join('\n'),
        buttons: r.ok
          ? evolveProposalButtons({ decisionId, role })
          : evolveDecisionButtons({ decisionId, role }),
      })
      return
    }
    if (dec.kind === 'apply') {
      const propDir = path.join(ROOT, 'workspace/evolve/proposals')
      let files = []
      try {
        files = (await fs.readdir(propDir))
          .filter((f) => f.endsWith('.md'))
          .map((f) => path.join(propDir, f))
      } catch {
        files = []
      }
      // newest first
      const stats = await Promise.all(
        files.map(async (f) => ({ f, m: (await fs.stat(f)).mtimeMs })),
      )
      stats.sort((a, b) => b.m - a.m)
      const pending = []
      for (const { f } of stats) {
        const text = await fs.readFile(f, 'utf8')
        // 跳过一切非 pending 终态：applied（已生效）与 duplicate（被内容去重
        // 拦下，F6a）。只看 applied 会让重复提案永远占住待应用窗口。
        if (!/status:\s*pending/i.test(text)) continue
        pending.push(f)
        if (pending.length >= 3) break
      }
      if (!pending.length) {
        await sendCard(client, chatId, {
          title: '无待应用提案',
          template: 'grey',
          body: '请先点击 **接受建议** 生成 proposals，或检查 `workspace/evolve/proposals/`。',
        })
        return
      }
      await sendCard(client, chatId, {
        title: `应用 ${pending.length} 份提案…`,
        template: 'wathet',
        body: pending.map((f) => path.basename(f)).join('\n'),
      }).catch(() => {})
      const results = []
      for (const f of pending) {
        const r = await runEvolveScript('apply.mjs', [
          '--file',
          f,
          '--yes',
        ])
        // 从 apply 的 stdout JSON 里取 error 码，让卡片能区分「真失败」与
        // 「被去重拦下」——同样是 FAIL，处置方式完全不同
        let why = ''
        try {
          const parsed = JSON.parse(r.out || '{}')
          if (parsed?.error) why = String(parsed.error)
        } catch {
          /* 非 JSON 输出（脚本异常）：留空，下面按普通 FAIL 显示 */
        }
        results.push({ file: path.basename(f), ok: r.ok, why, out: (r.out || '').slice(0, 400) })
      }
      // eval always
      const ev = await runEvolveScript('eval-skills.mjs', [])
      state.lastUserDecision = 'apply'
      state.pending = null
      await saveAdvisorState(ROOT, state)
      await sendCard(client, chatId, {
        title: '进化应用结果',
        template: results.every((x) => x.ok) && ev.ok ? 'green' : 'orange',
        body: [
          ...results.map((x) => {
            if (x.ok) return `- ${x.file}: OK`
            const label = {
              duplicate_content: 'FAIL（内容重复，已应用过 → 跳过）',
              eval_failed_rolled_back: 'FAIL（回归检查未过，已自动回滚）',
              eval_failed_rolled_back_partial: 'FAIL（已回滚，但记账未完全撤销，需人工对齐）',
              eval_failed_rollback_failed: '⚠️ 回滚失败（补丁仍在生效，需人工处置）',
              no_trusted_baseline: 'FAIL（无可信回滚点，未改动任何配置）',
              unknown_role: 'FAIL（提案 role 不合法）',
              busy: 'FAIL（另一个 apply 正在运行）',
            }[x.why]
            return `- ${x.file}: ${label || `FAIL${x.why ? `（${x.why}）` : ''}`}`
          }),
          '',
          `eval-skills: ${ev.ok ? 'PASS' : 'FAIL'}`,
          '```',
          (ev.out || '').slice(0, 800),
          '```',
        ].join('\n'),
      })
    }
  }

  async function handleEvolveCardAction(
    client,
    receiveId,
    data,
    cmd,
    { receiveIdType = 'chat_id', captureResult = false } = {},
  ) {
    if (ctx.kind === 'user' && (!ctx.uid || !sandbox?.userRootHost)) {
      log('evolve card action deny', cmd, 'tenant_context_unavailable')
      return { toast: { type: 'error', content: '当前租户上下文不可用，请稍后重试' } }
    }
    const operatorOpenId = String(
      data?.operator?.open_id || data?.operator_id?.open_id || '',
    )
    const value = data?.action?.value || data?.action?.form_value || {}
    const tenant = ctx.kind === 'user' && ctx.uid && sandbox?.userRootHost
    const state = tenant
      ? await loadTenantEvolveState(sandbox.userRootHost)
      : await loadAdvisorState(ROOT)
    const resolved = resolveEvolveCardAction({
      kind: ctx.kind,
      allow,
      operatorOpenId,
      value,
      pending: state.pending,
      cmd,
    })
    if (!resolved.ok) {
      return { toast: { type: resolved.type, content: resolved.content } }
    }
    if (cmd === 'evolve_detail') {
      const sendDetail = async () => {
        const score = tenant
          ? await scoreTenantEvolveReadiness(ROOT, ctx.uid, { days: 7 })
          : await scoreEvolveReadiness(ROOT, { days: 7 })
        const pkg = tenant ? buildTenantDecisionPackage(score) : buildDecisionPackage(score)
        const proposal = tenant && state.pending?.id
          ? await readTenantEvolveProposal(sandbox.userRootHost, state.pending.id)
          : null
        const body = tenant
          ? [formatTenantDecisionCard(pkg), ...(proposal?.additions?.length ? ['', '**当前待应用提案**', ...proposal.additions.map((line) => `- ${line}`)] : [])].join('\n')
          : formatDecisionCard(pkg)
        return sendActionCard(client, receiveId, {
          title: '进化建议详情',
          template: 'purple',
          body,
          buttons: state.pending?.proposeOk
            ? evolveProposalButtons({
                decisionId: resolved.decisionId,
                role: resolved.role,
              })
            : evolveDecisionButtons({
              decisionId: resolved.decisionId,
              role: resolved.role,
            }),
        }, receiveIdType)
      }
      if (captureResult) {
        const messageId = await sendDetail()
        return { toast: { type: 'info', content: '已发送详细说明' }, messageId }
      }
      void sendDetail().catch((err) =>
        log('evolve detail card fail', String(err.message || err).slice(0, 140)),
      )
      return { toast: { type: 'info', content: '已发送详细说明' } }
    }
    state.pending = {
      ...state.pending,
      inFlight: cmd,
      inFlightAt: new Date().toISOString(),
    }
    if (tenant) await saveTenantEvolveState(sandbox.userRootHost, state)
    else await saveAdvisorState(ROOT, state)
    void handleEvolveDecision(client, receiveId, resolved.decision).catch(async (err) => {
      log('evolve card action fail', cmd, String(err.message || err).slice(0, 140))
      const latest = tenant
        ? await loadTenantEvolveState(sandbox.userRootHost).catch(() => state)
        : await loadAdvisorState(ROOT).catch(() => state)
      if (latest.pending?.id === resolved.decisionId) {
        latest.pending = { ...latest.pending, inFlight: null, inFlightAt: null }
        if (tenant) await saveTenantEvolveState(sandbox.userRootHost, latest).catch(() => {})
        else await saveAdvisorState(ROOT, latest).catch(() => {})
      }
    })
    return {
      toast: {
        type: 'success',
        content: cmd === 'evolve_accept'
          ? '已接受，正在生成提案'
          : cmd === 'evolve_apply'
            ? '正在应用提案并执行回归检查'
            : '已忽略本次建议',
      },
    }
  }

  // H-P1.3：user app 的引擎进程跑进 bwrap OS 沙箱（挂载矩阵只含用户树 +
  // 只读平台层，owner 路径物理不可达）。owner sandbox=null = spawn 零变化。
  // D1：user 属于某 org → 挂 L1 组织层 skills（/srv/h-platform/orgs/<org>）。
  const sandbox =
    ctx.kind === 'user'
      ? await resolveSandboxSpec(ctx, {
          orgHost: ctx.org
            ? path.join(process.env.H_ORGS_ROOT || '/srv/h-platform/orgs', ctx.org)
            : null,
        })
      : null
  const onceReminderUids = parseOnceReminderUidAllowlist(process.env.H_ONCE_REMINDER_UIDS)
  const onceRemindersEnabled = process.env.H_ONCE_REMINDERS !== '0' &&
    (!onceReminderUids || onceReminderUids.has(ctx.uid))
  const sharedRoot = process.env.H_SHARED_ROOT || '/srv/h-platform/shared'
  const scheduleCliHost = sandbox && onceRemindersEnabled
    ? await ensureScheduleCliInstalled({
        sourceFile: path.join(ROOT, 'scripts', 'h-schedule.mjs'),
        sharedRoot,
        log,
      }).catch((error) => {
        log('schedule cli install fail', `uid=${ctx.uid}`, String(error?.message || error).slice(0, 140))
        return ''
      })
    : ''
  const scheduleGateway = sandbox && ctx.uid && onceRemindersEnabled
    ? await startScheduleActionGateway({
        uid: ctx.uid,
        userRoot: sandbox.userRootHost,
        controlClient,
        log,
      }).catch((error) => {
        log('schedule action gateway disabled', `uid=${ctx.uid}`, String(error?.message || error).slice(0, 140))
        return null
      })
    : null
  const skillProposalUids = parseSkillProposalUidAllowlist(process.env.H_SKILL_PROPOSAL_UIDS)
  const skillProposalsEnabled = process.env.H_SKILL_PROPOSALS !== '0' &&
    (!skillProposalUids || skillProposalUids.has(ctx.uid))
  const skillActionGateway = sandbox && ctx.uid && controlClient?.enabled && skillProposalsEnabled
    ? createSkillActionGateway({
        uid: ctx.uid,
        userRoot: sandbox.userRootHost,
        controlClient,
        log,
      })
    : null
  // per-App runner：user app 注入受限 roots + 租户专属提醒 socket。socket 位于
  // 用户自己的根目录，别的租户在 bwrap 里物理不可见；控制面 token 不进沙箱。
  const runnerExtraEnv =
    ctx.kind === 'user' &&
    Array.isArray(ctx.allowedRoots) &&
    ctx.allowedRoots.length
      ? {
          GROK_ALLOWED_ROOTS: ctx.allowedRoots.join(':'),
          BRIDGE_ENGINE: ctx.engine,
          ...(scheduleGateway && scheduleCliHost
            ? {
                H_SCHEDULE_SOCKET: sandbox.runtime === 'native'
                  ? scheduleGateway.socketPath
                  : path.join(sandbox.home, '.h-s'),
                H_SCHEDULE_CLI: sandbox.runtime === 'native'
                  ? scheduleCliHost
                  : '/shared/bin/h-schedule',
              }
            : {}),
        }
      : {}
  if (ctx.kind === 'user' && ctx.uid) {
    runtimeByUid.set(ctx.uid, {
      mode: sandbox?.runtime || 'native',
      executionSite: ctx.executionSite || process.env.H_EXECUTION_SITE || '',
    })
  }
  // owner 的家目录取自环境，**不再兜底成写死的 /home/chuan**：那个值只在 dev198
  // 恰好正确，换台机器（如 Mini 的 /Users/...）就会静默指向一个不存在的路径，
  // 而「长得像真值的兜底值」出错时不会报错，只会安静地做错事。
  // 取不到就让它是空的，下面显式记一条日志——宁可看得见地跳过，不要看不见地跑偏。
  const larkAuthTarget = ctx.kind === 'user' && sandbox?.userRootHost
    ? { uid: ctx.uid, userRoot: sandbox.userRootHost }
    : ctx.kind === 'owner'
      ? { uid: 'owner', userRoot: process.env.H_OWNER_ROOT || process.env.HOME || '' }
      : null
  if (larkAuthTarget && !larkAuthTarget.userRoot) {
    log('lark auth skipped', `uid=${larkAuthTarget.uid}`, 'userRoot 未知（H_OWNER_ROOT / HOME 均为空）')
  }
  let larkCliReady = false
  if (larkAuthTarget) {
    try {
      const larkCli = await ensureLarkCliConfig({
        userRoot: larkAuthTarget.userRoot,
        appId: cred.appId,
        appSecret: cred.appSecret,
        brand: cred.brand,
        log,
      })
      larkCliReady = larkCli.ready
    } catch (err) {
      larkCliReady = false
      log('lark-cli config scaffold fail', `uid=${larkAuthTarget.uid}`, String(err?.message || err).slice(0, 160))
    }
  }
  // F4：装配即归档——ensure* 马上要改写托管块，先把「上一次会话结束时」的
  // 配置面存档（内容没变是 no-op，一次 hash 而已）。改坏了用户随时「快照」回退。
  if (sandbox) {
    await maybeSnapshot(sandbox.userRootHost, { trigger: 'auto', log }).catch((err) =>
      log('auto snapshot fail', String(err?.message || err).slice(0, 140)),
    )
  }
  if (sandbox) {
    // 所有 BYOS 用户共用同一套可编辑配置契约，不再按引擎补一部分：
    // SOUL / 全局约定 / 工作区约定 / 行为规则缺一不可，且只补缺失不覆盖人工编辑。
    await ensureProfileScaffold(ctx.uid, { log })
    // P2a（契约 2026-08-03.5）：lark-cli 身份策略钉死 strict-mode=user——
    // 引擎无关（lark-cli 对所有引擎沙箱可见），每任务自愈配置漂移。
    // fail-open：失败只 log，不阻断任务。
    await ensureLarkStrictMode(sandbox, { log })
    // P0b（契约 2026-08-03.7）：租户 grok 主模型钉死 + 池校验——scaffold 曾钉死
    // 已下架的 grok-code-fast-1，CLI 静默 fallback 到非推理档（实测全租户
    // grok-4.20-non-reasoning，owner 却是 grok-4.5）。钉定结果挂 sandbox，
    // grok-runner 的 trace task_begin 记实际模型（此前恒 null，平台零观测）。
    if ((sandbox.engine || 'grok') === 'grok') {
      // v1.50.2：端点模式下用户的选择在 grokEndpointModel 里。用 ctx.grokModel
      // 会拿到空值 → 回退平台默认 grok-4.5，而 runner 的 `-m` 走的是端点模型：
      // 只有「用户恰好也选了 grok-4.5」时两者才一致，选 gpt-5.5 就会出现
      // config 钉 grok-4.5 / 实际跑 gpt-5.5 / 卡片报 grok-4.5 三处三个样。
      //
      // 2026-09-22：这里只是启动时的第一次。后台改模型走的是不重启的热补丁，所以
      // 每任务入口（runTask）和热补丁分支都会再调 syncGrokModelPin——只钉这一次的
      // 话，用户在后台改了模型要等下次平台重启才真生效（真机：川哥切 4.7 后照跑 4.6）。
      await syncGrokModelPin(sandbox, ctx, { log })
    }
    if (sandbox.engine === 'kimi') {
      await ensureUserKimiScaffold(sandbox, { log })
      // ②（2026-07-27）kimi 记忆+人设补齐——照 omp 成熟三件套：
      // 实例 provision → MCP 注入 $KIMI_CODE_HOME/mcp.json → SOUL/方法论/记忆指引
      // 进 workspace/AGENTS.md 托管块（kimi 原生读 cwd AGENTS.md）。
      // 此前「kimi 无 MCP 机制」的断言已证伪：kimi-code 官方文档
      // customization/mcp 明确支持 $KIMI_CODE_HOME/mcp.json（url+headers）。
      // 失败不阻断连接——记忆/人设是增益能力，不该让用户连不上 Bot。
      try {
        if (process.env.H_USER_MEMORY !== '0') {
          const mem = await ensureUserMemory(ctx.uid, { root: ROOT, log })
          if (mem) {
            await ensureKimiMemoryMcp(sandbox, { ...mem, log })
            // 无 grok 同步腿 → wiki 记忆文件要自己建，否则捕获/播种 no-target 空转
            await ensureMemoryScaffold(ctx.uid, mem, {
              name: ctx.name || '',
              org: ctx.orgLabel || ctx.org || '',
              log,
            }).catch((err) => log('memory scaffold fail', String(err.message || err).slice(0, 140)))
          }
        }
        // 顺序：先 MCP 后托管块——h-mem 块按 mcp.json 是否存在决定要不要教工具
        await ensureAgentsBlocks(sandbox, { log })
      } catch (err) {
        log('kimi harness fail', String(err.message || err).slice(0, 140))
      }
    } else if (isOmpEngine(sandbox.engine)) {
      // omp（智谱/MiniMax）平台 harness（2026-07-26 川哥真机抓出欠账后补齐）：
      // SOUL 人格/方法论/记忆指引 → workspace/AGENTS.md 托管块（引擎无关层，
      // omp 实测在读）；记忆检索 → ai-memory MCP 注入 ~/.omp/agent/mcp.json
      //（写入侧本就走网关层 captureExchange，引擎无关）。失败不阻断连接。
      try {
        if (process.env.H_USER_MEMORY !== '0') {
          const mem = await ensureUserMemory(ctx.uid, { root: ROOT, log })
          if (mem) {
            await ensureOmpMemoryMcp(sandbox, { ...mem, log })
            // ②（2026-07-27）omp 同款缺口一并补：无 grok 同步腿则 wiki 记忆
            // 文件不存在，captureExchange 恒 no-target——scaffold 建出来才有落点
            await ensureMemoryScaffold(ctx.uid, mem, {
              name: ctx.name || '',
              org: ctx.orgLabel || ctx.org || '',
              log,
            }).catch((err) => log('memory scaffold fail', String(err.message || err).slice(0, 140)))
          }
        }
        await ensureAgentsBlocks(sandbox, { log })
      } catch (err) {
        log('omp harness fail', String(err.message || err).slice(0, 140))
      }
    } else if (sandbox.engine === 'antigravity') {
      if (!ctx.uid || sandbox.uid !== ctx.uid || ctx.executionSite !== 'dev198') throw new Error('Antigravity 席位归属不匹配')
    } else {
      await ensureUserGrokScaffold(sandbox, { log })
      // P1（契约 2026-08-03.4）：下发 Stop 验证门 hook——写后未读/零调用交付
      // 声明在 CLI 收尾前被拦，理由喂回模型自纠。失败不阻断（fail-open）。
      await ensureUserGrokHooks(sandbox, { log })
      // H-P3.5：存量用户 config 的 [memory] enabled=false → true（写侧管线）。
      await ensureGrokMemoryEnabled(sandbox, { log })
      // H-P3.1：拉起该用户专属的 ai-memory 实例并挂成沙箱内 MCP。
      // 失败不阻断——记忆是增益能力，不该让用户连不上 Bot。
      if (process.env.H_USER_MEMORY !== '0') {
        const mem = await ensureUserMemory(ctx.uid, { root: ROOT, log })
        if (mem) {
          await ensureUserMemoryMcp(sandbox, { ...mem, log })
          // 自动捕获：把 ai-memory 自路由指令装进 AGENTS.md（见 memory-routing.mjs
          // 里的取舍说明——沙箱内跑不了 hooks，改走指令式自路由）
          await ensureMemoryRouting(sandbox, { ...mem, log })
        }
        // H-P6：把「项目记忆 / 全局记忆」的英文空壳换成中文骨架，并把既往
        // 对话里值得长期记住的点回填进去 —— 否则用户进后台看到的是一段
        // 「This file is automatically managed by ...」的英文模板，等同于空。
        // 幂等且只动**确认没有真内容**的文件（looksUnseeded 是红线，有单测锁）。
        await ensureMemorySeed(ctx.uid, {
          name: ctx.name || '',
          org: ctx.orgLabel || ctx.org || '',
          log,
        }).catch((err) => log('memory seed fail', String(err.message || err).slice(0, 140)))
      }
    }
    log(
      'sandbox enabled',
      `uid=${sandbox.uid}`,
      `engine=${sandbox.engine}`,
      `bwrap=${sandbox.bwrapBin}`,
      `userRoot=${sandbox.userRootHost}`,
    )
    if (!controlClient?.enabled) {
      log(
        'control client disabled',
        'H_CONTROL_URL/H_CONTROL_TOKEN 未配置 — user app 无 BYOS 凭据来源',
      )
    }
  }
  const runnerWorkerKey = createHash('sha256').update(deliveryScope).digest('hex')
  await runnerWorkerClient.registerApp(runnerWorkerKey, {
    ...(ctx.kind === 'user' && ctx.engine === 'grok' ? { boundOpenId: cred.openId || '' } : {}),
    engine: ctx.engine,
    ...(ctx.engine === 'antigravity' ? { executionSite:ctx.executionSite, appId:cred.appId, boundOpenId:cred.openId } : {}),
    uid: ctx.kind === 'user' ? ctx.uid : '',
    // v1.51.0：runner-worker 据此给 owner（sandbox=null）也建凭据通道
    // （uid='owner' → /internal/creds/owner，管理台绑定的自定义端点）。
    // 只传 kind 这一个标量，不给 owner 造 sandbox——那会连带打开 model pin /
    // scaffold / 记忆一整串 if (sandbox) 分支，违反 owner 零影响铁律。
    kind: ctx.kind,
    sandbox,
    extraEnv: runnerExtraEnv,
    sessionMapPath: ctx.sessionMapPath,
  })
  if (sandbox) liveSandboxSpecs.set(runnerWorkerKey, sandbox)
  const runnerAdapter = runnerWorkerClient.forApp(runnerWorkerKey)
  const egressHealth = egress.forEngine(ctx.engine)
  if (egressHealth === egress.antigravity && egressHealth.start()) {
    log('egress probe started', 'engine=antigravity', `target=${egressHealth.snapshot().target}`)
  }
  const runnerRpc = createRunnerRpc({
    root: process.env.H_RUNNER_RPC_ROOT || path.join(ROOT, 'workspace', '.runner-rpc'),
    eventStore: durableEventStore,
    worker: runnerAdapter,
    maxPending: Number(process.env.H_RUNNER_RPC_MAX_PENDING || Math.max(8, parallelPolicy.cap * 4)),
    timeoutMs: Number(process.env.H_RUNNER_RPC_TIMEOUT_MS || 40 * 60_000),
    log,
    dispatchHold,
    egressHealth,
  })
  const runTask = async (prompt, options = {}) => {
    // 2026-09-22 · 每任务重钉模型。订阅模式下 runner 的 `-m` 只读租户 config.toml
    // 的钉定值，钉定此前只在 startApp 写一次；v1.50.5 起后台改模型是不重启的热补丁，
    // 于是改了也要等下次平台重启才生效，「什么模型」卡片却承诺「下一条消息起生效」
    // （真机 2026-09-22：川哥 08:37 切 grok-4.7，08:46 任务与 08:51 定时任务仍跑 4.6）。
    // 定时任务也走这里（runScheduledTask → runTask），一并覆盖。fail-open：钉定内部
    // 吞错只 log，这里再兜一层，绝不因为钉定失败把任务拦下。
    if (sandbox && (ctx.engine || 'grok') === 'grok') {
      await syncGrokModelPin(sandbox, ctx, { log }).catch((err) =>
        log('grok model pin sync fail', `uid=${ctx.uid || '?'}`, String(err?.message || err).slice(0, 120)),
      )
    }
    const runnerTaskId = String(options.runnerTaskId || randomUUID()).slice(0, 128)
    const requestId = String(options.runnerRpcRequestId || randomUUID()).slice(0, 128)
    const requestTimeoutMs = estimateRunnerRpcTimeoutMs(prompt, {
      engine: ctx.engine,
      taskMode: options.taskMode,
      hasMedia: options.hasMedia,
      minimumMs: Number(process.env.H_RUNNER_RPC_TIMEOUT_MS || 40 * 60_000),
    })
    return runnerRpc.call(
      deliveryScope,
      {
        requestId,
        taskId: runnerTaskId,
        method: 'runText',
        args: { prompt, options: { ...options, runnerTaskId, ...(options.segmentedDocument ? { segmentedDocument: null, replayable: false } : {}) } },
        timeoutMs: requestTimeoutMs,
      },
      { volatileArgs: { prompt, options: { ...options, runnerTaskId } } },
    )
  }

  const newSessionJobs = new Map()

  function queueNewSessionCommand({ sessionKey, chatId, cwd, role = 'leader', reason, resetMarker, seatDelivery }) {
    const existing = newSessionJobs.get(sessionKey)
    if (existing) return { job: existing.job, statusCardId: existing.statusCardId, started: false }
    sessionRuntime.stop(sessionKey)
    sessionRuntime.bumpGeneration(sessionKey)
    // 点击瞬间先出「处理中」状态卡（CLI 验证要 10-20s，不能让用户对着静默黑盒
    // 猜「是创建了还是失败了」）。发卡失败只降级为无状态卡（老体验），不阻断主链。
    const statusCardId = sendCard(client, chatId, {
      title: '⏳ 正在创建新会话',
      template: 'blue',
      body: [
        `已受理。正在启动 ${engineCliLabel(ctx.engine)}并完成新会话初始化，约需 10-20 秒…`,
        '完成后本卡片会更新为最终结果。',
      ].join('\n'),
      updateMulti: true,
    }).catch((err) => {
      log('new session status card fail', String(err?.message || err).slice(0, 140))
      return ''
    })
    const queued = sessionQueue.enqueue(sessionKey, () =>
      executeNewSessionCommand({
        engine: ctx.engine,
        sessionKey,
        chatId,
        cwd,
        role,
        reason,
        resetMarker,
        seatDelivery,
        mapStore,
        sessionRuntime,
        runTask,
        appendHistory,
        historyDir: historyRoot(cwd),
        onStage: (stage) => {
          if (stage !== 'spawned') return
          void statusCardId
            .then((mid) =>
              mid
                ? updateCard(client, mid, {
                    title: '🚀 H 引擎已启动',
                    template: 'blue',
                    body: `${engineCliLabel(ctx.engine)}已实际启动，正在初始化新会话…`,
                  })
                : null,
            )
            .catch((err) =>
              log('new session stage card fail', String(err?.message || err).slice(0, 140)),
            )
        },
      }),
    )
    const entry = {}
    entry.statusCardId = statusCardId
    entry.job = Promise.resolve(queued).finally(() => {
      if (newSessionJobs.get(sessionKey) === entry) newSessionJobs.delete(sessionKey)
    })
    newSessionJobs.set(sessionKey, entry)
    return { job: entry.job, statusCardId, started: true }
  }

  async function sendNewSessionResult({ chatId, job, statusCardId = null, title = '🆕 新会话已就绪' }) {
    const status = Promise.resolve(statusCardId).catch(() => '')
    let result
    try {
      result = await job
    } catch (error) {
      const statusMid = await status
      log('new session cli fail', String(error?.message || error).slice(0, 160))
      // 失败：状态卡改终态（清掉悬空的「创建中」）+ 另发新消息强提醒——
      // 用户可能已切走，patch 不产生推送，失败必须有提醒。
      if (statusMid) {
        await updateCard(client, statusMid, {
          title: '⚠️ 新会话未开启',
          template: 'orange',
          body: '创建未成功，原会话已保留。详见下方消息。',
        }).catch((err) =>
          log('new session fail-state card update fail', String(err?.message || err).slice(0, 120)),
        )
      }
      await sendCard(client, chatId, {
        title: '⚠️ 新会话未开启',
        template: 'orange',
        body: [
          `${engineCliLabel(ctx.engine)}没有返回成功确认，因此平台没有假报“已开启”。`,
          '原会话已保留，请稍后再点一次「新会话」。',
        ].join('\n'),
      })
        .catch(() => sendText(client, chatId, '⚠️ 新会话未开启，原会话已保留，请稍后重试。'))
        .catch((deliveryError) =>
          log('new session failure delivery fail', String(deliveryError?.message || deliveryError).slice(0, 120)),
        )
      return
    }

    const statusMid = await status
    // 成功：优先把状态卡原地更新为终态（单卡 ⏳→🚀→✅，不刷屏）；
    // 状态卡缺失或 patch 失败时回退为发新卡（旧行为），保证结果必达。
    if (statusMid) {
      try {
        await updateCard(client, statusMid, {
          title,
          template: 'purple',
          body: buildNewSessionSuccessBody(result),
        })
        return
      } catch (err) {
        log('new session final card update fail, fallback new card', String(err?.message || err).slice(0, 140))
      }
    }
    try {
      await sendCard(client, chatId, {
        title,
        template: 'purple',
        body: buildNewSessionSuccessBody(result),
      }).catch(() =>
        sendText(
          client,
          chatId,
          `✅ ${result.engineLabel}已实际启动并完成新会话初始化（/new）。`,
        ),
      )
    } catch (deliveryError) {
      log('new session success delivery fail', String(deliveryError?.message || deliveryError).slice(0, 120))
    }
  }

  async function runProactiveTask({
    prompt,
    receiveId,
    receiveIdType = 'open_id',
    title = '任务已完成',
    failureTitle = '任务执行失败',
    template = 'blue',
    source = 'operator',
    seatSchedule,
    sessionKey = '',
    taskId = '',
    requestUuid = '',
    model = '',
    onLeaseGranted = null,
    validateResult = null,
  } = {}) {
    const normalizedPrompt = String(prompt || '').trim()
    const normalizedReceiveId = String(receiveId || '').trim()
    if (!normalizedPrompt || !normalizedReceiveId) throw new Error('proactive task requires prompt and receiveId')
    const normalizedTaskId = String(taskId || randomUUID()).slice(0, 128)
    // 不能 slice(0,50)：fireDaily 传来的 taskId 前缀恰好 ≥50，时间戳被切掉后
    // 跨天同键 → runner-rpc 容灾层重放首日缓存（2026-08-12 晨报冻结事故）。
    const normalizedRequestUuid = boundedRequestId(requestUuid) || randomUUID()
    const proactiveSessionKey = String(sessionKey || `${source}:${normalizedTaskId}`).slice(0, 256)
    const taskMode = classifyMode(normalizedPrompt, { hasMedia: false })
    const taskJournal = await taskSessionLog.accept({
      uid: ctx.kind === 'user' ? ctx.uid : '',
      engine: ctx.engine,
      taskMode,
      promptChars: normalizedPrompt.length,
      source,
      taskId: normalizedTaskId,
      runId: `${normalizedRequestUuid}:run`.slice(0, 128),
    })
    const lease = await foregroundYields.open(`${cred.appId}:${proactiveSessionKey}`, {
      yieldable: false,
      maxActive: parallelPolicy.effectiveMax(),
      appKey: cred.appId,
      engine: ctx.engine,
      sessionKey: proactiveSessionKey,
      reason: source,
    })
    if (typeof onLeaseGranted === 'function') {
      try {
        onLeaseGranted({ waitedMs: lease.waitedMs, reason: lease.waitReason })
      } catch {
        /* 验收观察器不得影响真实任务。 */
      }
    }
    const started = Date.now()
    // P1c（契约 2026-08-03.4）：proactive 链路补审计——此前只有主对话链路有，
    // 信箱探针/后台任务的回复没有事实行，也测不到门禁（旁路盲区实锤）。
    const proactiveAuditHandle =
      ctx.kind === 'user' && larkAuditEnabledFor(ctx.uid)
        ? await larkAudit.begin(auditLogPathFor(ctx.uid))
        : null
    try {
      const reply = await runTask(normalizedPrompt, {
        runnerTaskId: taskJournal.taskId,
        runnerRpcRequestId: normalizedRequestUuid,
        sessionKey: proactiveSessionKey,
        chatId: `proactive:${source}`,
        ...(ctx.engine === 'antigravity' && source === 'schedule' && receiveIdType === 'open_id' &&
          normalizedReceiveId === cred.openId && seatSchedule?.recipient === cred.openId ? { seatSchedule } : {}),
        cwd: ctx.cwd,
        mapStore,
        sessionRuntime: null,
        taskMode,
        // 授权墙卡片：与真实消息路径的 onUserActionRequired 同构（送达目标改
        // receiveId）。此前探针通道不带回调 → 检测器整个跳过 → 验收通道
        // 永远测不到生产的发卡行为（2026-07-30 真机踩实：v2/v3 探针都只能
        // 收到文本链接）。proactive 任务已结束就不自动重跑，授权完成只发
        // 生效卡；后续真实任务自然可用。
        onUserActionRequired: async (request) => {
          let actionUrl = request.kind === 'feishu_cli_auth' ? '' : request.url || ''
          let actionBody = request.message || '任务正在等待你的操作，完成后会自动继续。'
          let authGuidance = null
          if (request.kind === 'feishu_cli_auth' && larkAuthTarget && larkAuthBroker) {
            try {
              const flow = await larkAuthBroker.start({
                uid: larkAuthTarget.uid,
                userRoot: larkAuthTarget.userRoot,
                domains: request.domains || [],
                scopes: request.scopes || [],
                recommend: Boolean(request.recommend),
                onComplete: async ({ ok }) => {
                  await sendCard(client, normalizedReceiveId, {
                    title: ok ? '✅ 飞书授权已生效' : '⚠️ 飞书授权未完成',
                    template: ok ? 'green' : 'orange',
                    body: ok
                      ? '当前机器人的飞书用户授权已完成，之后的任务可以直接使用飞书能力。'
                      : '授权链接已过期或未完成。平台会在下一次检测到缺权时重新生成申请卡。',
                  }, receiveIdType).catch(() => {})
                  // 窄流刚通、注意力在场——跟发「一次补齐」对账卡
                  if (ok) void followUpFullReauth(normalizedReceiveId, receiveIdType)
                },
              })
              actionUrl = flow.url
              authGuidance = flow.guidance || null
              const requested = request.scopes?.length
                ? `本次仅申请所需权限：\`${request.scopes.join('  ')}\`。`
                : request.domains?.length
                  ? `本次按业务域申请：\`${request.domains.join('  ')}\`。`
                  : '本次使用飞书官方推荐的最小可自动审批权限集合。'
              actionBody = `已锁定当前机器人。点击按钮只会授权当前机器人，不会让你选择已有机器人或创建新机器人；${requested}完成后新任务即可直接使用。`
            } catch (err) {
              log('lark auth broker start fail (proactive)', `uid=${larkAuthTarget.uid}`, String(err.message || err).slice(0, 120))
            }
          }
          await sendActionCard(client, normalizedReceiveId, {
            title: `🔐 ${request.title || '需要你操作'}`,
            template: 'orange',
            body: actionBody,
            buttons: actionUrl
              ? [{ text: request.kind === 'feishu_cli_auth' ? '授权当前机器人' : '去完成授权', url: actionUrl, primary: true }]
              : [],
          }, receiveIdType).catch(() =>
            sendText(client, normalizedReceiveId, actionUrl ? `${actionBody}\n${actionUrl}` : actionBody, receiveIdType),
          )
          await deliverConsoleGuidance(normalizedReceiveId, authGuidance, receiveIdType)
          log('user action delivered (proactive)', request.kind, `uid=${ctx.uid}`)
        },
      })
      // P1c：与主链路同构的事实行（有调用/零调用+声明/tampered 三分支）。
      // 只拼进发送载荷，不改 reply 本身（reply 还要进 evidence 与调用方消费）。
      let proactiveFacts = ''
      let proactiveAudited = null
      if (proactiveAuditHandle) {
        const audited = await larkAudit.collect(proactiveAuditHandle)
        proactiveAudited = audited
        const line = resolveLarkFactLine({
          audited,
          reply,
          formatFactLine: larkAudit.formatFactLine,
        })
        if (line) {
          proactiveFacts = `\n\n---\n${line}`
          log(
            'lark-audit (proactive)',
            `uid=${ctx.uid}`,
            `calls=${audited.calls.length}`,
            `writes=${audited.writes.length}`,
            audited.tampered ? 'TAMPERED' : '',
          )
        }
      }
      if (typeof validateResult === 'function') {
        await validateResult({
          reply: String(reply || ''),
          larkAudit: proactiveAudited,
          engine: ctx.engine,
          model: String(model || ''),
        })
      }
      const proactiveBody = String(reply || '（无输出）') + proactiveFacts
      const terminalEvent = {
        type: 'task_completed',
        payload: {
          durationMs: Date.now() - started,
          replyChars: String(reply || '').length,
          background: true,
        },
      }
      const deliveryId = `${source}-${taskJournal.taskId}`.slice(0, 128)
      const delivered = await runDurableDelivery({
        taskJournal,
        deliveryId,
        receiveId: normalizedReceiveId,
        receiveIdType,
        kind: 'success',
        background: true,
        payload: {
          kind: 'card',
          title,
          body: proactiveBody,
          template,
        },
        terminalEvent,
        deliver: (delivery) => sendCard(client, normalizedReceiveId, {
          title,
          template,
          body: proactiveBody,
        }, receiveIdType, delivery.requestUuid),
      })
      health.lastOutboundOkAt = Date.now()
      health.lastError = null
      return {
        reply: String(reply || ''),
        summary: String(reply || ''),
        messageId: delivered.messageId,
        taskId: taskJournal.taskId,
        runId: taskJournal.runId,
        runner: ctx.engine,
        model: String(model || ''),
        larkAudit: proactiveAudited,
        evidence: [
          `TaskSessionLog task_id=${taskJournal.taskId}`,
          `run_id=${taskJournal.runId}`,
          `engine=${ctx.engine}`,
          model ? `model=${model}` : '',
          `Feishu message_id=${delivered.messageId}`,
        ].filter(Boolean).join('；'),
      }
    } catch (error) {
      if (error?.code === 'DELIVERY_PENDING' || error?.code === 'DELIVERY_BLOCKED') throw error
      const incomplete = incompleteDelivery(error, { durationMs: Date.now() - started, background: true })
      if (incomplete) {
        const receipt = await deliverIncomplete(incomplete, {
          taskJournal, receiveId: normalizedReceiveId, receiveIdType,
        })
        error.messageId = receipt.messageId || null
        throw error
      }
      const failure = presentTaskFailure(error?.message, error?.partialOutput)
      const terminalEvent = {
        type: 'task_failed',
        payload: {
          durationMs: Date.now() - started,
          partialChars: String(error?.partialOutput || '').length,
          background: true,
          retryable: Boolean(error?.retryable),
        },
      }
      try {
        const delivered = await runDurableDelivery({
          taskJournal,
          deliveryId: `${source}-fail-${taskJournal.taskId}`.slice(0, 128),
          receiveId: normalizedReceiveId,
          receiveIdType,
          kind: 'failed',
          background: true,
          payload: {
            kind: 'card',
            title: failureTitle,
            body: failure.body,
            template: 'red',
          },
          terminalEvent,
          deliver: (delivery) => sendCard(client, normalizedReceiveId, {
            title: failureTitle,
            template: 'red',
            body: failure.body,
          }, receiveIdType, delivery.requestUuid),
        })
        error.messageId = delivered.messageId
        health.lastOutboundOkAt = Date.now()
      } catch (deliveryError) {
        if (deliveryError?.code !== 'DELIVERY_PENDING') {
          log('proactive failure delivery failed', String(deliveryError?.message || deliveryError).slice(0, 140))
        }
      }
      health.lastError = String(error?.message || error).slice(0, 300)
      health.lastErrorAt = Date.now()
      throw error
    } finally {
      lease.finish()
    }
  }

  const dispatcher = new Lark.EventDispatcher({
    encryptKey: process.env.FEISHU_ENCRYPT_KEY || '',
    verificationToken: process.env.FEISHU_VERIFICATION_TOKEN || '',
    loggerLevel: Lark.LoggerLevel.info,
    // SDK 默认 logger 会 util.inspect 整个 error 对象，其中 config.data
    // 正是 {app_id, app_secret} —— 2026-07-31 真实把某个 Bot 的凭据反复写进 journald。
    logger: createSafeLarkLogger(log),
  }).register({
    // 已读回执 no-op：消掉 SDK 'no im.message.message_read_v1 handle' warn
    'im.message.message_read_v1': async () => 'ok',
    /**
     * H-P5 · 用户进入与机器人的会话 → 推开场白 + 常用命令卡片。
     *
     * ⚠️ 这个事件**每次打开会话都触发**（不是"首次进入"），所以必须过冷却，
     * 否则用户每点一下会话就吃一张卡。冷却状态落盘（GreetingState），
     * 读盘失败时 fail-closed 不打招呼 —— 少一张卡 < 刷屏。
     *
     * 事件体（官方示例实录）：
     *   event.chat_id / event.operator_id.{union_id,user_id,open_id}
     *   event.last_message_id / event.last_message_create_time
     * 客户端需 v7.18+；订阅需在 App 配置里加该事件（新用户走 addons 自动带，
     * 存量用户走管理台「补授权」重扫）—— 没订阅就收不到，静默无害。
     */
    'im.chat.access_event.bot_p2p_chat_entered_v1': async (data) => {
      try {
        // 字段按官方事件体示例取（event.chat_id / event.operator_id.open_id）。
        // 多写两条回退：这条路径**我无法自测**（事件只有真人打开会话才触发），
        // 万一 SDK 传的是整个 body 或字段换了壳，不至于整条哑掉。
        const ev = data?.event || data || {}
        const chatId = ev.chat_id || data?.chat_id || ''
        const openId =
          ev.operator_id?.open_id || data?.operator_id?.open_id || data?.operator?.open_id || ''
        if (!chatId || !openId) {
          log('chat entered: 事件体字段不认识，已跳过', JSON.stringify(data || {}).slice(0, 200))
          return 'ok'
        }
        // 与消息路径同一套判据：allow 为空 = 不限制；非空则必须在名单里。
        // 不在名单的人打开会话不该被搭话（也不消耗冷却额度）。
        if (allow.size && !allow.has(openId)) return 'ok'
        const first = await greetingState.isFirstTime(cred.appId, openId)
        if (!(await greetingState.claim(cred.appId, openId))) return 'ok'
        log('chat entered', `chat=${chatId.slice(0, 12)}`, `by=${openId.slice(0, 12)}`, first ? 'first' : 'return')
        await sendRawCard(
          client,
          chatId,
          buildCommandCard({
            title: first ? '👋 欢迎，我是你的助手' : '👋 回来了',
            body: first
              ? [
                  '直接把要办的事发给我就行，不用打招呼、不用加前缀。',
                  '',
                  '下面三个按钮是常用操作，随时也可以发两个字 **菜单** 调出来。',
                ].join('\n')
              : '有事直接说。下面是常用操作，也可以随时发两个字 **菜单** 调出来。',
          }),
        ).catch(() => {})
      } catch (err) {
        log('chat entered fail', String(err.message || err).slice(0, 140))
      }
      return 'ok'
    },
    /**
     * H-P4 · 常用命令按钮（卡片回调）。
     *
     * 为什么不用飞书「机器人自定义菜单」：菜单无配置 OpenAPI（官方 SDK
     * application/v6 全部端点 grep menu 零命中），且改一次要「建版本 → 管理员
     * 审核 → 等 5 分钟」；卡片按钮由网关运行时下发，改按钮零发版。
     *
     * 返回值即回调响应：`toast` 给用户即时反馈（飞书要求 3 秒内响应），
     * 重活（发卡片）异步做，不阻塞这个返回。
     */
    'card.action.trigger': async (data) => {
      const cmd = String(
        data?.action?.value?.cmd || data?.action?.form_value?.cmd || '',
      )
      const chatId = data?.context?.open_chat_id || data?.open_chat_id || ''
      const openId = data?.operator?.open_id || data?.operator_id?.open_id || ''
      if (isToolReviewCommand(cmd)) {
        const result = await clickToolReview(ctx, cred, data)
        const id = data.action?.value?.id
        const ref = typeof id === 'string' && /^[a-f0-9]{8}-/.test(id) ? id.slice(0,8) : 'invalid'
        log('card action', `cmd=${cmd}`, `review=${ref}`, `status=${result.toast.type}`)
        return result
      }
      log('card action', `cmd=${cmd}`, `chat=${String(chatId).slice(0, 12)}`, `by=${String(openId).slice(0, 12)}`)
      if (!cmd || !chatId) return { toast: { type: 'error', content: '按钮参数缺失' } }

      if (cmd === scopeCardCommand) return clickScopeCard(ctx, cred, data)

      if (['evolve_accept', 'evolve_detail', 'evolve_ignore', 'evolve_apply'].includes(cmd)) {
        return handleEvolveCardAction(client, chatId, data, cmd)
      }

      if (['skill_proposal_apply', 'skill_proposal_cancel'].includes(cmd)) {
        return handleSkillProposalCardAction(client, chatId, data, cmd)
      }

      // P2b：权限对账卡的「重新授权」按钮 → 分批授权链（详见 startLarkReauthChain）。
      // 探测+发卡走异步，回调先 toast——卡片回调有 3s 超时，probe 起两个子进程扛不住。
      if (cmd === 'lark_reauth') {
        if (!larkAuthTarget?.userRoot || !larkAuthBroker) {
          return { toast: { type: 'error', content: '这个 Bot 还没绑定飞书身份' } }
        }
        void (async () => {
          try {
            const probe = await larkAuthBroker.probe?.(larkAuthTarget.uid, larkAuthTarget.userRoot)
            const scopes = probe?.grantableByReauth || []
            if (!probe?.reachable) {
              await sendText(client, chatId, '查不到权限状态（可能还没完成过首次授权）。发「授权」走首次授权流程。').catch(() => {})
              return
            }
            if (!scopes.length) {
              await sendText(client, chatId, '当前没有「待重新授权」的权限——token 已与应用侧配置对齐，无需操作。').catch(() => {})
              return
            }
            await startLarkReauthChain({ chatId, scopes })
          } catch (err) {
            log('lark reauth trigger fail', `uid=${larkAuthTarget?.uid}`, String(err?.message || err).slice(0, 140))
            await sendText(client, chatId, '生成授权卡失败，请稍后重试或发「权限」复查。').catch(() => {})
          }
        })()
        return { toast: { type: 'info', content: '正在生成授权卡…' } }
      }

      if (cmd === 'new_session') {
        try {
          // 首选卡片自带的 sessionKey（发卡片时算好的真值）。回退路径只在外部
          // 脚本发的卡片上用到 —— 它复现不了 role/threadId，仅作尽力而为。
          const sk = String(data?.action?.value?.sk || '')
          // cwd 只用于 history 落盘目录，两条路径都要用 → 必须在块外声明
          const cwd = ctx.roleEnabled
            ? cwdForRole('leader', { root: ROOT, defaultCwd })
            : ctx.cwd
          let key = sk
          if (!key) {
            key = stickyMapKey({
              // 回调事件体里没有 chat 类型字段；按单聊算（菜单类卡片只在单聊用）。
              // 群里点到这条回退路径会算错 key —— 所以主路径必须带 sk。
              chatType: 'p2p',
              chatId,
              openId,
              cwd,
              threadId: '',
              role: 'leader',
              groupSessionsPerUser: groupSessionsPerUser(),
              groupSessionScope: groupSessionScope(),
            })
            log('card new_session fallback key', key.slice(0, 48))
          }
          const start = (seatDelivery) => {
            const queued = queueNewSessionCommand({
              sessionKey: key, chatId, cwd, seatDelivery,
              reason: 'card_new_cli',
              resetMarker: '(session reset by 新会话按钮)',
            })
            if (queued.started) void sendNewSessionResult({ chatId, job: queued.job, statusCardId: queued.statusCardId })
            return queued.started
          }
          if (ctx.engine === 'antigravity') {
            if (!openId || openId !== cred.openId) return { toast: { type: 'error', content: '仅限本人原私聊' } }
            const messageId = data?.context?.open_message_id
            void personalNewSessionSource({
              actor: openId, boundOpenId: cred.openId, appId: cred.appId, chatId, messageId,
              cwd, role: 'leader', sessionKey: key, card: true, cli: createTenantLarkCli(sandbox),
            }).then(start).catch(error => {
              log('new session card origin failed', error?.name || 'Error')
              return sendText(client, chatId, '无法核实此次点击来自本人原私聊，原会话已保留。').catch(() => {})
            })
            return { toast: { type: 'info', content: '正在核对原私聊并开启新会话…' } }
          }
          const started = start()
          return { toast: { type: 'info', content: started
            ? `正在让 ${engineCliLabel(ctx.engine)}执行新会话（/new）…`
            : '新会话正在创建中，请稍候，完成后状态卡会更新。' } }
        } catch (err) {
          log('card new_session fail', String(err.message || err).slice(0, 140))
          return { toast: { type: 'error', content: '新会话命令未进入执行队列，请稍后重试' } }
        }
      }

      if (cmd === 'skills') {
        if (ctx.kind !== 'user') {
          return { toast: { type: 'warning', content: '个人 Skill 建议只对租户 Bot 开放' } }
        }
        if (!openId) return { toast: { type: 'error', content: '无法确认操作者身份，请在单聊中发送「创建 Skill」' } }
        void sendSkillProposal(client, openId, {
          force: true,
          requesterOpenId: openId,
          receiveIdType: 'open_id',
        }).catch((error) =>
          log('skill command card fail', `uid=${ctx.uid}`, String(error?.message || error).slice(0, 140)),
        )
        return { toast: { type: 'info', content: '正在分析，建议卡会发送到你与 Bot 的单聊' } }
      }

      // F5.1：后台任务按钮三件（进度面板 / 按句柄停止 / 召回结果）。
      // bg_stop 是杀伤面 → fail-closed（拿不到操作者或不在 allow 名单就拒）；
      // 面板与召回是纯读/重发，宽松处理。回调 3s 限期：停止是同步 kill（快），
      // 发卡走异步。
      if (cmd === 'bg_progress') {
        const view = bgTasks.listByChat(chatId)
        void sendRawCard(client, chatId, buildBgTasksPanel(view)).catch((e) =>
          log('bg panel card fail', String(e?.message || e).slice(0, 100)),
        )
        return { toast: { type: 'info', content: '已发送任务面板' } }
      }
      if (cmd === 'bg_stop') {
        if (!openId || (allow.size && !allow.has(openId))) {
          log('card action deny', cmd, `by=${String(openId).slice(0, 12) || '(none)'}`)
          return { toast: { type: 'error', content: '没有权限停止该任务' } }
        }
        const h = String(data?.action?.value?.h || '')
        if (!h) return { toast: { type: 'error', content: '句柄参数缺失' } }
        const r = await bgTasks.stopByHandle(h)
        if (r.ok) {
          void sendCard(client, chatId, {
            title: `⏹ 已停止 · 任务 #${h}`,
            template: 'orange',
            body: `后台任务 #${h} 已发送停止信号。`,
          }).catch(() => {})
          return { toast: { type: 'success', content: `⏹ 已停止 #${h}` } }
        }
        return {
          toast: {
            type: 'warning',
            content: r.reason === 'not_found' ? '没有找到该任务' : '任务已经结束，无需再停',
          },
        }
      }
      if (cmd === 'bg_recall') {
        const h = String(data?.action?.value?.h || '')
        const rec = bgTasks.get(h)
        if (!rec?.result?.digest) {
          return { toast: { type: 'warning', content: '该任务没有可召回的结果（可能因重启丢失）' } }
        }
        const label = incompleteLabel(rec.result.status || rec.status)
        void sendCard(client, chatId, {
          title: label ? `🔁 召回 · #${h} · ${label}` : rec.result.ok
            ? `🔁 召回 · 任务 #${h}${rec.result.sec != null ? ` · 当时耗时 ${rec.result.sec}s` : ''}`
            : `🔁 召回 · 任务 #${h}（当时执行失败）`,
          template: label ? 'orange' : rec.result.ok ? 'green' : 'red',
          body: rec.result.digest,
        }).catch((e) => log('bg recall card fail', String(e?.message || e).slice(0, 100)))
        return { toast: { type: 'success', content: '已重新发送该任务结果' } }
      }

      // F4：快照恢复三跳——列表卡按钮(snap_restore) → 确认卡(snap_confirm/取消)。
      // 版本号全程钉在按钮 value 里，不经用户打字。
      //
      // 授权 **fail-closed**（与消息路径的 fail-open 判据刻意不同）：这是破坏性
      // 操作，拿不到操作者身份就拒。再比对发卡时钉进 value 的发起者 —— 卡片一旦
      // 落在多人可见的会话里，按钮就是「谁点谁生效」，光有 allow 名单不够。
      if (cmd === 'snap_restore' || cmd === 'snap_confirm' || cmd === 'snap_cancel') {
        const wantOpenId = String(data?.action?.value?.uid || '')
        if (!openId || (allow.size && !allow.has(openId)) || (wantOpenId && openId !== wantOpenId)) {
          log('card action deny', cmd, `by=${String(openId).slice(0, 12) || '(none)'}`)
          return { toast: { type: 'error', content: '只有发起快照的本人可以恢复配置' } }
        }
        if (cmd === 'snap_cancel') return { toast: { type: 'info', content: '已取消，配置未变' } }
        const v = Number(data?.action?.value?.v)
        if (!sandbox) return { toast: { type: 'error', content: '快照只对平台用户开放' } }
        if (!Number.isInteger(v) || v < 1) return { toast: { type: 'error', content: '版本参数缺失' } }
        if (cmd === 'snap_restore') {
          void sendRawCard(client, chatId, buildSnapshotConfirmCard(v, openId)).catch((e) =>
            log('snap confirm card fail', String(e?.message || e).slice(0, 120)),
          )
          return { toast: { type: 'info', content: `恢复 v${v} 需要确认` } }
        }
        // snap_confirm：真恢复。恢复本身秒级但回调要 3s 内返回 → 异步干，结果发卡。
        // 有任务在跑时拒绝：引擎正读写这批配置文件，swap 撞上去会让回滚也失败。
        // user app = 一个用户一个 app，该 app 任一 session 在跑即视为忙
        // （回调路径拿不到消息路径那套 sessionKey 的全部来源，宁可粗一点）
        if (sessionRuntime.listKeys().some((k) => sessionRuntime.isBusy(k))) {
          return { toast: { type: 'warning', content: '有任务在跑，等它结束再恢复' } }
        }
        void (async () => {
          try {
            const r = await restoreSnapshot(sandbox.userRootHost, v, { log })
            await sendCard(client, chatId, {
              title: `📦 已恢复到 v${v}`,
              template: 'green',
              body: [
                `恢复 ${r.restored.length} 项${r.removed.length ? `，移除 ${r.removed.length} 项（v${v} 时还没有的配置）` : ''}${r.kept.length ? `，另有 ${r.kept.length} 项未收录文件原样保留` : ''}。`,
                r.undoVersion
                  ? `想撤销？恢复前的配置在 **v${r.undoVersion}**，发「快照」再恢复它即可。`
                  : '（没有可撤销的历史版本）',
                '',
                '下条消息起生效（引擎按最新配置装配）。',
              ].join('\n'),
            })
          } catch (e) {
            // 用户文案按 code 映射，绝不回显原始异常（含宿主绝对路径/包内条目名）。
            // 关键分叉：回滚本身失败过 → 现场可能半新半旧，绝不能宣称「配置未动」。
            log('snap restore fail', `v=${v}`, `code=${e?.code || '?'}`, String(e?.message || e).slice(0, 160))
            const half = Array.isArray(e?.rollbackFailed) && e.rollbackFailed.length > 0
            const REASON = {
              BUSY: '已有一个恢复正在进行，请稍后再试。',
              NOT_FOUND: `找不到 v${v} 的快照文件。`,
              BAD_VERSION: '版本参数不合法。',
              EXTRACT: '快照包解开失败（文件可能已损坏）。',
              VERIFY: '快照包内容未通过安全校验，已拒绝使用。',
              SWAP: '配置替换过程中失败。',
            }
            await sendCard(client, chatId, {
              title: `📦 恢复 v${v} 失败`,
              template: 'red',
              body: half
                ? [
                    '⚠️ **配置可能处于不一致状态**：替换中途失败，且自动回滚未能全部完成。',
                    '',
                    e.preVersion
                      ? `原配置已备份为 **v${e.preVersion}**，请立刻发「快照」并恢复它。`
                      : '请立刻发「快照」查看可恢复的版本。',
                    '在此之前请先别派任务。',
                  ].join('\n')
                : `${REASON[e?.code] || '恢复失败。'}\n配置没有改动（恢复是原子的，失败即回滚）。`,
            }).catch(() => {})
          }
        })()
        return { toast: { type: 'success', content: `开始恢复 v${v}…` } }
      }

      if (cmd === 'config' || cmd === 'memory') {
        // 后台链接要跟控制面签，可能超 3 秒 → 先回 toast，卡片异步补发
        const title = cmd === 'memory' ? '🧠 我的记忆' : '⚙️ 我的配置'
        const body =
          cmd === 'memory'
            ? '在后台可以查看、编辑、删除助手记住的内容，也能改助手人格与行为约定。'
            : '在后台可以管理订阅绑定、记忆、助手人格与 Skills。'
        void (async () => {
          try {
            // owner 没有「用户后台」（dashboardUrl 对 owner 恒返回空，by design）
            // → 给管理台。用户走免登链接。2026-07-25 真机点按钮才暴露这个疏漏。
            let url = await dashboardUrl()
            let hint = body
            if (!url && ctx.kind === 'owner') {
              const base = String(process.env.H_CONTROL_URL || '').replace(/^(https?:\/\/[^/]*).*$/, '$1')
              if (base) {
                url = `${base}/admin`
                hint = `${body}\n\n（你是平台管理员，这里进的是**管理台**，需要管理员密码。）`
              }
            }
            if (!url) {
              await sendText(client, chatId, '暂时拿不到后台链接，请稍后再试或直接发「配置」。')
              return
            }
            await sendActionCard(client, chatId, {
              title,
              template: 'blue',
              body: hint,
              buttons: [
                { text: ctx.kind === 'owner' ? '打开管理台' : '打开我的后台', url, primary: true },
              ],
            })
          } catch (err) {
            log('card cmd fail', cmd, String(err.message || err).slice(0, 140))
          }
        })()
        return { toast: { type: 'success', content: '正在为你打开…' } }
      }

      return { toast: { type: 'warning', content: `未知命令：${cmd}` } }
    },
    'im.message.receive_v1': async (data) => {
      let arrival
      try {
        const message = data?.message || data
        const senderInfo = data?.sender || {}
        const messageId = message?.message_id
        const chatId = message?.chat_id
        const chatType = message?.chat_type
        const senderOpenId =
          senderInfo?.sender_id?.open_id ||
          senderInfo?.id?.open_id ||
          senderInfo?.open_id ||
          ''
        const senderType = senderInfo?.sender_type
        const threadId =
          message?.thread_id ||
          message?.root_id ||
          message?.parent_id ||
          ''

        health.lastInboundAt = Date.now()
        // 重启报告：入站时延 = 收到时刻 − 飞书 create_time；重连后才送到的「断连期消息」靠它识别
        const inboundLagMs = restartReport.noteInbound({ createTime: message?.create_time })
        if (inboundLagMs !== null && inboundLagMs > 5_000) log('inbound lag', `ms=${inboundLagMs}`, messageId || '')

        if (ctx.engine === 'antigravity' && chatType === 'p2p' && senderType === 'user' &&
            senderOpenId && senderOpenId === cred.openId && chatId && messageId && !threadId) {
          arrival = arrivals.reserve(chatId, (message.message_type || message.msg_type) !== 'text', extractText(message))
        }
        const claim = await dedupe.claim(messageId)
        if (claim === 'duplicate' || claim === 'inflight') {
          log('dedupe', claim, messageId)
          return 'ok'
        }

        if (senderType === 'app') {
          await dedupe.commit(messageId)
          return 'ok'
        }

        if (allow.size && senderOpenId && !allow.has(senderOpenId)) {
          log('deny openId', senderOpenId)
          if (chatId) {
            await sendText(
              client,
              chatId,
              '未授权：此 Bot 仅对扫码授权用户开放。',
            ).catch(() => {})
          }
          await dedupe.commit(messageId)
          return 'ok'
        }

        // 平台告警的送达目标：记下最近一次 owner 单聊。没有任何配置写着
        // "管理员是谁"（ALLOW_OPEN_IDS 现网为空），只能这样观察出来。
        // 旁路，fire-and-forget，内部吞异常。
        if (ctx.kind === 'owner' && chatType === 'p2p' && chatId) {
          void recordAlertTarget(ROOT, { chatId, openId: senderOpenId })
        }

        // 租户标识：飞书 v2 事件的 header 带 tenant_key，SDK 把 header 展开进
        // data（见 control-client.reportTenant 的注释）。用户库原本没有租户维度，
        // 跨租户的身份合并无从谈起 —— 先零成本收下来。控制面只在变化时才写。
        if (ctx.kind === 'user' && ctx.uid && data?.tenant_key && controlClient?.enabled) {
          void controlClient
            .reportTenant(ctx.uid, String(data.tenant_key))
            .catch(() => {})
        }

        const modeReply = await seatModeCommand({message, actor:senderOpenId, senderType})
        if (modeReply) {
          await dedupe.commit(messageId)
          await sendText(client,chatId,modeReply)
          return 'ok'
        }
        if (arrival) {
          try {
            const forwarded = await reserveForwarded(chatId,senderOpenId,message)
            if (forwarded) { arrival.cancel(); arrival = forwarded }
          } catch {
            if (['file','image','audio','media'].includes(message.message_type || message.msg_type)) {
              arrival.cancel(true)
              await sendText(client,chatId,'本次未能核对飞书附件清单，附件任务尚未启动。请稍后重发整批消息。')
              await dedupe.commit(messageId)
              return 'ok'
            }
          }
        }
        const parsed = parseInboundContent(message)
        const quotePilot = quotePilotEnabled(ctx, cred.appId)
        const quote = quotePilot && await resolveDmQuote({
          enabled: true, message, senderType, senderOpenId, boundOpenId: cred.openId, appId: cred.appId,
          instruction: parsed.text,
          getMessage: async parent => (await client.im.message.get({ path: { message_id: parent } })).data?.items?.[0],
          deliveries: () => deliveryOutbox.list(deliveryScope, { statuses: ['acked'] }),
          getRequest: taskId => followUpQueue.getRequest(deliveryScope, taskId),
        })
        if (quote?.stop) {
          await sendText(client, chatId, quote.stop)
          await dedupe.commit(messageId)
          return 'ok'
        }
        const documentText = quote?.resumeReference ? '/继续分段 ' + quote.resumeReference : quote ? '' : parsed.text
        const segmentedDocument = documentRequestFromInbound({
          text: documentText, msgType: senderType === 'user' ? message?.message_type || message?.msg_type : null,
          chatType, chatId, messageId, senderOpenId,
          eligible: !!cred.openId && cred.openId === senderOpenId && sandbox?.runtime === 'bwrap' && documentInventoryEligible(ctx),
        })
        if (quote?.resumeReference && segmentedDocument?.kind !== 'resume-document-v1') {
          await sendText(client, chatId, '当前不能核对分段续跑资格；未启动普通任务。')
          await dedupe.commit(messageId)
          return 'ok'
        }
        const routeText = quote ? '处理本次引用回复' : ''
        let text = segmentedDocument ? DOCUMENT_PROMPT : routeText || parsed.text
        const resources = parsed.resources

        if (chatType === 'group' && !/^(?:\/grok|@grok|grok[:：]\s*|\/cwd\b)/i.test(text) && !mentionsBot(message, botOpenId)) {
          log('group skip (no bot mention)', chatId)
          await dedupe.commit(messageId)
          return 'ok'
        }
        const mediaResult = await prepareInboundAttachments(parsed, {
          client, messageId, cwd: defaultCwd, log, pathForRunner: file => {
            const name = toSandboxPath(sandbox, file)
            return ctx.engine === 'antigravity' ? './inputs/' + path.relative(path.join(sandbox.cwdHost, '.inbound-media'), file) : name
          },
        })
        if (mediaResult.blockedReason || (!parsed.text.trim() && !mediaResult.files.length)) {
          if (mediaResult.blockedReason) arrival?.cancel(true)
          if (chatId) {
            await sendText(
              client,
              chatId,
              mediaResult.blockedReason || '暂只支持文本 / 图片 / 文件消息。',
            ).catch(() => {})
          }
          await dedupe.commit(messageId)
          return 'ok'
        }

        // if media-only, synthesize a short task text
        if (!text && mediaResult.files.length) {
          text = '请查看我发送的附件并处理。'
        }

        const bodyWithMedia = formatMediaPrompt(mediaResult, text)

        const cleaned = bodyWithMedia
          .replace(/@_user_\d+/g, '')
          .replace(/^(?:\/grok|@grok|grok[:：]\s*)/i, '')
          .trim()

        // ─── H-P1.4：「配置」命令 → 控制面后台；H-P5：「我的记忆」→ 记忆面板 ───
        // 纯命令词才触发，避免误伤任务；先剥包裹符号（stripWrapChars 注释里有教训）。
        //
        // 2026-07-25 放开 owner：原来这里 gate 在 `ctx.kind === 'user'`，因为 owner
        // 没有 BYOS 配置需求。但跟随气泡对 owner 也会下发，气泡点击 = 用户发出该
        // 文本 —— 再 gate 住就会让 owner 点气泡后消息掉进 agent。owner 走管理台
        // 分支（与 card.action.trigger 里既有的 owner 兜底同一套）。
        {
          if (cleaned === '自动批准' && ctx.engine === 'antigravity') {
            if (senderType === 'user' && chatType === 'p2p' && !quote && seatCardIdentity(ctx,cred,senderOpenId)) {
              await sendScopeCard(client,{uid:ctx.uid,app:cred.appId,actor:senderOpenId,chat:chatId}).catch(() =>
                sendText(client,chatId,'授权卡暂时不可用，请稍后发送「自动批准」重试。'))
            }
            await dedupe.commit(messageId)
            return 'ok'
          }
          const hit = matchCommand(cleaned)
          if (hit === 'config' || hit === 'memory') {
            await handleConfigCommand(client, chatId, senderOpenId, hit)
            await dedupe.commit(messageId)
            return 'ok'
          }
          if (hit === 'auth') {
            await handleAuthCommand(client, chatId, cleaned)
            await dedupe.commit(messageId)
            return 'ok'
          }
          if (hit === 'model') {
            await handleModelCommand(client, chatId)
            await dedupe.commit(messageId)
            return 'ok'
          }
          if (hit === 'skill') {
            if (ctx.kind !== 'user') {
              await sendText(client, chatId, '个人 Skill 建议只对租户 Bot 开放。')
            } else if ((chatType || 'p2p') !== 'p2p') {
              await sendText(client, chatId, 'Skill 创建和更新涉及个人配置，请在与 Bot 的单聊中操作。')
            } else {
              await sendSkillProposal(client, chatId, { force: true, requesterOpenId: senderOpenId })
            }
            await dedupe.commit(messageId)
            return 'ok'
          }
          // F4：发「快照」= 手动存一版 + 看列表。恢复走卡片按钮两跳确认。
          //
          // 两个 gate 都是**不消费**（fall-through），不是回一句拒绝：
          //  - owner 无用户树（sandbox=null）：owner 说「快照」多半是在派任务，
          //    吞掉它就违反 owner 零影响铁律（2026-07-27 对抗 review 抓出）；
          //  - 群聊：列表卡带恢复按钮，发进群等于把「回滚属主配置」的按钮
          //    交给全群；配置面操作一律留在单聊。
          if (hit === 'snapshot' && sandbox && (chatType || 'p2p') === 'p2p') {
            try {
              const made = await maybeSnapshot(sandbox.userRootHost, { trigger: 'manual', log })
              const meta = await listSnapshots(sandbox.userRootHost)
              const headline = made
                ? `已把当前配置存为 **v${made.version}**（${made.files} 个文件）。`
                : '当前配置与最新快照一致，无需新建。'
              await sendRawCard(
                client,
                chatId,
                buildSnapshotListCard({
                  headline,
                  snapshots: meta.snapshots,
                  owner: senderOpenId,
                }),
              )
            } catch (e) {
              log('snapshot cmd fail', String(e?.message || e).slice(0, 140))
              await sendText(client, chatId, '快照操作失败，请稍后再试。')
            }
            await dedupe.commit(messageId)
            return 'ok'
          }
        }

        // ─── 身份 L：解析前缀/口语 → 默认管理 + 产品/AI 粘滞 ───
        // （user app roleEnabled=false：跳过粘滞读写，恒 leader 默认，无徽章）
        const rKey = roleStickyKey({
          chatType: chatType || 'p2p',
          chatId,
          openId: senderOpenId,
        })
        const stickyEntry = ctx.roleEnabled ? await roleSticky.get(rKey) : null
        // 角色解析用纯文本（去掉媒体块），避免附件说明干扰
        const textOnlyRaw = segmentedDocument ? DOCUMENT_PROMPT : routeText || extractText(message)
          .replace(/@_user_\d+/g, '')
          .replace(/^(?:\/grok|@grok|grok[:：]\s*)/i, '')
          .trim()
        const roleSource = textOnlyRaw || cleaned
        const resolved = resolveRole({ text: roleSource, stickyEntry })

        if (resolved.isHelp) {
          const card = await buildHelpCard(ctx, cred, helpControls(), debounceMs)
          await sendCard(client, chatId, card)
          await dedupe.commit(messageId)
          return 'ok'
        }

        // 更新粘滞（owner only）
        if (ctx.roleEnabled) {
          if (resolved.explicitRole === 'leader' || resolved.clearSticky) {
            await roleSticky.clear(rKey)
          } else if (resolved.explicitRole === 'pm' || resolved.explicitRole === 'ai') {
            await roleSticky.set(rKey, resolved.explicitRole)
          }
        }

        // 重新读粘滞（set 后）用于徽章剩余时间
        const stickyAfter = ctx.roleEnabled ? await roleSticky.get(rKey) : null
        const role = ctx.roleEnabled ? resolved.role : 'leader'
        const fromSticky = Boolean(
          ctx.roleEnabled &&
            !resolved.explicitRole &&
            stickyAfter &&
            (stickyAfter.role === 'pm' || stickyAfter.role === 'ai'),
        )
        const stickyRemainingMs = stickyAfter?.expiresAt
          ? Math.max(0, stickyAfter.expiresAt - Date.now())
          : resolved.stickyRemainingMs || 0
        const badge = ctx.roleEnabled
          ? roleBadge(role, { fromSticky, stickyRemainingMs })
          : ''

        // ─── 进化决策口语（同意/应用/跳过/评估）── owner 与租户共用按钮协议 ──
        if (ctx.kind === 'owner' || ctx.kind === 'user') {
          const rawDec = (resolved.body || roleSource || cleaned || '').trim()
          if (/^(评估进化|检查进化|要不要进化|进化评估)([\s!！.。]*)$/i.test(rawDec)) {
            await maybeProactiveEvolveAdvise(client, chatId, {
              role: ctx.kind === 'user' ? 'all' : role,
              force: true,
            })
            // force path inside maybe still respects ready unless we pass force to shouldNotify - already force:true
            await dedupe.commit(messageId)
            return 'ok'
          }
          const dec = parseEvolveDecision(rawDec)
          if (dec.kind !== 'none') {
            await handleEvolveDecision(client, chatId, dec)
            await dedupe.commit(messageId)
            return 'ok'
          }
        }

        // 仅切换身份、无任务正文（owner only；user app 无三身份）
        if (ctx.roleEnabled && resolved.switchOnly && !mediaResult.files?.length) {
          const label = ROLE_META[role]?.label || role
          await sendCard(client, chatId, {
            title: bt(badge, '已切换'),
            template: role === 'leader' ? 'grey' : 'purple',
            body: [
              role === 'leader'
                ? '已回到默认 **管理**。直接说事即可。'
                : `已进入 **${label}**（粘滞约 ${Math.round(stickyMs() / 60000)} 分钟）。直接说任务，或再说「换管理」回默认。`,
              '',
              `cwd: \`${cwdForRole(role, { root: ROOT, defaultCwd })}\``,
            ].join('\n'),
          })
          await dedupe.commit(messageId)
          return 'ok'
        }

        // 任务正文：去掉身份前缀后的 body；媒体消息保留 cleaned 结构
        let taskText = resolved.body
        if (mediaResult.files?.length && textOnlyRaw) {
          // 从纯文本去前缀，再拼媒体
          const stripped = resolveRole({ text: textOnlyRaw, stickyEntry: null })
          // 若有显式前缀已剥；粘滞场景 text 无前缀
          const pure = stripped.explicitRole ? stripped.body : (
            parseRoleDirectives(textOnlyRaw).explicitRole
              ? parseRoleDirectives(textOnlyRaw).body
              : resolved.body || textOnlyRaw
          )
          taskText = formatMediaPrompt(mediaResult, pure || '请查看附件。')
        } else if (mediaResult.files?.length && !textOnlyRaw) {
          taskText = cleaned
        }

        let cwd = ctx.roleEnabled
          ? cwdForRole(role, { root: ROOT, defaultCwd })
          : ctx.cwd
        let body = taskText
        try {
          const forCwd = (resolved.isNewTopic ? resolved.body : resolved.body || textOnlyRaw || taskText).trim()
          const parsedCwd = parseCwdDirective(forCwd, cwd, {
            allowedRoots: ctx.allowedRoots,
          })
          cwd = parsedCwd.cwd
          if (forCwd && forCwd !== parsedCwd.body && !mediaResult.files?.length) {
            body = parsedCwd.body
          } else if (mediaResult.files?.length && forCwd && forCwd !== parsedCwd.body) {
            body = formatMediaPrompt(mediaResult, parsedCwd.body || '请查看附件。')
          } else if (!mediaResult.files?.length) {
            body = parsedCwd.body
          }
        } catch (e) {
          await sendCard(client, chatId, {
            title: bt(badge, '⚠️ 参数错误'),
            template: 'orange',
            body: String(e.message || e),
          }).catch(() => sendText(client, chatId, `⚠️ ${e.message}`))
          await dedupe.commit(messageId)
          return 'ok'
        }

        if (!resolved.isNewTopic && !String(body || '').trim() && !mediaResult.files?.length) {
          await sendCard(client, chatId, {
            title: bt(badge, '空消息'),
            template: 'grey',
            body: '没有任务正文。直接说事，或发「帮助」。',
          })
          await dedupe.commit(messageId)
          return 'ok'
        }

        const dmKey = stickyMapKey({
          chatType: chatType || 'p2p',
          chatId,
          openId: senderOpenId,
          cwd,
          threadId,
          role,
          groupSessionsPerUser: groupSessionsPerUser(),
          groupSessionScope: groupSessionScope(),
        })
        const sessionKey = quote ? dmKey + ':quote:' + quote.sessionSuffix : dmKey

        if (resolved.isStop && resolved.stopHandle) {
          // F5：「停 #ab12」——按句柄精确停后台任务，不碰当前会话的前台任务
          const r = await bgTasks.stopByHandle(resolved.stopHandle)
          const rec = bgTasks.get(resolved.stopHandle)
          if (!r.ok && r.reason === 'not_found') {
            // 不是平台句柄（多半是引擎自己造的 task id——grok 会用自己的
            // background 工具接管长任务并教用户停一个 36 位 UUID，真机实锤）。
            // 用户意图明确是「停掉在跑的东西」→ 停当前会话前台任务，并把
            // 平台/引擎两套口令的区别说破。停止类消息绝不入队。
            const killedFg = sessionRuntime.stop(sessionKey)
            await sendCard(client, chatId, {
              title: killedFg ? bt(badge, '⏹ 已停止当前任务') : bt(badge, '⏹ 无运行中任务'),
              template: killedFg ? 'orange' : 'grey',
              body: [
                `#${resolved.stopHandle.slice(0, 12)}${resolved.stopHandle.length > 12 ? '…' : ''} 不是平台任务句柄（平台句柄是 4 位，见「已转后台」卡片）。`,
                killedFg
                  ? '已按你的意图**停止当前会话在跑的任务**。'
                  : '当前会话也没有在跑的任务。',
                '',
                '发「进度」可查看平台后台任务列表。',
              ].join('\n'),
            }).catch(() =>
              sendText(client, chatId, killedFg ? '⏹ 已停止当前任务' : '⏹ 无运行中任务'),
            )
            await dedupe.commit(messageId)
            return 'ok'
          }
          await sendCard(client, chatId, {
            title: r.ok ? bt(badge, `⏹ 已停止 · 任务 #${resolved.stopHandle}`) : bt(badge, '⏹ 没停成'),
            template: r.ok ? 'orange' : 'grey',
            body: r.ok
              ? `后台任务 #${resolved.stopHandle} 已发送停止信号。\n${rec?.promptPreview ? `任务：${rec.promptPreview}` : ''}`
              : `任务 #${resolved.stopHandle} 已经结束（${rec?.status === 'stopped' ? '此前已停止' : '已完成'}），无需再停。`,
          }).catch(() =>
            sendText(client, chatId, r.ok ? `⏹ 已停止 #${resolved.stopHandle}` : '⏹ 没停成，发「进度」查看'),
          )
          await dedupe.commit(messageId)
          return 'ok'
        }
        if (resolved.isStop) {
          const killed = sessionRuntime.stop(sessionKey)
          // F5：裸「停」只停前台；后台任务点名才停（红线）——但要把在跑的
          // 后台句柄列出来，别让用户以为「停」了个寂寞
          const bgRunning = bgTasks.listByChat(chatId).running
          const bgHint = bgRunning.length
            ? `\n\n后台还有 ${bgRunning.map((t) => `#${t.handle}`).join(' ')} 在跑（不受影响）——要停哪个就发「停 #句柄」。`
            : ''
          await sendCard(client, chatId, {
            title: killed
              ? bt(badge, '⏹ 已请求停止')
              : bt(badge, '⏹ 无运行中任务'),
            template: killed ? 'orange' : 'grey',
            body: killed
              ? `已向当前会话发送 SIGTERM。\n\`${sessionKey.slice(0, 48)}…\`${bgHint}`
              : `当前会话没有可停止的 grok 进程。${bgHint}`,
          }).catch(() =>
            sendText(
              client,
              chatId,
              killed ? '⏹ 已请求停止' : '⏹ 无运行中任务',
            ),
          )
          await dedupe.commit(messageId)
          return 'ok'
        }

        // H-P4：常用命令面板。放在 sessionKey 之后 —— 卡片要把真实 sessionKey
        // 带进按钮（回调里不重算，见 feishu-card.buildCommandCard 注释）。
        // 命令探针统一走 lib/command-probe.mjs（含剥包裹符号，教训见该文件注释）。
        if (matchCommand(resolved.body || roleSource || cleaned || '') === 'progress') {
          // F5.1：「进度/任务历史」→ 任务面板（网关代答，不进引擎，**纯读**）。
          // 在跑的带【停止】按钮、有结果的带【召回】按钮——结构化回调零打字。
          const view = bgTasks.listByChat(chatId)
          await sendRawCard(client, chatId, buildBgTasksPanel(view)).catch(() =>
            sendText(
              client,
              chatId,
              view.running.length
                ? `在跑：${view.running.map((r) => `#${r.handle}`).join(' ')}（发「停 #句柄」停止）`
                : '当前没有在跑或最近结束的后台任务。',
            ),
          )
          await dedupe.commit(messageId)
          return 'ok'
        }

        // 权限对账（网关代答，**纯读**，不进引擎）。
        // 为什么值得一个主动入口：「后台开了 ≠ Bot 能用」这个差异 2026-08-01
        // 在真机上解释了三轮才说清——token 是授权那一刻的快照，后台之后新开的
        // 不会自动进去。给用户一张随时能自查的表，比每次撞墙再解释省事。
        // owner 与租户走同一条路径：larkAuthTarget 对 owner 也有值（userRoot
        // 取 H_OWNER_ROOT/HOME），探测按 userRoot 当 HOME 找 lark-cli 凭据。
        if (matchCommand(resolved.body || roleSource || cleaned || '') === 'scopes') {
          if (!larkAuthTarget?.userRoot) {
            await sendText(client, chatId, '这个 Bot 还没绑定飞书身份，查不了权限。')
          } else {
            // ⚠️ 必须走 larkAuthBroker.probe：probeScopesForAuth 定义在 main 作用域，
            // 这里是 startApp 作用域**够不着**（2026-08-01 真机 handler crash
            // "probeScopesForAuth is not defined"——node --check 与 import 都抓不到，
            // ReferenceError 只在这条分支真被触发时才炸）。
            const probe = await larkAuthBroker?.probe(larkAuthTarget.uid, larkAuthTarget.userRoot).catch(() => null)
            if (!probe?.reachable) {
              // 探不到多半是没授权过或 token 失效——直说，别甩一张全 0 的表
              await sendText(
                client,
                chatId,
                '查不到权限状态：可能还没完成飞书授权，或 token 已失效。发「授权」重新授权后再试。',
              )
            } else {
              const card = buildScopeTableCard({
                requiredCount: larkStandardScopeCount(),
                appScopeCount: probe.appScopeCount,
                tokenScopeCount: probe.tokenScopeCount,
                missingInApp: probe.missingInApp,
                grantableByReauth: probe.grantableByReauth,
                forbidden: probe.forbidden,
                consoleUrl: probe.consoleUrl,
              })
              await sendRawCard(client, chatId, card).catch(async (e) => {
                log('scope card send fail', `uid=${larkAuthTarget.uid}`, String(e?.message || e).slice(0, 120))
                await sendText(
                  client,
                  chatId,
                  `权限对账：标准包 ${larkStandardScopeCount()} / 应用侧 ${probe.appScopeCount} / token ${probe.tokenScopeCount}。` +
                    `待重新授权 ${probe.grantableByReauth.length} 项，仍需后台开通 ${probe.missingInApp.length} 项。`,
                )
              })
              log(
                'scope card sent',
                `uid=${larkAuthTarget.uid}`,
                `app=${probe.appScopeCount}`,
                `token=${probe.tokenScopeCount}`,
                `forbidden=${probe.forbidden.length}`,
              )
            }
          }
          await dedupe.commit(messageId)
          return 'ok'
        }

        if (matchCommand(resolved.body || roleSource || cleaned || '') === 'menu') {
          await sendRawCard(
            client,
            chatId,
            buildCommandCard({
              title: '🧰 常用命令',
              body: '点按钮即可，无需打字。也可以随时发「菜单」调出这张卡片。',
              sessionKey,
            }),
          ).catch(() => sendText(client, chatId, '发送命令面板失败，请直接发「配置」。'))
          await dedupe.commit(messageId)
          return 'ok'
        }

        if (resolved.isNewTopic) {
          let seatDelivery
          if (ctx.engine === 'antigravity') {
            try {
              seatDelivery = await personalNewSessionSource({
                actor: senderOpenId, boundOpenId: cred.openId, chatId, messageId,
                cwd, role, sessionKey, chatType, senderType,
              })
            } catch {
              await sendText(client, chatId, '新会话仅限本人原私聊，原会话已保留。')
              await dedupe.commit(messageId)
              return 'ok'
            }
          }
          if (!String(body || '').trim()) {
            const queued = queueNewSessionCommand({
              sessionKey,
              chatId,
              cwd,
              role,
              seatDelivery,
              reason: 'user_new_cli',
              resetMarker: '(session reset by /new)',
            })
            if (queued.started) {
              void sendNewSessionResult({
                chatId,
                job: queued.job,
                statusCardId: queued.statusCardId,
                title: bt(badge, '🆕 新会话已就绪'),
              })
            }
            await dedupe.commit(messageId)
            return 'ok'
          }

          sessionRuntime.stop(sessionKey)
          sessionRuntime.bumpGeneration(sessionKey)
          const nextId = randomUUID()
          await mapStore.setEntry(sessionKey, {
            sessionId: nextId,
            rotatedAt: new Date().toISOString(),
            reason: 'user_new',
          })
          await appendHistory(
            historyRoot(cwd),
            sessionKey,
            {
              role: 'system',
              text: '(session reset by /new)',
              reset: true,
            },
            { limit: 40 },
          )
        }

        if (quote && !segmentedDocument) body = parsed.text.trim()
        const hasMedia = resources.length > 0 || (mediaResult.files || []).length > 0
        const modeHint = classifyMode(body, { hasMedia })
        log(
          'inbound',
          chatType || '?',
          chatId?.slice(0, 12),
          'from=',
          senderOpenId?.slice(0, 12),
          `role=${role}`,
          fromSticky ? 'sticky' : resolved.explicitRole ? 'explicit' : 'default',
          'cwd=',
          cwd,
          'len=',
          body.length,
          `mode=${modeHint.mode}`,
          `turns=${modeHint.maxTurns}`,
          `skey=${sessionKey.slice(0, 48)}`,
          resources.length ? `media=${resources.length}` : '',
        )

        void (arrival || inboundDebounce)
          .push(
            segmentedDocument ? `document:${sessionKey}:${messageId || randomUUID()}` : sessionKey,
            {
              text: body,
              messageId,
              meta: {
                ...(segmentedDocument ? { segmentedDocument } : {}),
                chatId,
                cwd,
                senderOpenId,
                chatType,
                modeHint,
                mediaFiles: mediaResult.files || [],
                hasMedia,
                role,
                badge,
                fromSticky,
                stickyRemainingMs,
              },
            },
            async (batch) => {
              const mergedBody = mergeDebouncedTexts(batch.texts)
              const ids = batch.messageIds
              const meta = batch.meta || {}
              const taskCwd = meta.cwd || cwd
              const taskChatId = meta.chatId || chatId
              const taskOpenId = meta.senderOpenId || senderOpenId
              const taskRole = meta.role || role || 'leader'
              const taskBadge = ctx.roleEnabled
                ? meta.badge ||
                  roleBadge(taskRole, {
                    fromSticky: meta.fromSticky,
                    stickyRemainingMs: meta.stickyRemainingMs || 0,
                  })
                : ''
              const taskHasMedia = Boolean(meta.hasMedia || meta.mediaFiles?.length)
              const taskMode = classifyMode(mergedBody, { hasMedia: taskHasMedia })
              const activeRunner = runnerAdapter.active(sessionKey)
              const backgroundRunner = bgTasks.listByChat(taskChatId).running.at(-1) || null
              const followUpIntent = quote ? { kind: quote.taskId ? 'follow_up' : 'new_task', parentTaskId: quote.taskId } : classifyFollowUp(mergedBody, {
                activeTaskId: activeRunner?.taskId || '',
                backgroundTaskId: backgroundRunner?.taskId || '',
              })
              const taskJournal = await taskSessionLog.accept({
                uid: ctx.kind === 'user' ? ctx.uid : '',
                engine: ctx.engine,
                taskMode,
                promptChars: mergedBody.length,
                hasMedia: taskHasMedia,
                mergedCount: batch.texts.length,
                intent: followUpIntent.kind,
                parentTaskId: followUpIntent.parentTaskId,
              })
              await followUpQueue.enqueue(deliveryScope, {
                requestId: taskJournal.taskId,
                taskId: taskJournal.taskId,
                ...(quotePilot && ['document-v1','resume-document-v1'].includes(meta.segmentedDocument?.kind)
                  ? { documentReference: meta.segmentedDocument.reference || meta.segmentedDocument.messageId } : {}),
                parentTaskId: followUpIntent.parentTaskId,
                kind: followUpIntent.kind,
                prompt: mergedBody,
                receiveId: taskChatId,
                sessionKey,
                taskMode: taskMode.mode,
                engine: ctx.engine,
              })

              const busy = sessionRuntime.isBusy(sessionKey)
              const qDepth = sessionQueue.depth(sessionKey)
              const yieldControlKey = `${cred.appId}:${sessionKey}`
              const canStartConcurrent =
                (meta.chatType || chatType) === 'p2p' &&
                foregroundYields.activeCount() < parallelPolicy.effectiveMax()
              const forcedYield = canStartConcurrent
                ? foregroundYields.request(yieldControlKey, 'new_task')
                : false
              if (forcedYield) {
                log(
                  'foreground yield requested',
                  `active=${foregroundYields.activeCount()}`,
                  `max=${parallelPolicy.effectiveMax()}`,
                  `sk=${sessionKey.slice(0, 40)}`,
                )
              } else if (busy || qDepth > 0) {
                const pos = qDepth + 1
                await sendCard(client, taskChatId, {
                  title: bt(taskBadge, '📥 已入队'),
                  template: 'turquoise',
                  body: [
                    `手头正忙，这条排在 **#${pos}**，忙完就开工。`,
                    batch.texts.length > 1
                      ? `（你连发的 ${batch.texts.length} 条我合并成一件事了）`
                      : '',
                    '',
                    `要做的事：${mergedBody.slice(0, 200)}${mergedBody.length > 200 ? '…' : ''}`,
                  ]
                    .filter(Boolean)
                    .join('\n'),
                }).catch(() =>
                  sendText(
                    client,
                    taskChatId,
                    `📥 排在 #${pos}，忙完就开工${batch.texts.length > 1 ? `（合并${batch.texts.length}条）` : ''}`,
                  ),
                )
              }

              sessionRuntime.markQueued(sessionKey)
              const job = sessionQueue.enqueue(sessionKey, async () => {
                const yieldMs = bgYieldMsFor(ctx, meta.chatType || chatType)
                const yieldLease = await foregroundYields.open(yieldControlKey, {
                  yieldable: yieldMs > 0,
                  maxActive: parallelPolicy.effectiveMax(),
                  appKey: cred.appId,
                  sessionKey,
                  engine: ctx.engine,
                  reason: 'runner_capacity',
                })
                if (yieldLease.waitedMs > 0) {
                  log(
                    'capacity granted',
                    `wait=${yieldLease.waitedMs}ms`,
                    `reason=${yieldLease.waitReason}`,
                    `engine=${ctx.engine}`,
                  )
                }
                sessionRuntime.unmarkQueued(sessionKey)
                await followUpQueue.markApplied(deliveryScope, taskJournal.taskId, taskJournal.taskId)
                sessionRuntime.clearStop(sessionKey)
                const started = Date.now()
                // A 方案（2026-07-30）：记下 lark-cli 审计日志的当前偏移，任务结束读增量。
                // 用偏移而非在日志里写标记——沙箱内 Bot 能读该日志，偏移只在 host 侧内存，
                // 它无法感知也无法针对性伪造；顺带 newSize<offset 就是 truncate 信号。
                const larkAuditHandle =
                  ctx.kind === 'user' && larkAuditEnabledFor(ctx.uid)
                    ? await larkAudit.begin(auditLogPathFor(ctx.uid))
                    : null
                let beat = 0
                // 流式卡片自己在动，再发心跳卡就是刷屏 → 流式活着时跳过
                let streaming = false
                /** @type {ReturnType<typeof createStreamCard>|null} */
                let streamCard = null
                /** F5：转后台后的句柄；work 内的标题/心跳按它标注 */
                let bgHandle = null
                let bgRegistration = null
                let incompleteRun = false
                const heartbeat = setInterval(() => {
                  if (streaming) return
                  beat += 1
                  const min = Math.round((Date.now() - started) / 60000)
                  const d = sessionRuntime.depth(sessionKey)
                  sendCard(client, taskChatId, {
                    title: bt(taskBadge, `⏳ ${bgHandle ? `后台 #${bgHandle} ` : ''}执行中 · ${min} 分钟`),
                    template: 'wathet',
                    body: [
                      `还在跑，第 **${min}** 分钟了，有结果马上发你。`,
                      d.children ? `（后台 ${d.children} 个子任务在干活）` : '',
                      '',
                      bgHandle ? `已转后台 · 想叫停就发「停 #${bgHandle}」。` : '想叫停就说「停」或 `/stop`。',
                    ]
                      .filter(Boolean)
                      .join('\n'),
                  }).catch(() =>
                    sendText(
                      client,
                      taskChatId,
                      `⏳ 还在跑，第 ${min} 分钟了（心跳 #${beat}）`,
                    ),
                  )
                }, 60_000)

                // F5：整个交付块（try/catch/finally 三条路）原样包进 work——
                // 转后台后它继续在后台跑完，完成/失败卡照推、记账照做，
                // **不抄第二份交付代码**（抄了必然漂移）。
                const work = (async () => {
                const seatContext = ctx.engine==='antigravity' && ids.length>0 ? {
                  seatDelivery:{messageId:ids[0],messageIds:ids,sender:taskOpenId,chatType:meta.chatType||chatType},
                  seatInputs:(meta.mediaFiles || []).map(({path,bytes})=>({path,bytes})),
                } : {}
                let retryAttempt = 0
                let authRetryStarted = false
                let followUpOutcome = 'failed'
                // F5.3：主跑是否已收场/成功 + 半成品 + 「主跑期间授权完成」的
                // 补偿闩（对抗审查：门闸只 return 会把已完成的授权永久丢弃）
                let mainRunSettled = false
                let mainRunOk = false
                let mainRunPartial = ''
                let userActionSeen = false
                let pendingAuthRetry = null
                const retryAfterAuth = async (reason = '飞书授权') => {
                  if (authRetryStarted || incompleteRun || sessionRuntime.wasStopRequested(sessionKey)) return
                  // F5.3 门闸：原任务还在跑就不重跑——授权一完成，原进程里的
                  // lark-cli 轮询自己就通了；从零再起一份=双倍额度+撞同一堵墙
                  //（尉鸿轩 07-28 实锤：原任务与授权重跑并行，双双 12min 超时）。
                  // 但**只推迟不丢弃**：记进 pendingAuthRetry，主跑失败收场时
                  // 在 catch 尾部补触发（授权卡承诺过「完成后自动续跑」）。
                  if (!mainRunSettled) {
                    pendingAuthRetry = reason
                    log('auth retry deferred: original still running', `uid=${ctx.uid}`, reason)
                    return
                  }
                  // 主跑没撞过授权墙且已成功 → 没有要补的活，别白烧一遍额度
                  if (mainRunOk && !userActionSeen) {
                    log('auth retry skipped: task already succeeded', `uid=${ctx.uid}`, reason)
                    return
                  }
                  authRetryStarted = true
                  const retrySessionKey = seatContext.seatDelivery ? sessionKey : `${sessionKey}:auth-retry:${Date.now()}`
                  const attempt = ++retryAttempt
                  try {
                    const retryReply = await runTask(mergedBody, {
                      ...seatContext,
                      runnerTaskId: `${taskJournal.taskId}:auth-retry:${attempt}`,
                      runnerRpcRequestId: `${taskJournal.runId}:auth-retry:${attempt}`,
                      sessionKey: retrySessionKey,
                      chatId: taskChatId,
                      cwd: taskCwd,
                      mapStore,
                      // F5.3：把主跑的半成品带上衔接，别让引擎从零重做
                      historyText: [quote?.history, mainRunPartial
                        ? `（权限已补齐，这是上一轮未完成的输出片段，请衔接推进）\n${mainRunPartial.slice(-3000)}`
                        : ''].filter(Boolean).join('\n'),
                      ...(quote ? { replayable: false } : {}),
                      sessionRuntime,
                      role: taskRole,
                      hasMedia: taskHasMedia,
                      taskMode,
                      // F5.3：重跑 child 挂原会话键（用户的「停」够得着，不然
                      // 这条链对用户完全不可停）；停止判定同前台语义
                      onChildSpawn: (child) =>
                        sessionRuntime.registerChild(sessionKey, child),
                      isStopped: () => sessionRuntime.wasStopRequested(sessionKey),
                    })
                    const retryDeliveryId = randomUUID()
                    const retryTitle = bt(taskBadge, '✅ 授权后任务已完成')
                    const retryBody = String(retryReply || '(无文本输出)').slice(0, 8000)
                    const retryTerminal = {
                      type: 'task_completed',
                      payload: {
                        durationMs: Date.now() - started,
                        replyChars: String(retryReply || '').length,
                        background: Boolean(bgHandle),
                        authRetry: true,
                      },
                    }
                    const retryDelivery = await runDurableDelivery({
                      taskJournal,
                      deliveryId: retryDeliveryId,
                      receiveId: taskChatId,
                      kind: 'auth_retry_success',
                      background: Boolean(bgHandle),
                      payload: {
                        kind: 'card',
                        title: retryTitle,
                        body: retryBody,
                        template: 'green',
                      },
                      terminalEvent: retryTerminal,
                      deliver: (record) => sendCard(client, taskChatId, {
                        title: retryTitle,
                        template: 'green',
                        body: retryBody,
                      }, 'chat_id', record.requestUuid),
                    })
                    log('auth retry delivered', `uid=${ctx.uid}`, reason, `message_id=${retryDelivery.messageId || '(missing)'}`)
                  } catch (retryErr) {
                    if (retryErr?.code === 'DELIVERY_BLOCKED') return
                    if (retryErr?.code === 'DELIVERY_PENDING') {
                      log('auth retry result pending delivery', `uid=${ctx.uid}`, reason)
                      return
                    }
                    const incomplete = incompleteDelivery(retryErr, {
                      durationMs: Date.now() - started, background: Boolean(bgHandle), authRetry: true,
                    })
                    if (incomplete) {
                      const retryJournal = mainRunOk ? await taskSessionLog.accept({
                        uid: ctx.kind === 'user' ? ctx.uid : '', engine: ctx.engine, taskMode,
                        taskId: `${taskJournal.taskId}:auth-retry`, parentTaskId: taskJournal.taskId, intent: 'follow_up',
                      }) : taskJournal
                      if (bgHandle) bgTasks.recordResult(bgHandle, {
                        ok: false, status: incomplete.status, reply: incomplete.card.body,
                      })
                      await deliverIncomplete(incomplete, { taskJournal: retryJournal, receiveId: taskChatId })
                      return
                    }
                    authRetryStarted = false
                    const permissionAgain = await maybeSendPermissionCard(client, taskChatId, retryErr, {
                      onAuthorized: () => retryAfterAuth('追加权限'),
                    })
                    if (!permissionAgain) {
                      const retryFailure = {
                        type: 'task_failed',
                        payload: {
                          durationMs: Date.now() - started,
                          background: Boolean(bgHandle),
                          authRetry: true,
                          retryable: false,
                        },
                      }
                      const retryFailureTitle = bt(taskBadge, '⚠️ 授权后续跑失败')
                      const retryFailureBody = presentTaskFailure(retryErr?.message, retryErr?.partialOutput).body
                      await runDurableDelivery({
                        taskJournal,
                        deliveryId: randomUUID(),
                        receiveId: taskChatId,
                        kind: 'auth_retry_failed',
                        background: Boolean(bgHandle),
                        payload: {
                          kind: 'card',
                          title: retryFailureTitle,
                          body: retryFailureBody,
                          template: 'red',
                        },
                        terminalEvent: retryFailure,
                        throwPending: false,
                        deliver: (record) => sendCard(client, taskChatId, {
                          title: retryFailureTitle,
                          template: 'red',
                          body: retryFailureBody,
                        }, 'chat_id', record.requestUuid),
                      })
                    }
                  }
                }
                try {
                  const histLimit = Number(process.env.CHAT_HISTORY_LIMIT || 12)
                  const taskPreview =
                    mergedBody.slice(0, 280) +
                    (mergedBody.length > 280 ? '…' : '')

                  // H-P5 流式：一张卡从「开始」一路刷到「完成」，替代
                  // 开始卡 + 每分钟心跳卡 + 完成卡三张。仅单聊（群里多人刷同
                  // 一张卡体验混乱），且任何一步失败就回落到原来的三卡路径。
                  streamCard =
                    streamReplyEnabled() && (meta.chatType || chatType) === 'p2p'
                      ? createStreamCard({
                          client,
                          chatId: taskChatId,
                          title: bt(taskBadge, '⏳ 思考中'),
                          log,
                        })
                      : null

                  // Quicksilver 感知延迟：先发「开始」卡，scaffold/history 并行准备。
                  // 2026-08-11 活人感改版：任务在前，cwd/模式/session 等技术元数据
                  // 压成尾部小注（诊断仍用得上，别再当正文怼给用户）。
                  const startBody = [
                    quote?.label,
                    '**接到，这就干：**',
                    taskPreview,
                    batch.texts.length > 1 ? `（你连发的 ${batch.texts.length} 条我合并成一件事了）` : '',
                    meta.mediaFiles?.length ? `（带 ${meta.mediaFiles.length} 个附件）` : '',
                    '',
                    [
                      taskBadge ? `身份 ${taskBadge}` : '',
                      `${taskMode.mode}/${taskMode.maxTurns}`,
                      `cwd \`${taskCwd}\``,
                    ]
                      .filter(Boolean)
                      .join(' · '),
                    `session \`${sessionKey.slice(0, 42)}…\``,
                  ]
                    .filter(Boolean)
                    .join('\n')

                  // 流式起卡失败（权限/老客户端/网络）→ streaming 保持 false，
                  // 下面照旧发三张卡，用户完全无感。
                  if (streamCard) streaming = await streamCard.start(startBody)

                  const startCardP = streaming
                    ? Promise.resolve()
                    : sendCard(client, taskChatId, {
                        title: bt(taskBadge, '🚀 开工'),
                        template: 'wathet',
                        body: startBody,
                      }).catch(() =>
                        sendText(
                          client,
                          taskChatId,
                          `🚀 开工：${taskPreview}\n（${taskMode.mode}/${taskMode.maxTurns} · cwd ${taskCwd}）`,
                        ),
                      )

                  const prepP = (async () => {
                    await ensureWorkspaceScaffold(taskCwd)
                    if (quote) return quote.history
                    // short 模式默认不注 history，减 prompt 体积与磁盘 IO
                    const injectHist =
                      taskMode.mode !== 'short' ||
                      process.env.CHAT_HISTORY_ON_SHORT === '1'
                    if (!injectHist) {
                      await appendHistory(
                        historyRoot(taskCwd),
                        sessionKey,
                        {
                          role: 'user',
                          text: mergedBody,
                          openId: taskOpenId,
                        },
                        { limit: Math.max(histLimit * 2, 40) },
                      )
                      return ''
                    }
                    await appendHistory(
                      historyRoot(taskCwd),
                      sessionKey,
                      {
                        role: 'user',
                        text: mergedBody,
                        openId: taskOpenId,
                      },
                      { limit: Math.max(histLimit * 2, 40) },
                    )
                    const hist = await loadHistory(
                      historyRoot(taskCwd),
                      sessionKey,
                      histLimit,
                    )
                    const prior = hist.slice(0, -1)
                    return formatHistoryForPrompt(prior, {
                      maxChars: Number(
                        process.env.CHAT_HISTORY_MAX_CHARS || 3000,
                      ),
                    })
                  })()

                  const [, historyText] = await Promise.all([startCardP, prepP])

                  // 2026-09-06 服务端确定性召回注入（灰度门 H_MEMORY_RECALL_INJECT_UIDS）：
                  // 用租户自己的 ai-memory 检索 top-k 拼成「相关记忆」块，随 runOptions 送到
                  // Runner，在历史块之后、当前任务之前注入。只对沙箱租户、私聊；超时/异常
                  // 一律跳过（recallForTask 永不抛），任务主链不等它出错。
                  const recall = quote ? { items: 0, text: '', reason: 'quoted-task' } : await recallForTask({
                    uid: ctx.uid,
                    kind: ctx.kind,
                    chatType: meta.chatType || chatType,
                    text: mergedBody,
                    historyText,
                    taskMode,
                    log,
                  })
                  memoryGauge.recall(recall)

                  const runOptions = {
                    ...(quote ? { replayable: false } : {}),
                    ...(meta.segmentedDocument ? { segmentedDocument: meta.segmentedDocument, senderOpenId: taskOpenId, replayable: false } : {}),
                    ...seatContext,
                    runnerTaskId: taskJournal.taskId,
                    sessionKey,
                    chatId: taskChatId,
                    cwd: taskCwd,
                    mapStore,
                    historyText,
                    recallText: recall.text || '',
                    recallItems: recall.items || 0,
                    sessionRuntime,
                    role: taskRole,
                    hasMedia: taskHasMedia,
                    taskMode,
                    // F5.3：child 注册按任务当前归属路由——转过后台的任务，
                    // 续跑轮新 spawn 的 child 挂进同一后台句柄（停止按钮才够
                    // 得着）。attach 失败=句柄已被停止/结束：任务已被用户终结，
                    // 新轮立即按停止收场，**绝不回落前台注册**（会被前台「停」
                    // 误伤、抹掉停止旗标、isBusy 虚高——对抗审查 major）。
                    onChildSpawn: (child) => {
                      if (!bgHandle) {
                        sessionRuntime.registerChild(sessionKey, child)
                        return
                      }
                      if (!bgTasks.attachChild(bgHandle, child)) {
                        child.hStopRequested = true
                        try {
                          child.kill('SIGTERM')
                        } catch {
                          /* ignore */
                        }
                      }
                    },
                    // F5.3：任务级停止 oracle——后台任务看句柄状态（stopByHandle
                    // 不设键级旗标），前台任务才看键级旗标。续跑轮据此判停，
                    // 绝不读裸「停」/「/new」污染的 session 级 stopRequested。
                    isStopped: () =>
                      bgHandle
                        ? bgTasks.get(bgHandle)?.status !== 'running'
                        : sessionRuntime.wasStopRequested(sessionKey),
                    // 群聊不转后台（bgYieldMsFor=0），续跑会把会话队列占到
                    // 36 分钟——群聊维持单轮旧语义（对抗审查 minor）
                    maxContinueRounds:
                      (meta.chatType || chatType) === 'p2p' ? undefined : 0,
                    // 每块 stdout 都把**累积全量**推给卡片；push 内部节流 + 吞异常
                    onProgress: streaming ? (text) => streamCard.push(text) : null,
                    // Kimi 工具可能进入需要真人点击的 device-flow。这个动作不能
                    // 只留在两分钟前的旧流式卡里，更不能等 15 分钟超时后才送达：
                    // 一发现链接就发会话底部新卡，runner 保持运行等待授权完成。
                    onUserActionRequired: async (request) => {
                      userActionSeen = true
                      if (request.kind === 'antigravity_permission') {
                        return sendToolReview(client, ctx, cred, {
                          actor: taskOpenId, chat: taskChatId, chatType: meta.chatType || chatType, source: ids[0],
                        }, request)
                      }
                      let actionUrl = request.kind === 'feishu_cli_auth' ? '' : request.url || ''
                      let actionBody = request.message || '任务正在等待你的操作，完成后会自动继续。'
                      let authGuidance = null
                      if (request.kind === 'feishu_cli_auth' && larkAuthTarget && larkAuthBroker) {
                        try {
                          // 域推断补强（2026-08-01 真机）：授权墙那段输出里通常只有
                          // device code，从 grok 的 stdout 正则抠不出「这次要什么权限」
                          // ——实测它跑了 calendar +agenda，卡上仍是 mode=recommend，
                          // 于是引导甩出全部 374 项缺口而不是日历那 24 项。
                          // 审计日志是**平台自己落的真实调用记录**，拿它定域比解析
                          // LLM 输出可靠得多；collect 是纯读，不推进 offset，中途调安全。
                          let domains = request.domains || []
                          if (!domains.length && !request.scopes?.length && larkAuditHandle) {
                            const audited = await larkAudit.collect(larkAuditHandle).catch(() => null)
                            const fromAudit = auditedDomains(audited)
                            if (fromAudit.length) {
                              domains = fromAudit
                              log('lark auth domains from audit', `uid=${ctx.uid}`, fromAudit.join(','))
                            }
                          }
                          const flow = await larkAuthBroker.start({
                            uid: larkAuthTarget.uid,
                            userRoot: larkAuthTarget.userRoot,
                            domains,
                            scopes: request.scopes || [],
                            // 推出域了就不该再退回推荐集——那会让引导重新覆盖全部缺口
                            recommend: Boolean(request.recommend) && !domains.length,
                            onComplete: async ({ ok }) => {
                              // 跟发「一次补齐」对账卡放在续跑之前 void 掉：
                              // retryAfterAuth 会等任务整个重跑完，卡不能等它
                              if (ok) void followUpFullReauth(taskChatId)
                              if (ok) await retryAfterAuth('飞书权限授权')
                              else await sendCard(client, taskChatId, {
                                title: '⚠️ 飞书授权未完成',
                                template: 'orange',
                                body: '授权链接已过期或未完成。平台会在下一次检测到缺权时重新生成申请卡。',
                              })
                            },
                          })
                          actionUrl = flow.url
                          authGuidance = flow.guidance || null
                          const requested = request.scopes?.length
                            ? `本次仅申请所需权限：\`${request.scopes.join('  ')}\`。`
                            : domains.length
                              ? `本次按业务域申请：\`${domains.join('  ')}\`。`
                              : '本次使用飞书官方推荐的最小可自动审批权限集合。'
                          actionBody = `已锁定当前机器人。点击按钮只会授权当前机器人，不会让你选择已有机器人或创建新机器人；${requested}完成后平台会自动续跑原任务。`
                        } catch (err) {
                          log('lark auth broker start fail', `uid=${larkAuthTarget.uid}`, String(err.message || err).slice(0, 120))
                        }
                      }
                      const actionTitle = bt(taskBadge, `🔐 ${request.title || '需要你操作'}`)
                      await sendActionCard(client, taskChatId, {
                        title: actionTitle,
                        template: 'orange',
                        body: actionBody,
                        buttons: actionUrl
                          ? [{ text: request.kind === 'feishu_cli_auth' ? '授权当前机器人' : '去完成授权', url: actionUrl, primary: true }]
                          : [],
                      }).catch(() =>
                        sendText(
                          client,
                          taskChatId,
                          actionUrl ? `${actionBody}\n${actionUrl}` : actionBody,
                        ),
                      )
                      await deliverConsoleGuidance(taskChatId, authGuidance)
                      log('user action delivered', request.kind, `uid=${ctx.uid}`)
                    },
                  }
                  let runnerAttempt = 0
                  const reply = await runWithSelfBackgroundGuard({
                    prompt: mergedBody,
                    execute: (nextPrompt) => runTask(nextPrompt, {
                      ...runOptions,
                      runnerRpcRequestId: `${taskJournal.runId}:main:${runnerAttempt++}`,
                    }),
                    log,
                  })
                  mainRunSettled = true
                  mainRunOk = true
                  // 对账：Bot 声称「已触发授权卡」，可平台这一轮一张卡都没发过。
                  // 2026-08-01 真机就是这个形态（grok 照抄历史里自己上次的话，
                  // 一次 lark-cli 都没调），用户等的卡永远不会来。
                  // 决策依据是平台自己的权限探测，不是 Bot 的措辞——探测说不缺
                  // 就只记一行日志，不打扰用户（见 claimsLarkAuthTriggered 注释）。
                  if (!userActionSeen && larkAuthTarget && larkAuthBroker && claimsLarkAuthTriggered(reply)) {
                    // 补发成功要置 userActionSeen——否则授权完成后 retryAfterAuth
                    // 会因「主跑已成功且没撞过授权墙」直接 skip，续跑承诺就落空了
                    const reissued = await reconcileClaimedAuth({
                      chatId: taskChatId,
                      onAuthorized: retryAfterAuth,
                    }).catch((e) => {
                      log('auth claim reconcile fail', String(e?.message || e).slice(0, 120))
                      return false
                    })
                    if (reissued) userActionSeen = true
                  }
                  const sec = Math.round((Date.now() - started) / 1000)
                  // A 方案：把"本次真实执行了哪些飞书调用"作为事实附在结果末尾。
                  // 刻意不做"你在撒谎"的判断——语义检测不可靠（"表格改好了"不含
                  // "已写入"），机器替人下结论会误伤；把真实命令名摆出来，用户自己
                  // 对照 Bot 的说法即可。零调用时不加（纯聊天不需要这行噪音）。
                  // ⚠️ 只拼进**发送载荷**，绝不改 reply 本身——reply 还要喂记忆捕获
                  // 与 replyChars 统计，平台附加信息不该混进用户记忆。
                  let larkFacts = ''
                  if (larkAuditHandle) {
                    const audited = await larkAudit.collect(larkAuditHandle)
                    // P0 门禁（契约 2026-08-03.3）：零调用不再一律静默——回复含
                    // 交付声明时披露「本次未调用任何飞书命令」，让假完成当场有反证；
                    // tampered 也无条件披露（旧条件会把它一起吞掉）。
                    const line = resolveLarkFactLine({
                      audited,
                      reply,
                      formatFactLine: larkAudit.formatFactLine,
                    })
                    if (line) {
                      larkFacts = `\n\n---\n${line}`
                      log(
                        'lark-audit',
                        `uid=${ctx.uid}`,
                        `calls=${audited.calls.length}`,
                        `writes=${audited.writes.length}`,
                        audited.tampered ? 'TAMPERED' : '',
                      )
                    }
                  }
                  // 提醒回执对账（2026-09-20）：用户要的是到点提醒、网关账本里却没有成功
                  // 的 create，就把平台记录附在结果末尾。判据是网关看见的事实，不是 Bot
                  // 的措辞——09-18 真机 Bot 被 400 后只字未提，措辞判据漏过，用户以为设好了。
                  // 同 larkFacts：只拼进发送载荷，绝不改 reply。
                  let reminderFacts = ''
                  if (typeof scheduleGateway?.ledgerSince === 'function') {
                    const line = resolveReminderFactLine({
                      ledger: scheduleGateway.ledgerSince(started),
                      prompt: mergedBody,
                    })
                    if (line) {
                      reminderFacts = `\n\n---\n${line}`
                      log('reminder receipt missing', `uid=${ctx.uid}`, line.slice(0, 96))
                    }
                  }
                  // F5.1：后台任务把结果摘要记进注册表——任务面板「召回」按钮的数据源
                  if (bgHandle) bgTasks.recordResult(bgHandle, { ok: true, sec, reply })
                  // 流式：收尾一次性落定标题 + 正文 + 关流式（关不掉的后果见
                  // stream-card.mjs 注释：聊天栏卡在「生成中」且按钮点了不响应）。
                  // 收尾失败 → delivered=false → 照旧补发一张普通完成卡，
                  // 宁可多一张卡，也不能把回复弄丢。
                  // 按钮里直接嵌免登链接 → 一次点击直达后台。拿不到链接就退回
                  // callback 两跳路径；背景任务不会用旧流式卡承载最终正文。
                  const [cfgUrl, memUrl] = (meta.chatType || chatType) === 'p2p'
                    ? await Promise.all([
                        dashboardUrl().catch(() => ''),
                        dashboardUrl('memory').catch(() => ''),
                      ])
                    : ['', '']
                  const deliveryId = randomUUID()
                  const successTitle = bt(
                    taskBadge,
                    `✅ 完成${bgHandle ? ` · 后台 #${bgHandle}` : ''} · ${sec}s`,
                  )
                  const completionEvent = {
                    type: 'task_completed',
                    payload: {
                      durationMs: Date.now() - started,
                      replyChars: reply.length,
                      background: Boolean(bgHandle),
                    },
                  }
                  const durableDelivery = await runDurableDelivery({
                    taskJournal,
                    deliveryId,
                    receiveId: taskChatId,
                    kind: 'success',
                    background: Boolean(bgHandle),
                    payload: {
                      kind: 'card',
                      title: successTitle,
                      body: reply + larkFacts + reminderFacts,
                      template: 'green',
                      enableForward: !(cfgUrl || memUrl),
                    },
                    terminalEvent: completionEvent,
                    deliver: (record) => deliverFinalResult({
                      streaming,
                      streamCard,
                      backgroundHandle: bgHandle,
                      sealPayload: {
                        heading: bt(taskBadge, `✅ 完成 · 后台 #${bgHandle} · ${sec}s`),
                        body: '跑完了，结果在下面这条 ⬇️',
                      },
                      inlinePayload: {
                        heading: bt(taskBadge, `✅ 完成 · ${sec}s`),
                        body: reply + larkFacts,
                        extraElements: [
                          ...buildCommandButtonRowsV2(sessionKey, {
                            configUrl: cfgUrl,
                            memoryUrl: memUrl,
                            feedbackUrl,
                          }),
                        ],
                        enableForward: !(cfgUrl || memUrl),
                      },
                      sendFresh: () =>
                        sendReply(client, taskChatId, reply + larkFacts, {
                          title: successTitle,
                          template: 'green',
                          forceCard: true,
                          extraElements: [
                            ...buildCommandButtonRowsV1(sessionKey, {
                              configUrl: cfgUrl,
                              memoryUrl: memUrl,
                              feedbackUrl,
                            }),
                          ],
                          enableForward: !(cfgUrl || memUrl),
                        }, 'chat_id', record.requestUuid),
                    }),
                  })
                  const delivery = durableDelivery.result
                  streaming = delivery.streaming
                  const delivered = delivery.deliveredInline
                  const replyMsgId = delivery.messageId
                  health.lastOutboundOkAt = Date.now()
                  health.lastError = null

                  // H-P6.2：网关层确定性记忆捕获。沙箱内跑不了 hooks，只靠
                  // AGENTS.md 指令让助手"自觉写"是概率性的；这里由网关自己
                  // 判一次，与指令式自路由互为冗余。fire-and-forget，绝不
                  // 阻塞回复；内部吞掉一切异常并过隐私门。
                  if (ctx.kind === 'user') {
                    void captureExchange(ctx.uid, {
                      userText: mergedBody,
                      replyText: reply,
                      log,
                    }).then((result) => {
                      memoryGauge.capture(result)
                      if (result?.written > 0) {
                        capturedMemoryRefresh.schedule(ctx.uid, ctx.org)
                      } else if (result?.skipped) {
                        log('memory capture skipped', ctx.uid, result.skipped)
                      }
                    }).catch((err) => {
                      memoryGauge.captureFail()
                      log('memory capture fail', ctx.uid, String(err?.message || err).slice(0, 140))
                    })
                  }

                  // 完成卡统一在卡内放横排按钮。飞书 follow-up 气泡没有布局参数，
                  // 客户端固定竖排；后台最终新卡若再挂气泡会出现截图中的错位。
                  // A2：user app 上报使用量到控制面（best-effort）
                  if (ctx.kind === 'user' && controlClient?.enabled) {
                    void controlClient.reportUsage(ctx.uid, true).catch(() => {})
                  }
                  if (ctx.kind === 'owner') void appendFriction(ROOT, {
                    role: taskRole,
                    kind: 'task_ok',
                    summary: String(mergedBody).slice(0, 200),
                    detail: String(reply).slice(0, 400),
                    sessionKey,
                    cwd: taskCwd,
                    ok: true,
                    sec,
                    tags: ['bridge'],
                  }).catch(() => {})
                  // BYOS 用户走另一条：**只记形状，一个字正文都不落**。
                  // 上面那份记原话是因为那是管理员本人的数据；同样写法用在
                  // 租户身上就是隐私事故（详见 lib/user-friction.mjs 开头）。
                  if (ctx.kind === 'user' && ctx.uid) void appendUserFriction(ROOT, ctx.uid, {
                    kind: 'task_ok',
                    ok: true,
                    sec,
                    promptChars: String(mergedBody || '').length,
                    replyChars: String(reply || '').length,
                  })

                  // 任务完成后主动评估是否提醒进化（冷却内静默）。租户只读本人
                  // 的无正文摩擦统计，状态/提案落在本人目录，绝不复用 owner 全局数据。
                  if (ctx.kind === 'owner' || ctx.kind === 'user') void maybeProactiveEvolveAdvise(client, taskChatId, {
                    role: ctx.kind === 'user' ? 'all' : taskRole,
                  })
                  if (ctx.kind === 'user' && (meta.chatType || chatType) === 'p2p') {
                    void sendSkillProposal(client, taskChatId, {
                      force: false,
                      focusLatest: true,
                      requesterOpenId: taskOpenId,
                    }).catch((error) =>
                      log('skill proactive suggest fail', `uid=${ctx.uid}`, String(error?.message || error).slice(0, 140)),
                    )
                  }
                  await appendHistory(
                    historyRoot(taskCwd),
                    sessionKey,
                    {
                      role: 'assistant',
                      text: String(reply).slice(0, 2000),
                    },
                    { limit: Math.max(histLimit * 2, 40) },
                  )
                  for (const id of ids) await dedupe.commit(id)
                  // H-P3.5：user 会话收尾后延迟同步 grok 原生记忆 → ai-memory
                  //（debounce 90s，等 grok 进程把记忆落盘）。owner 不走。
                  if (ctx.kind === 'user' && ctx.uid) scheduleMemorySync(ctx.uid, ctx.org)
                  followUpOutcome = 'completed'
                  void kimiShadow.run({
                    scope: deliveryScope,
                    taskId: taskJournal.taskId,
                    prompt: mergedBody,
                    sourceEngine: ctx.engine,
                    primaryText: reply,
                    primaryDurationMs: Date.now() - started,
                  }).catch(() => {})
                  log(
                    'outbound ok',
                    'chars=',
                    reply.length,
                    'sec=',
                    sec,
                    batch.texts.length > 1
                      ? `merged=${batch.texts.length}`
                      : '',
                  )
                } catch (err) {
                  mainRunSettled = true
                  mainRunPartial = String(err?.partialOutput || '').trim()
                  const msg = String(err.message || err).slice(0, 800)
                  if (err?.code === 'DELIVERY_BLOCKED') {
                    followUpOutcome = 'delivery_blocked'
                    health.lastError = err.message
                    health.lastErrorAt = Date.now()
                    for (const id of ids) await dedupe.commit(id)
                    return
                  }
                  if (err?.code === 'DELIVERY_PENDING') {
                    followUpOutcome = 'delivery_pending'
                    health.lastError = 'result delivery pending retry'
                    health.lastErrorAt = Date.now()
                    log('result pending durable delivery', `task=${taskJournal.taskId}`)
                    for (const id of ids) await dedupe.commit(id)
                    return
                  }
                  if (err?.code === LARK_PERMISSION_REQUIRED && !sessionRuntime.wasStopRequested(sessionKey)) {
                    const sent = await maybeSendPermissionCard(client, taskChatId, err, {onAuthorized:retryAfterAuth})
                    if (sent) {
                      userActionSeen = true
                      followUpOutcome = null
                      await taskJournal.event('task_auth_pending', {retryable:true})
                      for (const id of ids) await dedupe.commit(id)
                      if (streaming && streamCard) {
                        streaming=false
                        await streamCard.finish({heading:bt(taskBadge,'🔐 等待飞书授权'),body:'请查看本私聊中的权限卡。授权后接着处理原消息。',template:'orange'}).catch(()=>{})
                      }
                      return
                    }
                  }
                  if (incompleteStatus(err)) {
                    incompleteRun = true
                    followUpOutcome = null
                    for (const id of ids) await dedupe.commit(id)
                    if (bgRegistration) await bgRegistration
                    const incomplete = incompleteDelivery(err, { durationMs: Date.now() - started, background: Boolean(bgHandle) })
                    if (bgHandle) bgTasks.recordResult(bgHandle, {
                      ok: false, status: incomplete.status, sec: Math.round((Date.now() - started) / 1000), reply: incomplete.card.body,
                    })
                    try {
                      const receipt = await deliverIncomplete(incomplete, {
                        taskJournal, receiveId: taskChatId, streamCard, streaming, backgroundHandle: bgHandle,
                        title: bt(taskBadge, incomplete.card.title + (bgHandle ? ` · 后台 #${bgHandle}` : '')),
                      })
                      if (!receipt.pending && !receipt.blocked) streaming = false
                      followUpOutcome = incomplete.status
                    } catch (deliveryError) {
                      log('incomplete receipt enqueue failed', `task=${taskJournal.taskId}`, deliveryError?.code || 'unknown')
                    }
                    return
                  }
                  health.lastError = msg
                  health.lastErrorAt = Date.now()
                  log('handle error', msg)
                  // 失败归类的梯子提到 lib/user-friction.mjs 两边共用：
                  // 原来这里内联一份、用户那条再抄一份，早晚改歪一边。
                  const failKind = classifyFailure(msg)
                  if (ctx.kind === 'owner') void appendFriction(ROOT, {
                    role: taskRole,
                    kind: failKind,
                    summary: msg.slice(0, 240),
                    detail: String(mergedBody).slice(0, 400),
                    sessionKey,
                    cwd: taskCwd,
                    ok: false,
                    tags: ['bridge'],
                  }).catch(() => {})
                  // 用户侧：连错误文本都不留 —— 引擎报错里可能回显提示词片段。
                  // 只留归类结果，够回答「是不是一直在超时」。
                  if (ctx.kind === 'user' && ctx.uid) void appendUserFriction(ROOT, ctx.uid, {
                    kind: failKind,
                    ok: false,
                    promptChars: String(mergedBody || '').length,
                  })
                  const stopped = /stopped by user/i.test(msg)
                  followUpOutcome = stopped ? 'cancelled' : 'failed'
                  // F5.1：失败/被停也记摘要（召回时如实显示当时的失败信息）
                  if (bgHandle)
                    bgTasks.recordResult(bgHandle, {
                      ok: false,
                      sec: Math.round((Date.now() - started) / 1000),
                      reply: String(err?.partialOutput || msg),
                    })
                  const bgTag = bgHandle ? ` · 后台 #${bgHandle}` : ''
                  const failTitle = stopped
                    ? bt(taskBadge, `⏹ 已停止${bgTag}`)
                    : bt(taskBadge, `⚠️ 执行失败${bgTag}`)
                  const presented = presentTaskFailure(msg, err?.partialOutput)
                  const failBody = stopped
                    ? '任务已被「停」/ `/stop` 中止。'
                    : presented.body
                  // 出错时那张流式卡还开着 —— 不收尾就会永远「生成中」，而且
                  // 流式模式下卡片回调无法更新卡片（常用命令按钮会哑）。
                  // 有 partialOutput 就一并留在卡上，别让用户白等一场。
                  const partial = String(err?.partialOutput || '').trim()
                  const failFull = partial && presented.includePartial
                    ? `${failBody}\n\n---\n\n**已产出的部分**\n\n${partial}`
                    : failBody
                  // 零回复 owner 告警（2026-09-04）。判据是「用户那头一片空白」＝
                  // 非用户主动停 + 一个字都没产出，正是 82 次普查样本的形态。
                  // 此前这类失败**零告警**：只能等用户来反馈（杨平隔了三周）。
                  // ⚠️ 只发归类与错误头部，不带 prompt/正文——告警通道是 owner 单聊，
                  // 租户任务的内容不该流过去。完整 usage（out_tok/turns）在 worker
                  // 侧 trace 的 `zero reply` 日志行里，那儿才拿得到。
                  if (!stopped && !partial) {
                    void sendOwnerAlert({
                      title: '⚠️ 任务零回复',
                      template: 'orange',
                      body: [
                        `uid=${ctx.uid || ctx.kind || '?'}`,
                        `engine=${ctx.engine || '?'}`,
                        `kind=${failKind}`,
                        `present=${presented.kind}`,
                        `dur=${Math.round((Date.now() - started) / 1000)}s`,
                        `err=${msg.replace(/\s+/g, ' ').slice(0, 200)}`,
                      ].join('\n'),
                    }).catch((e) =>
                      log('zero reply alert fail', String(e?.message || e).slice(0, 120)),
                    )
                  }
                  const failureTerminal = {
                    type: stopped ? 'task_cancelled' : 'task_failed',
                    payload: {
                      durationMs: Date.now() - started,
                      background: Boolean(bgHandle),
                      partialChars: partial.length,
                      retryable: Boolean(userActionSeen || pendingAuthRetry),
                    },
                  }
                  const failDeliveryId = randomUUID()
                  const durableFailure = await runDurableDelivery({
                    taskJournal,
                    deliveryId: failDeliveryId,
                    receiveId: taskChatId,
                    kind: stopped ? 'cancelled' : 'failed',
                    background: Boolean(bgHandle),
                    payload: {
                      kind: 'card',
                      title: failTitle,
                      body: failFull.slice(0, 8000),
                      template: stopped ? 'orange' : 'red',
                    },
                    terminalEvent: failureTerminal,
                    throwPending: false,
                    deliver: (record) => deliverFinalResult({
                      streaming,
                      streamCard,
                      backgroundHandle: bgHandle,
                      sealPayload: {
                        heading: failTitle,
                        body: '任务已结束，详情见下方新消息 ⬇️',
                        template: stopped ? 'orange' : 'red',
                      },
                      inlinePayload: {
                        heading: failTitle,
                        body: failFull,
                        template: stopped ? 'orange' : 'red',
                        extraElements: buildCommandButtonRowsV2(sessionKey, { feedbackUrl }, { only: FAILURE_COMMAND_KEYS }),
                      },
                      sendFresh: () =>
                        sendCard(client, taskChatId, {
                          title: failTitle,
                          template: stopped ? 'orange' : 'red',
                          body: failFull.slice(0, 8000),
                          extraElements: buildCommandButtonRowsV1(sessionKey, { feedbackUrl }, { only: FAILURE_COMMAND_KEYS }),
                        }, 'chat_id', record.requestUuid).catch(() =>
                          sendText(
                            client,
                            taskChatId,
                            stopped ? '⏹ 已停止' : `⚠️ 执行失败：${msg}`,
                            'chat_id',
                            record.requestUuid,
                          ),
                        ),
                    }),
                  })
                  if (durableFailure.blocked) {
                    followUpOutcome = 'delivery_blocked'
                    for (const id of ids) await dedupe.commit(id)
                    return
                  }
                  if (!durableFailure.pending) streaming = durableFailure.result.streaming
                  if (!stopped) {
                    await maybeSendPermissionCard(client, taskChatId, err, {
                      onAuthorized: () => retryAfterAuth('飞书权限'),
                    })
                  }
                  for (const id of ids) await dedupe.forget(id)
                  // F5.3：主跑期间完成的授权在这里补触发（门闸只推迟不丢弃）。
                  // fire-and-forget：重跑自己发卡自己收场，不拖住 work settle。
                  if (pendingAuthRetry) {
                    const pendingReason = pendingAuthRetry
                    pendingAuthRetry = null
                    void retryAfterAuth(pendingReason)
                  }
                } finally {
                  clearInterval(heartbeat)
                  // 兜底：正常/异常两条路都该已收尾；万一有逃逸路径，这里强制关掉
                  // 流式（开着的卡会挡住卡片回调，让常用命令按钮变哑）。
                  if (streaming && streamCard) {
                    streaming = false
                    void streamCard
                      .finish({ heading: bt(taskBadge, '⚠️ 已结束'), body: '任务已结束。', template: 'orange' })
                      .catch(() => {})
                  }
                  sessionRuntime.clearStop(sessionKey)
                  if (followUpOutcome) await followUpQueue.ack(deliveryScope, taskJournal.taskId, followUpOutcome).catch((err) =>
                    log('follow-up ack fail', String(err?.message || err).slice(0, 120)),
                  )
                }
                })()
                void work.finally(() => {
                  yieldLease.finish()
                })

                // F5 · 两阶段 yield（penguin §7）：窗口内跑完 = 老路径零变化；
                // 窗口到期或同会话新任务到达且仍有全局容量 → 发句柄、child
                // 移交后台注册表、链条在此释放。实际 work 未结束前仍占并发名额。
                // 纪律（红线）：本函数此后**绝不杀 work**——轮询/新消息不碰后台任务。
                if (!(yieldMs > 0)) {
                  await work
                  yieldLease.closeSignal()
                  return
                }
                let yieldTimer
                let workDone = false
                void work.finally(() => {
                  workDone = true
                })
                const outcome = await Promise.race([
                  // work 从不 reject（内部全 catch），双臂映射只为保险
                  work.then(
                    () => ({ type: 'done', reason: 'completed' }),
                    () => ({ type: 'done', reason: 'completed' }),
                  ),
                  new Promise((resolve) => {
                    yieldTimer = setTimeout(
                      () => resolve({ type: 'yield', reason: 'timeout' }),
                      yieldMs,
                    )
                  }),
                  yieldLease.signal.then((signal) => ({
                    type: 'yield',
                    reason: signal.reason || 'new_task',
                  })),
                ])
                clearTimeout(yieldTimer)
                yieldLease.closeSignal()
                if (incompleteRun) await work
                if (outcome.type !== 'yield' || workDone || incompleteRun) {
                  // workDone 兜住「完成与窗口同刻」的竞态——完成卡都发了
                  // 就别再补一张「已转后台」惹人困惑
                  return
                }
                bgRegistration = bgTasks.register({
                  uid: ctx.uid || '',
                  chatId: taskChatId,
                  sessionKey,
                  prompt: mergedBody,
                  taskId: taskJournal.taskId,
                })
                bgHandle = await bgRegistration
                await taskJournal.event('background_yielded', {
                  handle: bgHandle,
                  elapsedMs: Date.now() - started,
                })
                // child 移交：本会话的「停」/isBusy 从此不涉及它——停新任务
                // 绝不误杀后台任务（close 判定认 child 级标记，见 session-runtime）
                bgTasks.attachChildren(bgHandle, sessionRuntime.detachChildren(sessionKey))
                void work.finally(() => {
                  void bgTasks.end(bgHandle)
                })
                log(
                  'bg yield',
                  `#${bgHandle}`,
                  `reason=${outcome.reason}`,
                  `sk=${sessionKey.slice(0, 40)}`,
                )
                // F5.1：带按钮的转后台卡（进度/停止都是结构化回调，不靠用户打字
                // ——打字形态两次真机翻车后按钮化）。发卡失败退纯文本。
                await sendRawCard(
                  client,
                  taskChatId,
                  buildBgYieldCard({ handle: bgHandle, sessionKey }),
                ).catch(() =>
                  sendText(
                    client,
                    taskChatId,
                    `⏳ 任务已转后台 #${bgHandle}，完成后自动送达。发「进度」可查看。`,
                  ),
                )
                // 不 await work —— 会话链条在此释放，后续消息即时处理
              })
              return job
            },
          )
          .catch((err) => {
            log('debounce/queue error', String(err.message || err).slice(0, 200))
          })
      } catch (err) {
        arrival?.cancel(true)
        log('handler crash', String(err.message || err).slice(0, 300))
        health.lastError = String(err.message || err).slice(0, 300)
        health.lastErrorAt = Date.now()
        // 需求 2：如果崩在飞书权限上，给用户一张可点的授权卡片，而不是让他
        // 对着一句看不懂的报错发呆。不是权限问题就静默（保持原行为）。
        // 注意 chatId 是 try 内的 const，catch 里取不到 —— 从 data 重新取。
        const crashChatId = data?.message?.chat_id || data?.chat_id || ''
        if (crashChatId) {
          await maybeSendPermissionCard(client, crashChatId, err).catch(() => {})
        }
      } finally {
        arrival?.cancel()
      }
      return 'ok'
    },
  })

  const handle = {
    appId: cred.appId,
    cred,
    ctx,
    // 2026-09-22：热补丁分支重钉模型要用到沙箱 spec（syncGrokModelPin）。owner 为 null。
    sandbox,
    health,
    larkCliReady,
    // F3 · 调度器触发入口：绑定本 App 的 mapStore/cwd，走与用户消息完全
    // 相同的任务链路（runner 级——轨迹/harness/凭据同步全套生效）。
    runScheduledTask: (prompt, opts = {}) => runTask(prompt, { mapStore, cwd: ctx.cwd, ...opts }),
    runProactiveTask,
    egressHealth,
    sendEvolveAdvice: ({ receiveId = cred.openId, receiveIdType = 'open_id', role = 'all', force = true } = {}) =>
      maybeProactiveEvolveAdvise(client, receiveId, { role, force, receiveIdType }),
    triggerEvolveCardAction: ({
      receiveId = cred.openId,
      receiveIdType = 'open_id',
      operatorOpenId = cred.openId,
      cmd = 'evolve_detail',
      decisionId = '',
      role = 'all',
    } = {}) => handleEvolveCardAction(client, receiveId, {
      operator: { open_id: operatorOpenId },
      action: { value: { cmd, decisionId, role } },
    }, cmd, { receiveIdType, captureResult: true }),
    runnerAdapter,
    runnerRpc,
    runnerWorkerKey,
    refreshOrphans: () => runRecoveryCycle(),
    lockPath,
    lockRelease,
    client,
    wsClient: null,
    connect: async () => {
      if (shouldUseAppPlacement(ctx, appPlacement)) {
        placementLease = createAppPlacementLease({
          controlClient,
          appId: cred.appId,
          site: appPlacement.site,
          instanceId: appPlacement.instanceId,
          ttlMs: appPlacement.ttlMs,
          renewMs: appPlacement.renewMs,
          log,
          onLease: (nextLease) => {
            health.placementLeaseExpiresAt = nextLease?.expiresAt || null
          },
          onLost: async (reason) => {
            health.connected = false
            health.placementLeaseExpiresAt = null
            health.lastError = `app placement lease lost: ${String(reason || 'unknown').slice(0, 120)}`
            health.lastErrorAt = Date.now()
            try {
              handle.wsClient?.close?.({ force: true })
            } catch {
              /* ignore */
            }
          },
          // 租约重新申领成功后把长连接拉回来。
          // 2026-07-31 事故：一次瞬时网络抖动让 4 个 Bot 永久离线，网络恢复也不自愈，
          // 只能人工重启 bridge，而症状仅仅是 healthz 的 ok 变 false（无告警）。
          // **安全性质**：本回调只在 claim 成功后才被调用，所以「先有租约再连 WS」
          // 这条不变量没有被削弱；别的站点持有期间 claim 一直 409，这里就一直不触发。
          onRegained: async () => {
            try {
              handle.wsClient?.close?.({ force: true })
            } catch {
              /* 旧连接可能早已断开，忽略 */
            }
            handle.wsClient = new Lark.WSClient({
              appId: cred.appId,
              appSecret: cred.appSecret,
              domain,
              loggerLevel: Lark.LoggerLevel.info,
              logger: createSafeLarkLogger(log),
            })
            log('placement lease reacquired — 重建 WS 长连接', `app=${cred.appId}`)
            health.startedAt = Date.now()
            await handle.wsClient.start({ eventDispatcher: dispatcher })
            health.connected = true
            health.lastError = null
          },
        })
        await placementLease.start()
        health.executionSite = appPlacement.site
      }
      handle.wsClient = new Lark.WSClient({
        appId: cred.appId,
        appSecret: cred.appSecret,
        domain,
        loggerLevel: Lark.LoggerLevel.info,
        // SDK 默认 logger 会 util.inspect 整个 error 对象，其中 config.data
        // 正是 {app_id, app_secret} —— 2026-07-31 真实把某个 Bot 的凭据反复写进 journald。
        logger: createSafeLarkLogger(log),
      })
      const tag = appCount > 1 ? ` app=${cred.appId}` : ''
      log(`starting WS long connection…${tag}`)
      health.startedAt = Date.now()
      await handle.wsClient.start({ eventDispatcher: dispatcher })
      health.connected = true
      let recoveredBackgroundOrphans = []
      if (ctx.kind === 'user' && ctx.uid && bgTasks) {
        try {
          recoveredBackgroundOrphans = await bgTasks.recoverOrphans(ctx.uid)
        } catch (err) {
          log('bg orphan scan fail', String(err?.message || err).slice(0, 100))
        }
      }
      const recoveredIncomplete = recoverIncompleteFollowUps({
        scope: deliveryScope, deliveryOutbox, followUpQueue, runnerRpc,
        deliver: (record, outcome) => deliverIncomplete(outcome, {
          taskJournal: recoveryJournal(record), receiveId: record.receiveId,
        }),
      })
      void recoveredIncomplete.then(() => runRecoveryCycle(recoveredBackgroundOrphans))
        .then(async (plan) => {
          for (const action of plan.actions) {
            if (action.type !== 'orphaned_compute' || !action.chatId) continue
            await sendCard(client, action.chatId, {
              title: '⚠️ 后台任务已中断',
              template: 'orange',
              body: [
                action.backgroundHandle ? `任务 #${action.backgroundHandle} 因服务维护被中断。` : '任务因服务维护被中断。',
                '',
                '平台已保存恢复记录，**无需重复发送任务**。当前版本会保留该恢复项，待持久 Worker 恢复链处理。',
              ].join('\n'),
            }).catch(() => {})
          }
        })
        .catch((err) => {
          health.lastError = 'recovery planner failed'
          health.lastErrorAt = Date.now()
          log('recovery planner fail', String(err?.message || err).slice(0, 160))
        })
      void recoveredIncomplete.then(() => replayPendingFollowUps()).catch((err) => {
        health.lastError = 'follow-up recovery failed'
        health.lastErrorAt = Date.now()
        log('follow-up recovery fail', String(err?.message || err).slice(0, 160))
      })
      if (outboxRetryTimer) clearInterval(outboxRetryTimer)
      outboxRetryTimer = setInterval(() => {
        void replayPendingDeliveries().catch((err) =>
          log('delivery outbox retry fail', String(err?.message || err).slice(0, 160)),
        )
      }, outboxRetryMs)
      outboxRetryTimer.unref?.()
      const healthHandle = healthRef.handle
      log(
        'WS started — agent mode ready',
        `parallel=${parallelPolicy.effectiveMax()}/${parallelPolicy.cap}`,
        `group_scope=${groupSessionScope()}`,
        `debounce=${debounceMs}ms`,
        healthHandle?.port ? `health=:${healthHandle.port}` : 'health=off',
        ...(tag ? [tag.trim()] : []),
      )
    },
    dispose: async () => {
      orphanRecovery.removeApp(cred.appId)
      if (outboxRetryTimer) clearInterval(outboxRetryTimer)
      outboxRetryTimer = null
      await placementLease?.stop?.()
      placementLease = null
      await scheduleGateway?.close?.()
    },
  }
  return handle
}

// ─── main ────────────────────────────────────────────────────

async function main() {
  await loadEnvFile(path.join(ROOT, '.env'))
  await mirrorSent.load().catch(() => 0)
  await restartReport.loadPrevious()
  // 2026-09-06 Phase 0：.env 热加载（只热应用调用时读的白名单键；其它键变化只记「需重启」）
  if (process.env.H_ENV_HOT_RELOAD !== '0') {
    startEnvHotReload({ file: path.join(ROOT, '.env'), intervalMs: Number(process.env.H_ENV_HOT_RELOAD_MS || 15_000), log })
  }
  // 出口探针：复刻生产路径（对本机代理发 CONNECT）。线路连续探不通时，任务在派发前就被拦下，
  // 用户秒级收到「没发出去、没消耗」的提示，而不是等 32 分钟（2026-09-11 事故的真实体验）。
  stopSandboxSelfTest = sandboxSelfTest.start()
  log('sandbox selftest watcher started', `nightlyHour=${sandboxSelfTest.snapshot().nightlyHour}`)
  const egressHealth = egress.grok
  if (egressHealth.start()) {
    log('egress probe started', `target=${egressHealth.snapshot().target}`, `proxy=${egressHealth.snapshot().proxy}`, `gate=${egressHealth.snapshot().gate}`)
  } else {
    log('egress probe skipped', 'no proxy configured')
  }
  // 开机后台任务（digest / mirror / context）延后 + 逐租户间隔：不再和刚连上的第一批用户消息抢 CPU
  const BOOT_JOBS_DELAY_MS = Number(process.env.H_BOOT_JOBS_DELAY_MS || 30_000)
  const BOOT_JOBS_STAGGER_MS = Number(process.env.H_BOOT_JOBS_STAGGER_MS || 1_500)
  const checkOnly = process.argv.includes('--check')
  const deployMeta = await loadDeployMeta(__dirname, { log })

  const defaultCwd = path.resolve(
    (process.env.GROK_CWD || path.join(ROOT, 'workspace')).replace(
      /^~(?=$|\/)/,
      process.env.HOME || '',
    ),
  )

  const creds = await loadAllCredentials(process.env)
  const registry = await loadUserRegistry(usersFilePath(process.env), { log })
  if (registry) {
    log(
      'user registry loaded',
      usersFilePath(process.env),
      `owner=${registry.ownerAppId}`,
      `users=${registry.users.length}`,
      `activated=${registry.users.filter((u) => u.appId).length}`,
    )
  }
  const ownerDefaults = {
    cwd: defaultCwd,
    allowExtra: parseAllowEnv(),
    sessionMapPath: sessionMapPath(),
    executionSite: process.env.H_OWNER_EXECUTION_SITE || 'dev198',
  }
  const { apps } = selectApps(creds, registry, {
    ownerDefaults,
    usersRoot: usersRootPath(process.env),
    executionSite: process.env.H_EXECUTION_SITE || '',
    log,
  })

  if (checkOnly) {
    for (const { cred, ctx } of apps) {
      const allow = buildAllowSet(ctx.allowExtra, cred.openId)
      log(
        'credential loaded',
        `appId=${cred.appId}`,
        `openId=${cred.openId || '(none)'}`,
        `allow=${allow.size}`,
        `defaultCwd=${ctx.cwd}`,
      )
      const domain = cred.brand === 'lark' ? Lark.Domain.Lark : Lark.Domain.Feishu
      const client = new Lark.Client({
        appId: cred.appId,
        appSecret: cred.appSecret,
        appType: Lark.AppType.SelfBuild,
        domain,
        loggerLevel: Lark.LoggerLevel.info,
        // SDK 默认 logger 会 util.inspect 整个 error 对象，其中 config.data
        // 正是 {app_id, app_secret} —— 2026-07-31 真实把某个 Bot 的凭据反复写进 journald。
        logger: createSafeLarkLogger(log),
      })
      try {
        const tokenRes = await client.auth.tenantAccessToken.internal({
          data: { app_id: cred.appId, app_secret: cred.appSecret },
        })
        log(
          'tenant_token',
          tokenRes?.code === 0 ? 'ok' : `code=${tokenRes?.code} msg=${tokenRes?.msg}`,
        )
      } catch (e) {
        log('tenant_token error', String(e.message || e).slice(0, 200))
      }
    }
    log('check ok')
    process.exit(0)
  }

  // ─── 跨 App 共享单例（dedupe / 发送限速 / 全局并发闸门）───
  // handles 声明提前：parallelPolicy 的 countTenants 闭包数它，const TDZ 要求
  // 声明先于闭包首次执行（首次求值在 App 启动后，但别赌调用时序）。
  const handles = []
  // 动态并发（2026-08-11 拍板）：总名额 = 租户数 × GROK_PARALLEL_PER_TENANT(默认 3)，
  // 夹在 [perTenant, GROK_MAX_PARALLEL(默认 30)]。租户 = handles 的 unique uid
  //（owner ctx 无 uid 按 appId 计一户）。分配靠 fair scheduler 加权公平，非硬配额。
  const parallelPolicy = createParallelPolicy({
    perTenant: Number(process.env.GROK_PARALLEL_PER_TENANT || 3),
    cap: Number(process.env.GROK_MAX_PARALLEL || 30),
    countTenants: () => new Set(handles.map((h) => h.ctx?.uid || h.appId)).size,
  })
  const queueIntakeParallel = Math.max(
    parallelPolicy.cap,
    Number(process.env.GROK_QUEUE_INTAKE_PARALLEL || Math.max(16, parallelPolicy.cap * 8)),
  )
  const queueTimeoutMs = Number(process.env.GROK_QUEUE_TIMEOUT_MS || 0)
  // Quicksilver: 默认 300ms（原 600），连发仍合并；INBOUND_DEBOUNCE_MS=0 关闭
  const debounceMs = Number(process.env.INBOUND_DEBOUNCE_MS ?? 300)
  const sendMinInterval = Number(process.env.SEND_MIN_INTERVAL_MS ?? 120)

  const sendLimiter = createSendRateLimiter({
    minIntervalMs: sendMinInterval,
    maxTries: Number(process.env.SEND_MAX_TRIES || 4),
    log,
  })
  const sender = createFeishuSender({ limiter: sendLimiter, log })
  // 基线的 tenant 档，附在引导 JSON 里给用户一起导入。
  // 懒加载且只读一次：baseline 有 126KB，而它在进程生命周期内不会变。
  // 读不到就给空数组——少一半 JSON 总好过发不出引导。
  let _tenantScopesCache
  function larkBaselineTenantScopes() {
    if (_tenantScopesCache) return _tenantScopesCache
    try {
      const p = path.join(ROOT, 'ops', 'data', 'lark-scope-baseline.json')
      _tenantScopesCache = JSON.parse(readFileSync(p, 'utf8'))?.tenant?.scopes || []
    } catch {
      _tenantScopesCache = []
    }
    return _tenantScopesCache
  }


  // 权限缺口探测：判断「这张授权卡发出去有没有用」。
  // 带缓存——探一次要起两个 lark-cli 子进程，而 scope 只有人去开发者后台改才会变；
  // 失败用短 TTL，免得 lark-cli 挂掉时每次发卡都卡在超时上（发卡不能被拖慢）。
  const scopeProbeCache = new Map()
  const SCOPE_PROBE_TTL = Number(process.env.H_SCOPE_CACHE_MS || 15 * 60_000)
  const SCOPE_PROBE_TTL_ERR = Number(process.env.H_SCOPE_CACHE_ERR_MS || 60_000)
  async function probeScopesForAuth(uid, userRoot) {
    const hit = scopeProbeCache.get(uid)
    if (hit && Date.now() - hit.at < hit.ttl) return hit.data
    let data = null
    let ttl = SCOPE_PROBE_TTL_ERR
    try {
      const { probeTenant } = await import('./ops/verify-lark-scopes.mjs')
      const { resolveProfile } = await import('./ops/lark-scope-profiles.mjs')
      const r = await probeTenant(uid, userRoot, resolveProfile('tenant-standard'))
      // 探测被挡住（reachable=false）时也要把报文线索带出去——飞书给的
      // console_url 比自拼的准，而 blockedByScopes 是唯一能说清"为什么连查都查不了"的依据
      data = {
        appId: r?.appId || null,
        missingInApp: r?.reachable ? r.missingInApp : [],
        consoleUrl: r?.consoleUrl || null,
        blockedByScopes: r?.blockedByScopes || [],
        // 「声称发了卡但平台没发」的对账要用：光看应用侧缺口不够——
        // 应用侧齐备、只是 user token 还没换新（撤权后重授权的典型形态）时，
        // 用户依然卡着，依然该发卡
        tokenStatus: r?.tokenStatus || '',
        grantableByReauth: r?.reachable ? r.grantableByReauth || [] : [],
        // 「权限对账卡」要用的全量口径：光有缺口数说不清「后台开了多少 /
        // token 拿到多少」这个最容易误解的差异
        reachable: Boolean(r?.reachable),
        appScopeCount: r?.appScopeCount || 0,
        tokenScopeCount: r?.tokenScopeCount || 0,
        forbidden: r?.forbidden || [],
      }
      // 被元权限挡住是稳定状态（要人去后台才会变），不必用错误短 TTL 反复重探
      ttl = r?.reachable || data.blockedByScopes.length ? SCOPE_PROBE_TTL : SCOPE_PROBE_TTL_ERR
    } catch (err) {
      log('lark scope probe error', uid, String(err?.message || err).slice(0, 100))
    }
    scopeProbeCache.set(uid, { at: Date.now(), ttl, data })
    return data
  }
  const larkAuthBroker = createLarkAuthBroker({
    log,
    probeScopes: probeScopesForAuth,
    tenantScopes: larkBaselineTenantScopes(),
  })
  // P2b 自助重授权（lark_reauth 按钮）在授权完成后要立刻重探刷新对账卡；
  // 探测缓存在本（main）作用域，startApp 作用域够不着（08-01 handler crash
  // 教训：跨作用域引用只在分支真被执行时才 ReferenceError）——显式挂到 broker 上。
  larkAuthBroker.bustProbeCache = (uid) => scopeProbeCache.delete(uid)

  const sessionRuntime = createSessionRuntime()
  const foregroundYields = createForegroundYieldController({
    maxActive: parallelPolicy.cap,
    appWeights: parseWeightMap(process.env.H_SCHEDULER_APP_WEIGHTS),
    engineWeights: parseWeightMap(process.env.H_SCHEDULER_ENGINE_WEIGHTS),
    log,
  })
  const inboundDebounce = createInboundDebounce({
    delayMs: debounceMs,
    maxBatch: Number(process.env.INBOUND_DEBOUNCE_MAX_BATCH || 8),
    log,
  })
  // F5：长任务后台句柄注册表（跨 App 单例——句柄唯一性与「进度」列表都靠它）
  const bgTasks = createBackgroundRegistry({ log })
  const durableStoreMode = String(process.env.H_DURABLE_STORE || 'sqlite').toLowerCase()
  const durableEventStore = ['0', 'off', 'false', 'jsonl'].includes(durableStoreMode)
    ? null
    : await createSqliteEventStore({
        file:
          process.env.H_SQLITE_STATE_FILE ||
          path.join(ROOT, 'workspace', '.state', 'h-state.v1.sqlite'),
        required: durableStoreMode === 'sqlite-required',
        log,
      })
  const sqliteMaintenanceStatusFile = path.resolve(
    process.env.H_SQLITE_MAINT_STATUS_FILE || path.join(ROOT, 'workspace', '.state', 'maintenance-status.v1.json'),
  )
  let sqliteOpsStatus = await readSqliteMaintenanceStatus(sqliteMaintenanceStatusFile)
  const taskSessionLog = createTaskSessionLog({
    usersRoot: usersRootPath(process.env),
    eventStore: durableEventStore,
    log,
  })
  const deliveryOutbox = createDeliveryOutbox({
    root:
      process.env.H_DELIVERY_OUTBOX_ROOT ||
      path.join(ROOT, 'workspace', '.delivery-outbox'),
    eventStore: durableEventStore,
    log,
  })
  await deliveryOutbox.prime()
  const followUpQueue = createDurableFollowUpQueue({
    root: process.env.H_FOLLOW_UP_ROOT || path.join(ROOT, 'workspace', '.follow-ups'),
    eventStore: durableEventStore,
    log,
  })
  const kimiShadow = createNativeKimiShadow({ eventStore: durableEventStore, log })
  const recoveryPlanner = createRecoveryPlanner({
    taskSessionLog,
    deliveryOutbox,
    followUpQueue,
    log,
  })
  const sessionQueue = createSessionQueue({
    maxParallel: queueIntakeParallel,
    taskTimeoutMs: queueTimeoutMs,
    log,
    onTaskTimeout: (key, ms) => {
      log('queue eviction', key.slice(0, 48), ms)
    },
  })

  const dedupe = new MessageDedupe(dedupePath(), { log })
  // 单实例：多个 App 共享同一份落盘状态（key 已含 appId 区分），
  // 两个实例写同一个文件会互相覆盖条目 → 必须只建一个。
  const greetingState = new GreetingState(greetingStatePath(), {
    cooldownMs: greetingCooldownMs(),
    log,
  })

  const executionSite = String(process.env.H_EXECUTION_SITE || 'dev198').trim() || 'dev198'
  // H-P1.4：控制面客户端（BYOS 凭据 + magic link）。dev198 直连 ai.kidshub.cn，
  // 不走 xray。未配置 H_CONTROL_URL/H_CONTROL_TOKEN 时 enabled=false，user app
  // 退化为「无 BYOS 凭据」（owner 完全不受影响）。
  const controlClient = createControlClient({
    baseUrl: process.env.H_CONTROL_URL || '',
    token: process.env.H_CONTROL_TOKEN || '',
    site: executionSite,
    log,
  })
  log(
    'control client',
    controlClient.enabled ? `enabled url=${process.env.H_CONTROL_URL}` : 'disabled',
  )
  memCtl = controlClient
  // 镜像失败告警出口：sendOwnerAlert 是 main 内的函数声明（已提升），这里挂给模块级 pushMirror
  mirrorAlertSink = (card) => sendOwnerAlert(card)
  const appPlacement = {
    enabled: process.env.H_APP_PLACEMENT_ENFORCE === '1',
    site: executionSite,
    instanceId:
      process.env.H_INSTANCE_ID || `${executionSite}:${os.hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
    ttlMs: Math.max(15_000, Number(process.env.H_APP_LEASE_TTL_MS || 60_000)),
    renewMs: Math.max(5_000, Number(process.env.H_APP_LEASE_RENEW_MS || 20_000)),
  }
  if (appPlacement.enabled && !controlClient.enabled) {
    throw new Error('H_APP_PLACEMENT_ENFORCE=1 requires H_CONTROL_URL/H_CONTROL_TOKEN')
  }
  log(
    'app placement',
    appPlacement.enabled ? `enforced site=${executionSite}` : `disabled site=${executionSite}`,
  )
  const orphanRecovery = createOrphanRecoveryCoordinator({
    controlClient,
    eventStore: durableEventStore,
    log,
  })

  // 目录 Bot：按 union_id 查用户真实姓名/部门。默认用 owner Bot（权限最全），
  // 可用 H_DIRECTORY_APP_ID 指定别的。**凭据只在执行面**——控制面既有铁律是
  // 「owner 凭据不进 vault，本服务永不触碰」，所以查询这一棒必须放这边。
  const directoryAppId = process.env.H_DIRECTORY_APP_ID || registry?.ownerAppId || ''
  const directoryCred = creds.find((c) => c.appId === directoryAppId) || null
  const directory = createDirectoryLookup({
    appId: directoryCred?.appId || '',
    appSecret: directoryCred?.appSecret || '',
    brand: directoryCred?.brand || 'feishu',
    log,
  })
  log('directory lookup', directory.enabled ? `enabled app=${directoryAppId}` : 'disabled (无可用凭据)')

  const healthPort = Number(process.env.HEALTH_PORT ?? 18765)
  const runnerWorkerClient = createRunnerWorkerClient({
    socketPath:
      process.env.H_RUNNER_WORKER_SOCKET ||
      path.join(ROOT, 'workspace', '.runner-worker', 'worker.sock'),
    connectTimeoutMs: Number(process.env.H_RUNNER_WORKER_CONNECT_TIMEOUT_MS || 3_000),
    heartbeatTimeoutMs: Number(process.env.H_RUNNER_WORKER_HEARTBEAT_TIMEOUT_MS || 6_000),
    requestTimeoutMs: Number(process.env.H_RUNNER_RPC_TIMEOUT_MS || 40 * 60_000),
    reconnectMs: Number(process.env.H_RUNNER_WORKER_RECONNECT_MS || 1_000),
    log,
  })
  const shared = {
    dedupe,
    greetingState,
    sender,
    sessionRuntime,
    inboundDebounce,
    sessionQueue,
    foregroundYields,
    parallelPolicy,
    debounceMs,
    healthPort,
    appCount: apps.length,
    healthRef: { handle: null },
    controlClient,
    bgTasks,
    taskSessionLog,
    deliveryOutbox,
    recoveryPlanner,
    durableEventStore,
    followUpQueue,
    kimiShadow,
    larkAuthBroker,
    runnerWorkerClient,
    orphanRecovery,
    appPlacement,
    sendOwnerAlert,
  }

  /**
   * 给管理员（owner Bot 绑定人）发一张摘要/告警卡。与隧道告警同一条通路：
   * owner handle + loadAlertTarget（兜底收件人 = owner 凭据里的扫码人 open_id）。
   * 函数声明提升，shared 字面量先于本定义求值也拿得到绑定；handles 只在
   * 事件路径被调时才解引用，那时已填充完毕。
   */
  async function sendOwnerAlert(card) {
    const owner = handles.find((h) => h.ctx?.kind === 'owner')
    if (!owner?.client) throw new Error('no owner app')
    const target = await loadAlertTarget(ROOT, { fallbackOpenId: owner.cred?.openId })
    if (!target?.receiveId) throw new Error('no alert target (既没观察到 owner 单聊，凭据里也没有 openId)')
    return sender.sendCard(owner.client, target.receiveId, card, target.receiveIdType)
  }
  let baseIntakeWorker = null
  let proactiveAcceptance = null
  let evolveCardAcceptance = null
  let releaseAnnouncementDelivery = null

  // 启动一个 App 并连接（热加载新增 App 用）。
  async function startAndConnect(cred, ctx) {
    const h = await startApp(cred, ctx, shared)
    try {
      await h.connect()
      handles.push(h)
      return h
    } catch (error) {
      await h.dispose?.()
      h.lockRelease?.()
      throw error
    }
  }

  // 停止一个 App（close ws + 释放锁 + 从 handles 移除）。B1 热加载停用/切引擎用。
  async function stopHandle(h) {
    h.health.connected = false
    await h.dispose?.()
    try {
      if (h.wsClient && typeof h.wsClient.close === 'function') {
        h.wsClient.close({ force: true })
      }
    } catch (e) {
      log('hot-reload ws close err', String(e.message || e).slice(0, 80))
    }
    try {
      if (h.lockRelease) h.lockRelease()
      else releaseAppLock(h.lockPath, process.pid)
    } catch {
      /* ignore */
    }
    if (h.runnerWorkerKey) void runnerWorkerClient.unregisterApp(h.runnerWorkerKey)
    const i = handles.indexOf(h)
    if (i >= 0) handles.splice(i, 1)
  }

  // 初始启动（owner + 已激活 user）——先建 handle，稍后统一 connect。
  // 2026-09-06 Phase 0 实测（14:58 那次重启）：串行 startApp 每个 App ≈1.5 s（tenant_token +
  // bot open_id + memory ready），18 个 ≈ 26 s——这才是断连窗口的大头，WS 建连并行后本身只要 1 s。
  // startApp 启动期不依赖前序 App 的句柄（owner 句柄只在运行期 getHandle 时查），分批并发、结果保序。
  const startupConcurrency = Math.max(1, Number(process.env.H_STARTUP_CONNECT_CONCURRENCY || 6))
  const prepStartedAt = Date.now()
  handles.push(...(await runInBatches(apps, startupConcurrency, ({ cred, ctx }) => startApp(cred, ctx, shared))))
  log('startup prep report', `apps=${handles.length}`, `concurrency=${startupConcurrency}`, `prepMs=${Date.now() - prepStartedAt}`)

  // ── 孤儿 RPC：明细 + 过期回收（2026-09-11）──
  // ACK 后超时的请求按「结果不确定」留 running 等 worker 终态；终态永远没来时它会永久卡住，
  // 每日巡检把裸计数当 critical 连续告警（真机：09-05 定时任务 + 09-09 跑满 2 h 超时的任务）。
  // worker 侧任务上限约 3 h，超过 H_RPC_ORPHAN_EXPIRE_MS（默认 24 h）仍无终态即补 rpc_error 收口。
  const rpcOrphanExpireMs = Math.max(60 * 60_000, Number(process.env.H_RPC_ORPHAN_EXPIRE_MS || 24 * 60 * 60_000))
  const rpcOrphanSweepMs = Math.max(60_000, Number(process.env.H_RPC_ORPHAN_SWEEP_MS || 10 * 60_000))
  const rpcOrphanExpiry = { expireAfterMs: rpcOrphanExpireMs, sweepEveryMs: rpcOrphanSweepMs, lastSweepAt: null, sweeps: 0, expiredTotal: 0, lastExpiredAt: null, lastError: null }
  const collectRpcOrphans = () => {
    const items = []
    for (const h of handles) {
      const listed = h.runnerRpc?.listOrphans?.({ limit: 10 })
      for (const item of listed?.items || []) {
        items.push({ ...item, uid: h.ctx.uid, kind: h.ctx.kind, botName: h.ctx.kind === 'owner' ? 'Owner Bot' : (h.ctx.botName || null) })
      }
    }
    items.sort((a, b) => b.ageMs - a.ageMs)
    return items.slice(0, 20)
  }
  async function sweepRpcOrphans(reason) {
    rpcOrphanExpiry.sweeps += 1
    rpcOrphanExpiry.lastSweepAt = new Date().toISOString()
    let expired = 0
    for (const h of handles) {
      try {
        const done = await h.runnerRpc?.expireOrphans?.({ olderThanMs: rpcOrphanExpireMs })
        for (const item of done || []) {
          expired += 1
          log('rpc orphan expired', `reason=${reason}`, `uid=${h.ctx.uid}`, `requestId=${item.requestId}`, `taskId=${item.taskId}`, `ageH=${Math.round(item.ageMs / 3_600_000)}`)
        }
      } catch (error) {
        rpcOrphanExpiry.lastError = String(error?.message || error).slice(0, 160)
        log('rpc orphan sweep fail', `uid=${h.ctx.uid}`, rpcOrphanExpiry.lastError)
      }
    }
    if (expired) {
      rpcOrphanExpiry.expiredTotal += expired
      rpcOrphanExpiry.lastExpiredAt = new Date().toISOString()
    }
    if (expired || reason === 'boot') log('rpc orphan sweep', `reason=${reason}`, `expired=${expired}`, `remaining=${collectRpcOrphans().length}`)
    return expired
  }

  const collectHealthSnapshot = () => {
    const primary = handles.find((h) => h.ctx.kind === 'owner') || handles[0]
    const rpcSnapshots = handles.map((handle) => handle.runnerRpc?.snapshot?.()).filter(Boolean)
    const rpcAggregate = rpcSnapshots.reduce(
      (total, snapshot) => ({
        apps: total.apps + 1,
        requested: total.requested + Number(snapshot.requested || 0),
        running: total.running + Number(snapshot.running || 0),
        orphaned: total.orphaned + Number(snapshot.orphaned || 0),
        inflight: total.inflight + Number(snapshot.inflight || 0),
      }),
      { apps: 0, requested: 0, running: 0, orphaned: 0, inflight: 0 },
    )
    const appsSection = {}
    for (const h of handles) {
      appsSection[h.appId] = {
        kind: h.ctx.kind,
        uid: h.ctx.uid,
        engine: h.ctx.engine,
        executionSite: h.ctx.executionSite || executionSite,
        placementLeaseExpiresAt: h.health.placementLeaseExpiresAt || null,
        behaviorContractVersion: BOT_BEHAVIOR_CONTRACT_VERSION,
        larkCliReady: Boolean(h.larkCliReady),
        connected: Boolean(h.health.connected),
        botOpenId: h.health.botOpenId || '',
        startedAt: h.health.startedAt,
        lastInboundAt: h.health.lastInboundAt,
        lastOutboundOkAt: h.health.lastOutboundOkAt,
        lastErrorAt: h.health.lastErrorAt ? new Date(h.health.lastErrorAt).toISOString() : null,
        lastError: h.health.lastError
          ? String(h.health.lastError).slice(0, 300)
          : null,
      }
    }
    const snap = buildHealthSnapshot({
      health: primary.health,
      sessionQueue,
      sessionRuntime,
      liveGrokSessions: Number(runnerWorkerClient.snapshot().active || 0),
      maxParallel: parallelPolicy.effectiveMax(),
      extra: {
        executionSite,
        parallelPolicy: parallelPolicy.snapshot(),
        version: deployVersion(deployMeta),
        deploy: deployMeta,
        behaviorContractVersion: BOT_BEHAVIOR_CONTRACT_VERSION,
        debounceMs,
        groupScope: groupSessionScope(),
        workConcurrency: foregroundYields.snapshot(),
        deliveryOutbox: deliveryOutbox.snapshot(),
        recoveryPlanner: recoveryPlanner.snapshot(),
        followUps: followUpQueue.snapshot(),
        durableStore: durableEventStore?.snapshot() || { enabled: false, backend: 'jsonl' },
        sqliteOps: sqliteOpsStatus,
        kimiShadow: kimiShadow.snapshot(),
        // 2026-09-11：孤儿 RPC 不再只给裸计数——带年龄/方法/taskId 前缀与所属 Bot（不带 prompt），
        // 巡检才能区分「刚发生」和「旧账」；expiry 是过期回收的运行态。
        runnerRpc: { ...rpcAggregate, orphans: collectRpcOrphans(), expiry: { ...rpcOrphanExpiry } },
        runnerWorker: runnerWorkerClient.snapshot(),
        orphanRecovery: orphanRecovery.snapshot(),
        baseIntake: baseIntakeWorker?.snapshot?.() || { enabled: false },
        proactiveAcceptance: proactiveAcceptance?.snapshot?.() || { enabled: false },
        evolveCardAcceptance: evolveCardAcceptance?.snapshot?.() || { enabled: false },
        releaseAnnouncements: releaseAnnouncementDelivery?.snapshot?.() || { enabled: false },
        // 匿名：failing/alerting 计数 + 最久失败时长，不带 uid（控制面会聚合展示）
        memoryMirror: mirrorAlerts.summary(),
        // 记忆生效仪表（§3.6）：匿名计数，判读口径见 lib/memory-gauge.mjs 文件头
        memory: memoryGauge.snapshot({ conflict: { ...conflictStats } }),
        // 重启伤害报告：断连窗口 / 建连窗口 / 连上后 60 s 内入站与「断连期产生」条数
        lastRestart: restartReport.snapshot(),
        // Phase 0 第 4 项：worker 是否在跑旧代码（pending）/ 是否处于派发保持
        workerRestart: readWorkerRestartState(),
        dispatchHold: dispatchHold.snapshot(),
        egress: egress.grok.snapshot(), // Legacy Grok monitor.
        egressByEngine: { grok: egress.grok.snapshot(), antigravity: egress.antigravity.snapshot() },
        sandboxSelfTest: sandboxSelfTest.snapshot(),
        queueStats: sessionQueue.stats(),
        runtime: sessionRuntime.snapshot(),
        appCount: handles.length,
        apps: appsSection,
      },
    })
    // 多 App：全部连上才算 connected（单 App 与旧语义一致）
    snap.connected = handles.length > 0 && handles.every((h) => Boolean(h.health.connected))
    return snap
  }

  let healthHandle = null
  try {
    healthHandle = await startHealthServer({
      port: healthPort,
      host: process.env.HEALTH_HOST || '127.0.0.1',
      log,
      getSnapshot: collectHealthSnapshot,
      isOk: (s) => Boolean(s.connected),
    })
  } catch (err) {
    log('health server start fail', String(err.message || err).slice(0, 160))
  }
  shared.healthRef.handle = healthHandle

  // H-0051：执行面主动上报，控制面不反向打 SSH、不接触主机明细。
  // 指标是旁路；采集或上报失败只能记日志，绝不能影响 Bot 主流程。
  if (controlClient?.enabled && process.env.H_RUNTIME_REPORT !== '0') {
    const metrics = createSystemMetricsCollector({ root: ROOT })
    await metrics.sample(collectHealthSnapshot()).catch(() => null) // 预热 CPU 差分
    const pushRuntimeReport = async () => {
      try {
        const report = await metrics.sample(collectHealthSnapshot())
        await controlClient.pushRuntimeReport(report)
        log(
          'runtime report pushed',
          `bots=${report.platform.botsConnected}/${report.platform.botsTotal}`,
          `mem=${report.host.memoryUsedPercent.toFixed(1)}%`,
          `disk=${report.host.diskUsedPercent.toFixed(1)}%`,
        )
      } catch (error) {
        log('runtime report fail', String(error?.message || error).slice(0, 140))
      }
    }
    const firstRuntimePush = setTimeout(() => void pushRuntimeReport(), 1_000)
    firstRuntimePush.unref?.()
    const runtimeReportTimer = setInterval(
      () => void pushRuntimeReport(),
      Number(process.env.H_RUNTIME_REPORT_INTERVAL_MS || 30_000),
    )
    runtimeReportTimer.unref?.()
  }

  let orphanOpsTimer = null
  let rpcOrphanTimer = null
  let orphanOpsRunning = false

  async function runOrphanOpsCycle() {
    if (orphanOpsRunning || !controlClient?.enabled) return false
    orphanOpsRunning = true
    try {
      for (const handle of [...handles]) await handle.refreshOrphans?.()
      const context = {
        workerConnected: Boolean(runnerWorkerClient.snapshot().connected),
        scheduler: foregroundYields.snapshot(),
        sqliteOps: await readSqliteMaintenanceStatus(sqliteMaintenanceStatusFile),
        // 「这条还活着吗」——worker 侧的派发登记，页面据此不把活任务当孤儿（2026-09-11）
        liveTaskIds: runnerWorkerClient.liveTaskIds?.() || null,
      }
      sqliteOpsStatus = context.sqliteOps
      await orphanRecovery.publish(context)
      await orphanRecovery.processOps(context)
      return true
    } finally {
      orphanOpsRunning = false
    }
  }

  const shutdown = async (signal) => {
    log('shutdown', signal || 'exit')
    restartReport.markShutdown({ inflight: Number(runnerWorkerClient?.snapshot?.()?.active ?? 0) })
    egress.grok.stop()
    egress.antigravity.stop()
    stopSandboxSelfTest?.()
    baseIntakeWorker?.stop?.()
    proactiveAcceptance?.stop?.()
    evolveCardAcceptance?.stop?.()
    if (orphanOpsTimer) clearInterval(orphanOpsTimer)
    orphanOpsTimer = null
    if (rpcOrphanTimer) clearInterval(rpcOrphanTimer)
    rpcOrphanTimer = null
    for (const h of handles) {
      h.health.connected = false
      await h.dispose?.()
      try {
        if (h.wsClient && typeof h.wsClient.close === 'function') {
          h.wsClient.close({ force: true })
        }
      } catch (err) {
        log('ws close err', String(err.message || err).slice(0, 100))
      }
    }
    try {
      if (healthHandle?.close) await healthHandle.close()
    } catch {
      /* ignore */
    }
    durableEventStore?.close?.()
    await runnerWorkerClient.close().catch(() => {})
    for (const h of handles) {
      if (h.lockRelease) {
        try {
          h.lockRelease()
        } catch {
          /* ignore */
        }
      } else {
        releaseAppLock(h.lockPath, process.pid)
      }
    }
    await dedupe.flush().catch(() => {})
  }

  process.on('SIGINT', () => {
    shutdown('SIGINT').finally(() => process.exit(0))
  })
  process.on('SIGTERM', () => {
    shutdown('SIGTERM').finally(() => process.exit(0))
  })
  process.on('exit', () => {
    for (const h of handles) {
      try {
        releaseAppLock(h.lockPath, process.pid)
      } catch {
        /* ignore */
      }
    }
  })

  // 2026-09-06 Phase 0：并行建连（此前串行 18 个 App ≈ 30 s 无人接消息）。默认 6 路一批。
  // H_STARTUP_CONNECT_DELAY_MS 只给受控实验用（人为拉长断连窗口测飞书补推语义），生产保持 0。
  const connectDelayMs = Number(process.env.H_STARTUP_CONNECT_DELAY_MS || 0)
  if (connectDelayMs > 0) {
    log('startup connect delayed (experiment)', `ms=${connectDelayMs}`)
    await sleepMs(connectDelayMs)
  }
  const connectConcurrency = Math.max(1, Number(process.env.H_STARTUP_CONNECT_CONCURRENCY || 6))
  try {
    await runInBatches(handles, connectConcurrency, (h) => h.connect())
  } catch (error) {
    for (const h of [...handles].reverse()) await stopHandle(h)
    throw error
  }
  const startupReport = restartReport.markAllConnected(handles.length)
  log(
    'startup report',
    `apps=${handles.length}`,
    `concurrency=${connectConcurrency}`,
    `connectWindowMs=${startupReport.connectWindowMs}`,
    `gapMs=${startupReport.gapMs ?? 'n/a'}`,
    `previousShutdownAt=${startupReport.previousShutdownAt || 'n/a'}`,
    `previousInflight=${startupReport.previousInflight ?? 'n/a'}`,
  )

  if (process.env.H_BASE_INTAKE === '1') {
    try {
      const targets = parseIntakeTargets(process.env.H_BASE_INTAKE_TARGETS)
      if (
        !process.env.H_BASE_TOKEN ||
        !process.env.H_BASE_MAIN_TABLE_ID ||
        !process.env.H_BASE_AUDIT_TABLE_ID ||
        targets.size === 0
      ) {
        throw new Error('Base Intake 配置不完整')
      }
      const adapter = createLarkBaseAdapter({
        cliPath: process.env.H_LARK_CLI || 'lark-cli',
        baseToken: process.env.H_BASE_TOKEN,
        mainTableId: process.env.H_BASE_MAIN_TABLE_ID,
        auditTableId: process.env.H_BASE_AUDIT_TABLE_ID,
      })
      baseIntakeWorker = createBaseIntakeWorker({
        adapter,
        stateFile:
          process.env.H_BASE_INTAKE_STATE_FILE ||
          path.join(ROOT, 'workspace', '.state', 'base-intake-state.v1.json'),
        viewId: process.env.H_BASE_VIEW_ID || '',
        intervalMs: Math.max(15_000, Number(process.env.H_BASE_INTAKE_INTERVAL_MS || 60_000)),
        getTrustedContext: () => controlClient.fetchRuntimeStatus(),
        getTarget: (engine) => {
          const target = targets.get(String(engine || '').trim().toLowerCase())
          if (!target) return null
          const handle = handles.find((candidate) => candidate.appId === target.appId)
          if (!handle?.client || !handle?.runProactiveTask || handle.health?.connected === false) return null
          if (String(handle.ctx.engine || '').trim().toLowerCase() !== String(engine || '').trim().toLowerCase()) return null
          return { ...target, handle }
        },
        execute: ({ target, record, prompt, requestUuid, taskId, validateResult }) => target.handle.runProactiveTask({
          prompt,
          receiveId: target.openId,
          receiveIdType: 'open_id',
          title: `${String(record.编号 || '').trim() || 'H 平台任务'} · ${String(record.标题 || '').trim() || '执行完成'}`,
          failureTitle: `${String(record.编号 || '').trim() || 'H 平台任务'} · 执行失败`,
          source: 'base_intake',
          sessionKey: `base:${record._record_id}`,
          taskId,
          requestUuid,
          model: target.model,
          validateResult,
        }),
        log,
      })
      await baseIntakeWorker.start()
      log('base intake worker started', `targets=${targets.size}`)
    } catch (error) {
      baseIntakeWorker = null
      log('base intake worker disabled', String(error?.message || error).slice(0, 140))
    }
  }

  if (process.env.H_PROACTIVE_ACCEPTANCE === '1') {
    proactiveAcceptance = createProactiveAcceptanceRunner({
      requestFile:
        process.env.H_PROACTIVE_ACCEPTANCE_REQUEST_FILE ||
        path.join(ROOT, 'workspace', '.state', 'proactive-acceptance-request.v1.json'),
      resultFile:
        process.env.H_PROACTIVE_ACCEPTANCE_RESULT_FILE ||
        path.join(ROOT, 'workspace', '.state', 'proactive-acceptance-result.v1.json'),
      getHandle: (appId) => handles.find((handle) => handle.appId === appId),
      intervalMs: Math.max(500, Number(process.env.H_PROACTIVE_ACCEPTANCE_INTERVAL_MS || 2_000)),
      log,
    })
    await proactiveAcceptance.start()
    log('proactive acceptance runner started')
  }

  if (process.env.H_EVOLVE_CARD_ACCEPTANCE === '1') {
    evolveCardAcceptance = createEvolveCardAcceptanceRunner({
      requestFile:
        process.env.H_EVOLVE_CARD_ACCEPTANCE_REQUEST_FILE ||
        path.join(ROOT, 'workspace', '.state', 'evolve-card-acceptance-request.v1.json'),
      resultFile:
        process.env.H_EVOLVE_CARD_ACCEPTANCE_RESULT_FILE ||
        path.join(ROOT, 'workspace', '.state', 'evolve-card-acceptance-result.v1.json'),
      getOwnerHandle: () => handles.find((handle) => handle.ctx?.kind === 'owner'),
      intervalMs: Math.max(500, Number(process.env.H_EVOLVE_CARD_ACCEPTANCE_INTERVAL_MS || 2_000)),
      log,
    })
    await evolveCardAcceptance.start()
    log('evolve card acceptance runner started')
  }

  if (controlClient?.enabled && process.env.H_ORPHAN_RECOVERY !== '0') {
    orphanOpsTimer = setInterval(() => {
      runOrphanOpsCycle().catch((error) =>
        log('orphan recovery cycle fail', String(error?.message || error).slice(0, 160)),
      )
    }, Math.max(5_000, Number(process.env.H_ORPHAN_RECOVERY_INTERVAL_MS || 15_000)))
    orphanOpsTimer.unref?.()
    const orphanOpsKick = setTimeout(() => {
      runOrphanOpsCycle().catch((error) =>
        log('orphan recovery boot fail', String(error?.message || error).slice(0, 160)),
      )
    }, Math.max(1_000, Number(process.env.H_ORPHAN_RECOVERY_BOOT_DELAY_MS || 5_000)))
    orphanOpsKick.unref?.()
  }

  if (process.env.H_RPC_ORPHAN_EXPIRE !== '0') {
    rpcOrphanTimer = setInterval(() => {
      sweepRpcOrphans('interval').catch((error) => log('rpc orphan sweep fail', String(error?.message || error).slice(0, 160)))
    }, rpcOrphanSweepMs)
    rpcOrphanTimer.unref?.()
    const rpcOrphanKick = setTimeout(() => {
      sweepRpcOrphans('boot').catch((error) => log('rpc orphan sweep fail', String(error?.message || error).slice(0, 160)))
    }, Math.max(5_000, Number(process.env.H_RPC_ORPHAN_BOOT_DELAY_MS || 90_000)))
    rpcOrphanKick.unref?.()
  }

  // ── B1 热加载：轮询 users.json mtime，免重启增删/切引擎 user App ──
  // owner App 永不受影响。h-user.mjs 原子写(tmp+rename) → mtime 变 → diff reload。
  async function reloadUsers() {
    let creds
    let registry
    try {
      creds = await loadAllCredentials(process.env)
      registry = await loadUserRegistry(usersFilePath(process.env), { log })
    } catch (e) {
      log('hot-reload load fail', String(e.message || e).slice(0, 120))
      return
    }
    const { apps: targetApps } = selectApps(creds, registry, {
      ownerDefaults,
      usersRoot: usersRootPath(process.env),
      executionSite: process.env.H_EXECUTION_SITE || '',
      allowEmpty: true,
      log,
    })
    const targetByAppId = new Map(targetApps.map((a) => [a.cred.appId, a]))
    const currentByAppId = new Map(handles.map((h) => [h.appId, h]))
    // 停用 / 切引擎（owner 永不动）
    for (const h of [...handles]) {
      if (h.ctx.kind === 'owner') continue
      const target = targetByAppId.get(h.appId)
      if (!target) {
        log('hot-reload stop', h.appId, `uid=${h.ctx.uid}`)
        await stopHandle(h)
      } else if (target.ctx.engine !== h.ctx.engine) {
        log('hot-reload restart engine', h.appId, `${h.ctx.engine}->${target.ctx.engine}`)
        await stopHandle(h)
        await startAndConnect(target.cred, target.ctx)
      } else if ((target.ctx.org || null) !== (h.ctx.org || null)) {
        // D2/org UI：org 变更 = 沙箱 /org 挂载变（spec 在 App 启动时 resolve），须重启该 App
        log('hot-reload restart org', h.appId, `${h.ctx.org || '-'}->${target.ctx.org || '-'}`)
        await stopHandle(h)
        await startAndConnect(target.cred, target.ctx)
      } else if (
        target.ctx.name !== h.ctx.name ||
        target.ctx.orgLabel !== h.ctx.orgLabel ||
        target.ctx.botName !== h.ctx.botName ||
        target.ctx.role !== h.ctx.role
      ) {
        // 控制面补齐真实姓名/部门/机器人名后，运行句柄也要刷新；否则本地
        // users.json 虽已更新，恢复卡、记忆骨架和运维视图仍会继续显示 uid。
        log('hot-reload restart metadata', h.appId, `uid=${target.ctx.uid}`)
        await stopHandle(h)
        await startAndConnect(target.cred, target.ctx)
      } else if (ctxVolatileChanged(h.ctx, target.ctx)) {
        // v1.50.5：模型/端点这几个字段用户在后台随手就改，为它重启 App 会掉
        // WS、重建记忆骨架，代价远大于收益。「什么模型」卡片是**用时才读** ctx，
        // 原地补丁对它即刻生效。
        // ⚠️ 2026-09-22 更正：ensureGrokModelPin **不是**用时才读——它只在 startApp
        // 跑过一次，config.toml 的钉定不会自己跟上；订阅模式的 `-m` 恰恰只读那份
        // 钉定。所以补丁落地后必须立刻重钉一次（下面），每任务入口还会再钉。
        //
        // 不补的后果（2026-08-08 真机）：runner 每任务向控制面拉凭据、跑的是
        // 新模型（对），而卡片和 config.toml 钉定读启动时的 ctx、报的是旧模型。
        // **执行对、自述错**——比整个功能坏掉更难发现。
        const diff = patchVolatileCtx(h.ctx, target.ctx)
        log('hot-patch model fields', h.appId, `uid=${target.ctx.uid}`, diff.join(' '))
        if (h.sandbox && (h.ctx.engine || 'grok') === 'grok') {
          await syncGrokModelPin(h.sandbox, h.ctx, { log }).catch((err) =>
            log('grok model pin sync fail', `uid=${target.ctx.uid}`, String(err?.message || err).slice(0, 120)),
          )
        }
      }
    }
    // 新增激活
    for (const [appId, target] of targetByAppId) {
      if (!currentByAppId.has(appId)) {
        log('hot-reload start', appId, `uid=${target.ctx.uid}`, `engine=${target.ctx.engine}`)
        await startAndConnect(target.cred, target.ctx)
      }
    }
  }

  let usersMtime = 0
  try {
    usersMtime = (await fs.stat(usersFilePath(process.env))).mtimeMs
  } catch {
    /* first stat may miss */
  }
  const hotReloadTimer = setInterval(async () => {
    try {
      const st = await fs.stat(usersFilePath(process.env))
      if (st.mtimeMs !== usersMtime) {
        usersMtime = st.mtimeMs
        log('hot-reload triggered (users.json changed)')
        await reloadUsers()
      }
    } catch {
      /* users.json 暂不可读，跳过本轮 */
    }
  }, Number(process.env.HOT_RELOAD_INTERVAL_MS || 5000))
  hotReloadTimer.unref?.()

  // ── A1 用户同步器：控制面是 users 的 source of truth（管理台在那操作）。
  // 拉 /internal/users → 合并进本地 users.json（控制面为准，保留本地独有 user，
  // 不误删）→ 写盘触发 B1 热加载。缺失的 Bot 凭据顺带从控制面拉进 accounts。
  async function syncUsersFromControl() {
    if (!controlClient?.enabled) return
    let data
    try {
      data = await controlClient.fetchUsers()
    } catch (e) {
      log('user-sync fetch fail', String(e.message || e).slice(0, 100))
      return
    }
    if (!Array.isArray(data?.users)) return
    const usersFile = usersFilePath(process.env)
    let local
    try {
      local = JSON.parse(await fs.readFile(usersFile, 'utf8'))
    } catch {
      local = { ownerAppId: '', users: [] }
    }
    const currentSite = String(process.env.H_EXECUTION_SITE || '').trim()
    // 补 Bot 凭据到本地 accounts
    const accountsFile = process.env.FEISHU_ACCOUNTS_FILE
    if (accountsFile) {
      let accounts
      try {
        accounts = JSON.parse(await fs.readFile(accountsFile, 'utf8'))
      } catch {
        accounts = { accounts: {} }
      }
      accounts.accounts = accounts.accounts || {}
      let changed = false
      for (const u of data.users) {
        const assignedSite = String(u.executionSite || 'dev198')
        if (
          u.active &&
          u.appId &&
          (!currentSite || assignedSite === currentSite) &&
          !accounts.accounts[u.appId]
        ) {
          try {
            const bc = await controlClient.fetchBotCred(u.appId)
            if (bc?.account) {
              accounts.accounts[u.appId] = bc.account
              changed = true
            }
          } catch {
            /* 拉不到就跳过，reloadUsers 会因 accounts 缺失跳过该 App */
          }
        }
      }
      if (changed) {
        const tmp = `${accountsFile}.tmp.${process.pid}`
        await fs.writeFile(tmp, `${JSON.stringify(accounts, null, 2)}\n`, { mode: 0o600 })
        await fs.rename(tmp, accountsFile)
        await fs.chmod(accountsFile, 0o600)
        log('user-sync accounts updated')
      }
    }
    // 合并：控制面有的 uid 以控制面为准；控制面没有的本地 uid 保留
    const merged = filterUsersForExecutionSite(
      mergeControlUsers(local.users || [], data.users),
      currentSite,
    )
    const desired = { ownerAppId: local.ownerAppId, users: merged }
    const before = JSON.stringify({ ownerAppId: local.ownerAppId, users: local.users || [] })
    if (before !== JSON.stringify(desired)) {
      const tmp = `${usersFile}.tmp.${process.pid}`
      await fs.writeFile(tmp, `${JSON.stringify(desired, null, 2)}\n`, { mode: 0o600 })
      await fs.rename(tmp, usersFile)
      await fs.chmod(usersFile, 0o600)
      usersMtime = (await fs.stat(usersFile)).mtimeMs
      log('user-sync users.json updated', `users=${merged.length}`)
      await reloadUsers()
    }
  }

  if (controlClient?.enabled && process.env.H_USER_SYNC !== '0') {
    const syncTimer = setInterval(() => {
      syncUsersFromControl().catch((e) =>
        log('user-sync error', String(e.message || e).slice(0, 120)),
      )
    }, Number(process.env.USER_SYNC_INTERVAL_MS || 15000))
    syncTimer.unref?.()
    void syncUsersFromControl()
  }

  // ── B2 主动重绑推送：定时拉控制面 needRebind 用户 → 通过其 Bot 发飞书 p2p
  // 卡片提醒重绑 → 回报已推送（控制面按冷却期去重）。
  async function pushRebindReminders() {
    if (!controlClient?.enabled) return
    let data
    try {
      data = await controlClient.fetchRebindPending()
    } catch (e) {
      log('rebind-push fetch fail', String(e.message || e).slice(0, 100))
      return
    }
    for (const item of data?.pending || []) {
      const h = handles.find((x) => x.appId === item.appId)
      if (!h?.client) continue
      const provName = item.provider === 'kimi' ? 'Kimi' : 'xAI SuperGrok'
      try {
        await sender.sendCard(
          h.client,
          item.openId,
          {
            title: '⚠️ 订阅授权失效，请重新绑定',
            template: 'red',
            body: [
              `你的 **${provName}** 订阅授权已失效（过期或被撤销），Agent 暂时无法用你的额度。`,
              '',
              '发「**配置**」打开控制台重新绑定，即可恢复。',
            ].join('\n'),
          },
          'open_id',
        )
        await controlClient.markRebindNotified(item.uid, item.provider)
        log('rebind reminder sent', `uid=${item.uid}`, item.provider)
      } catch (e) {
        log('rebind reminder fail', item.uid, String(e.message || e).slice(0, 100))
      }
    }
  }

  /**
   * H-0086 · Skill 分享提醒卡（2026-08-10）。
   *
   * H-0028 分享创建后接收方唯一可见面是网页后台——不主动推的话，pending
   * 分享就静默躺到有人恰好打开后台为止。B2 模式：控制面出待提醒清单
   * （已过滤到 active+appId+openId 可送达的），这里用**接收方自己的 Bot**
   * 发卡并回报去重；发失败不回报，下轮自动重试。
   *
   * 按钮用 `/go/<token>` 7 天免登链接（issueAutoLogin）——卡片会在聊天
   * 记录里躺很久，一次性 magic link 必坏。拿不到链接时降级发无按钮卡，
   * 正文教用户发「配置」进后台（信息本身比按钮重要）。
   */
  async function pushShareInviteCards() {
    if (!controlClient?.enabled) return
    let data
    try {
      data = await controlClient.fetchSharePending()
    } catch (e) {
      log('share-push fetch fail', String(e.message || e).slice(0, 100))
      return
    }
    for (const item of data?.pending || []) {
      const h = handles.find((x) => x.appId === item.appId)
      if (!h?.client) continue
      try {
        let dash = ''
        try {
          // ?to=skills：/go 的封闭白名单深链，302 落 /dashboard#skills——
          // 确认动作在 Skills 面板，落总览还得让人自己找一跳（川哥真机反馈）。
          const go = (await controlClient.issueAutoLogin(item.toUid))?.url || ''
          dash = go ? `${go}?to=skills` : ''
        } catch {
          /* 没有后台链接也发——分享这件事本身必须让对方知道 */
        }
        await sender.sendActionCard(
          h.client,
          item.openId,
          {
            title: '📬 收到一个 Skill 分享',
            template: 'blue',
            body: [
              `**${item.fromName}** 分享了 Skill「**${item.name}**」给你。`,
              '',
              '到后台确认后它才会开始为你的助手工作——确认前不会有任何变化。',
              ...(dash ? [] : ['', '发「**配置**」打开后台即可确认。']),
            ].join('\n'),
            buttons: dash ? [{ text: '去后台确认', url: dash }] : [],
          },
          'open_id',
        )
        await controlClient.markShareNotified(item.id)
        log('share invite card sent', `to=${item.toUid}`, item.name)
      } catch (e) {
        log('share invite card fail', item.id, String(e.message || e).slice(0, 100))
      }
    }
  }

  /**
   * H-P6 · 主动推补授权卡片（2026-07-26）。
   *
   * 背景：平台新增权限或事件订阅后，**存量用户必须自己重扫一次确认**才生效
   * （新用户走 addons 自动带上）。原来只有管理台一个入口——管理员得记得自己
   * 改过什么、再挨个点。现在改成机器人主动问。
   *
   * 判定不在这里：控制面按 addons 指纹算出谁没确认（`/internal/upgrade-pending`），
   * 冷却与次数上限也在那边。这里只负责"把卡片送到"和"回报送到了"。
   *
   * ⚠️ 卡片按钮指向控制面的 `/au/<token>` **稳定入口**，不是授权链接本身——
   * 授权流 10 分钟就过期，而卡片会在聊天记录里躺几天，烤死链接等于按钮必坏。
   */
  async function pushUpgradeCards() {
    if (!controlClient?.enabled) return
    let data
    try {
      data = await controlClient.fetchUpgradePending()
    } catch (e) {
      log('upgrade-push fetch fail', String(e.message || e).slice(0, 100))
      return
    }
    for (const item of data?.pending || []) {
      const h = handles.find((x) => x.appId === item.appId)
      if (!h?.client) continue
      try {
        let upgradeUrl = ''
        try {
          upgradeUrl = (await controlClient.issueAutoLogin(item.uid))?.upgradeUrl || ''
        } catch {
          /* 拿不到链接就别发了——发一张点不动的卡片比不发更糟 */
        }
        if (!upgradeUrl) {
          log('upgrade card skip (no url)', `uid=${item.uid}`)
          continue
        }
        await sender.sendActionCard(
          h.client,
          item.openId,
          {
            title: '需要你确认一项新授权',
            template: 'blue',
            body: [
              '平台给助手加了新的能力，需要你**本人确认一次**才能生效——你是这个机器人的创建者，只有你能授权。',
              '',
              '点下面的按钮，在飞书里确认新增的权限即可，**不会新建应用，也不会动你别的应用**。',
              '',
              '不确认也不影响现在的对话，只是新功能用不上。',
            ].join('\n'),
            buttons: [{ text: '去确认授权', url: upgradeUrl }],
          },
          'open_id',
        )
        await controlClient.markUpgradeNotified(item.uid)
        log('upgrade card pushed', `uid=${item.uid}`, `rev=${item.rev}`)
      } catch (e) {
        log('upgrade card push fail', item.uid, String(e.message || e).slice(0, 100))
      }
    }
  }

  /**
   * 授权刚生效 → 主动告诉用户「已生效」，让他**不用回来问**。
   *
   * 这是补授权链路缺的最后一环：我们推卡片请用户去授权，用户授权完，自然会
   * 回飞书问"好了吗"——而助手在沙箱里看不到控制面记录，答不了（真机踩过）。
   * 开了对话就得准备接住回话。
   */
  async function pushUpgradeConfirmations() {
    if (!controlClient?.enabled) return
    let data
    try {
      data = await controlClient.fetchUpgradeConfirmPending()
    } catch (e) {
      log('upgrade-confirm fetch fail', String(e.message || e).slice(0, 100))
      return
    }
    for (const item of data?.pending || []) {
      const h = handles.find((x) => x.appId === item.appId)
      if (!h?.client) continue
      try {
        await sender.sendCard(
          h.client,
          item.openId,
          {
            title: '授权已生效',
            template: 'green',
            body: [
              '你刚才确认的新权限**已经生效**，不用再做任何操作。',
              '',
              '想随时确认状态，发一句「**授权状态**」就行。',
            ].join('\n'),
          },
          'open_id',
        )
        await controlClient.markUpgradeConfirmed(item.uid)
        log('upgrade confirm pushed', `uid=${item.uid}`, `rev=${item.rev}`)
      } catch (e) {
        log('upgrade confirm push fail', item.uid, String(e.message || e).slice(0, 100))
      }
    }
  }

  if (controlClient?.enabled && process.env.H_UPGRADE_PUSH !== '0') {
    // 确认卡走独立的快节奏：用户刚在手机上点完，30 秒内收到才像"刚刚生效"
    const confirmTimer = setInterval(() => {
      pushUpgradeConfirmations().catch((e) =>
        log('upgrade-confirm error', String(e.message || e).slice(0, 100)),
      )
    }, Number(process.env.UPGRADE_CONFIRM_INTERVAL_MS || 30_000))
    confirmTimer.unref?.()
  }

  if (controlClient?.enabled && process.env.H_UPGRADE_PUSH !== '0') {
    const upgradeTimer = setInterval(() => {
      pushUpgradeCards().catch((e) =>
        log('upgrade-push error', String(e.message || e).slice(0, 100)),
      )
    }, Number(process.env.UPGRADE_PUSH_INTERVAL_MS || 60 * 60 * 1000))
    upgradeTimer.unref?.()
    // 开机后先跑一次（等 App 都起来）。冷却与次数上限在控制面，重启不会变成重复打扰。
    const kick = setTimeout(() => {
      pushUpgradeCards().catch((e) => log('upgrade-push error', String(e.message || e).slice(0, 100)))
    }, 30_000)
    kick.unref?.()
  }

  if (controlClient?.enabled && process.env.H_RELEASE_ANNOUNCEMENTS !== '0') {
    releaseAnnouncementDelivery = createReleaseAnnouncementDelivery({
      controlClient,
      handles,
      sender,
      deliveryOutbox,
      log,
    })
    const runReleaseAnnouncements = () => {
      releaseAnnouncementDelivery.runOnce().catch((error) =>
        log('release announcement delivery error', String(error?.message || error).slice(0, 120)),
      )
    }
    const releaseTimer = setInterval(
      runReleaseAnnouncements,
      Number(process.env.H_RELEASE_ANNOUNCEMENT_INTERVAL_MS || 60_000),
    )
    releaseTimer.unref?.()
    const releaseKick = setTimeout(runReleaseAnnouncements, 20_000)
    releaseKick.unref?.()
  }

  if (controlClient?.enabled && process.env.H_REBIND_PUSH !== '0') {
    const rebindTimer = setInterval(() => {
      pushRebindReminders().catch((e) =>
        log('rebind-push error', String(e.message || e).slice(0, 100)),
      )
    }, Number(process.env.REBIND_PUSH_INTERVAL_MS || 30 * 60 * 1000))
    rebindTimer.unref?.()
  }

  // H-0086：分享提醒要快——对方发完分享往往正在等着说「你去确认下」。
  // 60s 与 skills 同步同频；启动 15s 后先跑一轮，重启不吞在途提醒。
  if (controlClient?.enabled && process.env.H_SHARE_PUSH !== '0') {
    const runSharePush = () => {
      pushShareInviteCards().catch((e) =>
        log('share-push error', String(e.message || e).slice(0, 100)),
      )
    }
    const shareTimer = setInterval(runSharePush, Number(process.env.H_SHARE_PUSH_INTERVAL_MS || 60_000))
    shareTimer.unref?.()
    const shareKick = setTimeout(runSharePush, 15_000)
    shareKick.unref?.()
  }

  // F3 · 用户定时任务调度器（语义见 lib/schedule-runner.mjs 文件头）。
  // 定义在控制面（dashboard 配置），触发与送达在这——runScheduledTask 走
  // 真任务链路，结果卡片 open_id 直发（alert-target 实证不需要 chat_id）。
  if (controlClient?.enabled && process.env.H_SCHEDULES !== '0') {
    const scheduler = createScheduler({
      fetchDefs: () => controlClient.fetchSchedules(),
      getHandle: (appId) => handles.find((x) => x.appId === appId),
      sendCard: (client, receiveId, card, requestUuid = '', receiveIdType = 'open_id') =>
        sender.sendCard(client, receiveId, card, receiveIdType, requestUuid),
      reportResult: (uid, id, result) => controlClient.reportScheduleResult(uid, id, result),
      onceEnabled: process.env.H_ONCE_REMINDERS !== '0',
      onceAllowedUids: process.env.H_ONCE_REMINDER_UIDS,
      // 晨报送达 watchdog（2026-09-04 方案 A）：站点级 audit 关着（Mini 现状
      // H_LARK_AUDIT=0）就传 null 整体降级；per-uid 灰度由「日志文件不存在→
      // 降级放行」兜住（关法口径与 sandbox.mjs larkAuditEnabledFor 一致）。
      deliveryAudit: (() => {
        const raw = String(process.env.H_LARK_AUDIT || '').trim()
        if (!raw || raw === '0' || raw === 'off') return null
        return { auditDir: process.env.H_LARK_AUDIT_DIR || '/srv/h-platform/audit/lark-cli' }
      })(),
      notifyOwner: (text) => sendOwnerAlert({
        title: '⏰ 定时任务送达告警',
        template: 'orange',
        body: String(text).slice(0, 800),
      }),
      stateFile: path.join(evolveRoot(ROOT), 'schedule-state.json'),
      log,
      tickMs: Number(process.env.H_SCHEDULE_TICK_MS || 60_000),
    })
    scheduler.start()
    log('scheduler started', `tick=${Number(process.env.H_SCHEDULE_TICK_MS || 60_000)}ms`)
  }

  /**
   * 需求 2 的控制面侧来源：开通时读不到部门（缺飞书通讯录权限）→ 控制面记下
   * applyUrl（**飞书自己给的官方授权链接**），这里拉过来推授权卡片。
   * 用户点一下开通权限，控制面下次补齐就能把部门自动填上。
   */
  async function pushPermissionCards() {
    if (!controlClient?.enabled) return
    let data
    try {
      data = await controlClient.fetchPermPending()
    } catch (e) {
      log('perm-push fetch fail', String(e.message || e).slice(0, 100))
      return
    }
    for (const item of data?.pending || []) {
      const h = handles.find((x) => x.appId === item.appId)
      if (!h?.client) continue
      try {
        let dash = ''
        try {
          dash = (await controlClient.issueAutoLogin(item.uid))?.url || ''
        } catch {
          /* 没有后台链接也能发卡片，只是少一个按钮 */
        }
        const card = buildPermissionCard(
          { kind: 'scope', code: 99991672, applyUrl: item.applyUrl, scopes: ['contact:user.base:readonly'], message: '' },
          { appId: item.appId, brand: h.cred?.brand || 'feishu', dashboardUrl: dash },
        )
        if (!card) continue
        await sender.sendActionCard(
          h.client,
          item.openId,
          {
            ...card,
            title: '补全你的部门信息',
            body: [
              '想自动识别你的**部门**（这样你就能看到本部门共享的 skills），但机器人还没有读取通讯录的权限。',
              '',
              '点下面的按钮一键开通即可 —— 你是这个机器人的创建者，有权限授予。',
              '',
              '不授权也完全不影响对话，部门可以让管理员手填。',
            ].join('\n'),
          },
          'open_id',
        )
        await controlClient.markPermNotified(item.uid)
        log('permission card pushed', `uid=${item.uid}`, item.scope)
      } catch (e) {
        log('permission card push fail', item.uid, String(e.message || e).slice(0, 100))
      }
    }
  }

  /**
   * union_id 接力第 2 棒：用 owner Bot（权限最全的那个）按 union_id 查用户真实
   * 姓名与部门，回填控制面。**新用户零配置**——只有 owner 这一个 Bot 需要通讯录
   * 权限，不像 OAuth 路要给每个用户的 Bot 单独配回调白名单。
   *
   * 2026-08-07 复验（取代 07-25 旧结论）：姓名与**部门均可读**——owner Bot 的
   * tenant_access_token 已能读通讯录，实测可见部门 50 个、全部带 leader_user_id，
   * 按部门查成员可同时拿到 union_id 与 department_ids。本代码无需改动。
   * ⚠️ 07-25 此处曾写「部门要补 tenant 档权限」，该结论已失效；
   *    「做不到 X」类注释腐烂最快，用前现场复验（一次 API 调用的成本）。
   */
  const identityTries = new Map()
  async function resolveIdentities() {
    if (!controlClient?.enabled || !directory?.enabled) return
    let data
    try {
      data = await controlClient.fetchIdentityPending()
    } catch (e) {
      log('identity fetch fail', String(e.message || e).slice(0, 100))
      return
    }
    for (const item of data?.pending || []) {
      // 权限没开时部门永远读不到，别无限轮询；重启进程会重置（届时权限可能已开）
      const tries = identityTries.get(item.uid) || 0
      if (tries >= 5) continue
      identityTries.set(item.uid, tries + 1)
      try {
        const r = await directory.resolve(item.unionId)
        if (!r.ok) continue
        await controlClient.reportIdentity(item.uid, { name: r.name, deptName: r.deptName })
        log('identity resolved', item.uid, r.name || '-', r.deptName || '(部门未开权限)', r.reason)
        if (r.reason === 'ok') identityTries.delete(item.uid) // 全齐了，下轮它自然不在名单里
      } catch (e) {
        log('identity resolve fail', item.uid, String(e.message || e).slice(0, 100))
      }
    }
  }

  if (controlClient?.enabled && directory?.enabled && process.env.H_IDENTITY_SYNC !== '0') {
    void resolveIdentities().catch(() => {}) // 启动后先跑一次，不等 30 分钟
    const idTimer = setInterval(() => {
      resolveIdentities().catch((e) =>
        log('identity-sync error', String(e.message || e).slice(0, 100)),
      )
    }, Number(process.env.IDENTITY_SYNC_INTERVAL_MS || 30 * 60 * 1000))
    idTimer.unref?.()
  }

  /**
   * H-P3.2：把每个用户的记忆**摘要**推给控制面，供其在用户后台展示。
   * 只推元数据（标题/路径/字节/时间），**正文永不出 dev198**；标题过 secret 洗刷；
   * 摘要 hash 没变就不发。控制面在公网，能少给一个字节就少给一个字节。
   */
  async function pushMemoryDigests({ staggerMs = 0 } = {}) {
    if (!controlClient?.enabled) return
    for (const h of handles) {
      const uid = h.ctx?.uid
      if (h.ctx?.kind !== 'user' || !uid) continue
      await pushMemoryDigest(uid)
      if (staggerMs > 0) await sleepMs(staggerMs)
    }
  }

  if (controlClient?.enabled && process.env.H_MEMORY_DIGEST !== '0') {
    // 2026-09-06 Phase 0：开机摘要延后 + 逐租户间隔（此前全连上那一秒 17 租户齐发）
    const bootDigest = setTimeout(() => {
      pushMemoryDigests({ staggerMs: BOOT_JOBS_STAGGER_MS }).catch(() => {})
    }, BOOT_JOBS_DELAY_MS)
    bootDigest.unref?.()
    const dgTimer = setInterval(() => {
      pushMemoryDigests().catch((e) =>
        log('memory-digest error', String(e.message || e).slice(0, 100)),
      )
    }, Number(process.env.MEMORY_DIGEST_INTERVAL_MS || 10 * 60 * 1000))
    dgTimer.unref?.()
  }

  // 历史增量补偿：首次播种只会回填一次，bridge 停机、旧版捕获过严或任务在
  // 捕获链路上线前完成时，聊天历史可能领先记忆数天。正文只在本机读取；ledger
  // 只存事件哈希。启动先补一次，之后每 30 分钟巡检，实时任务仍走上面的 2 秒快通道。
  async function backfillAllUserMemory() {
    for (const h of handles) {
      if (h.ctx?.kind !== 'user' || !h.ctx.uid) continue
      const uid = h.ctx.uid
      try {
        const result = await backfillMemoryFromHistory(uid, {
          capture: captureExchange,
          limit: Number(process.env.MEMORY_HISTORY_BACKFILL_LIMIT || 30),
          log,
        })
        if (result.checked) {
          log('memory history backfill', uid, `checked=${result.checked}`, `written=${result.written}`)
        }
        // capture 直接改 wiki 文件，ai-memory 文件监听器需要一个短暂落库窗口；
        // 立即 embed 会抢在新版本入库前，重启后就暴露为“最新页缺向量”。统一走
        // 与实时捕获相同的 2 秒合并刷新，既等监听器稳定，也避免连续用户阻塞。
        if (result.written > 0) capturedMemoryRefresh.schedule(uid, h.ctx.org)
      } catch (e) {
        log('memory history backfill fail', uid, String(e.message || e).slice(0, 140))
      }
    }
  }

  if (process.env.H_MEMORY_HISTORY_BACKFILL !== '0') {
    const backfillKick = setTimeout(() => {
      backfillAllUserMemory().catch((e) =>
        log('memory history backfill error', String(e.message || e).slice(0, 140)),
      )
    }, Number(process.env.MEMORY_HISTORY_BACKFILL_DELAY_MS || 5_000))
    backfillKick.unref?.()
    const backfillTimer = setInterval(
      () => backfillAllUserMemory().catch(() => {}),
      Number(process.env.MEMORY_HISTORY_BACKFILL_INTERVAL_MS || 30 * 60 * 1000),
    )
    backfillTimer.unref?.()
  }

  // ── H-P1 记忆管理：镜像上行 + 操作下行（控制面排队 → 这里轮询执行）──
  if (controlClient?.enabled && process.env.H_MEMORY_OPS !== '0') {
    // 2026-09-06 Phase 0：开机镜像推送延后到摘要之后、逐租户间隔；配合 mirrorSent 落盘，
    // 内容没变的租户不再每次重启都重推（此前 15 s 时 17 个镜像同一秒齐发）
    const bootPush = setTimeout(async () => {
      for (const h of handles) {
        if (h.ctx?.kind !== 'user' || !h.ctx.uid) continue
        await Promise.resolve(pushMirror(h.ctx.uid, h.ctx.org)).catch(() => {})
        await sleepMs(BOOT_JOBS_STAGGER_MS)
      }
    }, BOOT_JOBS_DELAY_MS + 5_000)
    bootPush.unref?.()
    const opsTimer = setInterval(
      async () => {
        for (const h of handles) {
          if (h.ctx?.kind !== 'user' || !h.ctx.uid) continue
          const uid = h.ctx.uid
          try {
            const d = await controlClient.fetchMemoryOps(uid)
            const ops = d?.ops || []
            if (!ops.length) continue
            const mem = await ensureUserMemory(uid, { root: ROOT, log })
            if (!mem) continue
            const results = await applyMemoryOps(uid, ops, mem, { log })
            await controlClient.reportMemoryOpResults(uid, results)
            mirrorSent.delete(uid) // 操作后强制重推镜像（含 soul 变化）
            await pushMirror(uid, h.ctx.org)
            await pushMemoryDigest(uid)
          } catch (e) {
            log('memory ops fail', uid, String(e.message || e).slice(0, 120))
          }
        }
      },
      Number(process.env.MEMORY_OPS_INTERVAL_MS || 10_000),
    )
    opsTimer.unref?.()
  }

  // H-0037：用户明确设置「到期后自动删除」的记忆才会进入清理。
  // pinned 与未设置 autoExpire 的内容永远不会被本轮维护自动删除；默认保守。
  async function sweepAllUserMemory() {
    for (const h of handles) {
      if (h.ctx?.kind !== 'user' || !h.ctx.uid) continue
      const uid = h.ctx.uid
      try {
        const mem = await ensureUserMemory(uid, { root: ROOT, log })
        if (!mem) continue
        const result = await sweepExpiredMemory(uid, mem, { log })
        if (result.expired > 0) {
          mirrorSent.delete(uid)
          await pushMirror(uid, h.ctx.org)
          await pushMemoryDigest(uid)
        }
      } catch (error) {
        log('memory lifecycle sweep fail', uid, String(error?.message || error).slice(0, 120))
      }
    }
  }

  if (process.env.H_MEMORY_LIFECYCLE !== '0') {
    const lifecycleKick = setTimeout(() => void sweepAllUserMemory(), 90_000)
    lifecycleKick.unref?.()
    const lifecycleTimer = setInterval(
      () => void sweepAllUserMemory(),
      Math.max(10 * 60_000, Number(process.env.H_MEMORY_LIFECYCLE_INTERVAL_MS || 60 * 60_000)),
    )
    lifecycleTimer.unref?.()
  }

  // ── H-P3.5 grok记忆→ai-memory 兜底轮询（debounce 之外的保险；处理 dream
  // 巩固等发生在无会话时段的落盘）。H_MEMORY_SYNC=0 全局关。──
  if (process.env.H_MEMORY_SYNC !== '0') {
    const msTimer = setInterval(
      () => {
        for (const h of handles) {
          if (h.ctx?.kind === 'user' && h.ctx.uid) void runMemorySync(h.ctx.uid, h.ctx.org)
        }
      },
      Number(process.env.MEMORY_SYNC_INTERVAL_MS || 30 * 60 * 1000),
    )
    msTimer.unref?.()
  }

  if (controlClient?.enabled && process.env.H_PERM_PUSH !== '0') {
    const permTimer = setInterval(() => {
      pushPermissionCards().catch((e) =>
        log('perm-push error', String(e.message || e).slice(0, 100)),
      )
    }, Number(process.env.PERM_PUSH_INTERVAL_MS || 30 * 60 * 1000))
    permTimer.unref?.()
  }

  // ── 运维通道告警：探针在控制面，喊人在这边 ────────────────────────
  // 分工的理由：控制面能探（frps 与它同机）但没有飞书身份；执行面有身份
  // （owner Bot）但探不了自己那条入站隧道。所以判定在那边、投递在这边。
  if (controlClient?.enabled && process.env.H_TUNNEL_ALERT !== '0') {
    const tunnelAlert = createTunnelAlert({
      controlClient,
      root: ROOT,
      log,
      send: async (card) => {
        const owner = handles.find((h) => h.ctx?.kind === 'owner')
        if (!owner?.client) throw new Error('no owner app')
        // 兜底收件人 = owner 凭据里的扫码人 open_id（就是管理员本人），
        // 这样一条消息都没收到过也能告警。
        const target = await loadAlertTarget(ROOT, { fallbackOpenId: owner.cred?.openId })
        if (!target?.receiveId) {
          // 如实报"发不出去"，不静默 —— 告警系统自己哑掉是最坏的一种失败
          throw new Error('no alert target (既没观察到 owner 单聊，凭据里也没有 openId)')
        }
        log('tunnel-alert target', target.source)
        return sender.sendCard(owner.client, target.receiveId, card, target.receiveIdType)
      },
    })
    const tunnelTimer = setInterval(() => {
      tunnelAlert.runOnce().catch((e) =>
        log('tunnel-alert error', String(e.message || e).slice(0, 120)),
      )
    }, Number(process.env.TUNNEL_ALERT_INTERVAL_MS || DEFAULT_TUNNEL_ALERT_INTERVAL_MS))
    tunnelTimer.unref?.()
    // 开机后先跑一次，但要等 App 连上（没有 owner handle 就发不出去）
    const tKick = setTimeout(() => {
      tunnelAlert.runOnce().catch((e) =>
        log('tunnel-alert error', String(e.message || e).slice(0, 120)),
      )
    }, 45_000)
    tKick.unref?.()
  }

  // ── D2 skills 市场同步：控制面已审内容 → L0 shared / L1 org 落盘（沙箱 ro
  // 挂载即全员可见）。装前本地复扫（skills-sync 内部），H_SKILLS_SYNC=0 可关。
  if (controlClient?.enabled && process.env.H_SKILLS_SYNC !== '0') {
    const skillsSync = createSkillsSync({
      client: controlClient,
      sharedRoot: process.env.H_SHARED_ROOT || '/srv/h-platform/shared',
      orgsRoot: process.env.H_ORGS_ROOT || '/srv/h-platform/orgs',
      usersRoot: usersRootPath(process.env),
      manifestFile: process.env.H_SKILLS_MANIFEST || '/srv/h-platform/.skills-manifest.json',
      allowedUserUids: () => new Set(
        handles
          .filter((handle) => handle.ctx?.kind === 'user' && handle.ctx?.uid)
          .map((handle) => String(handle.ctx.uid)),
      ),
      allowedOrgs: () => new Set(
        handles
          .filter((handle) => handle.ctx?.kind === 'user' && handle.ctx?.org)
          .map((handle) => String(handle.ctx.org)),
      ),
      log,
    })
    const skillsTimer = setInterval(() => {
      skillsSync.runOnce().catch((e) =>
        log('skills-sync error', String(e.message || e).slice(0, 120)),
      )
    }, Number(process.env.SKILLS_SYNC_INTERVAL_MS || 60_000))
    skillsTimer.unref?.()
    void skillsSync.runOnce()
  }
}

installSafeProcessHandlers({ log })

main().catch((err) => {
  // 曾经是 console.error('[fatal]', err) —— 整个对象 dump，同样会把
  // 第三方错误里携带的凭据打进日志。只留安全字段。
  log('[fatal]', safeFormat(err))
  process.exit(1)
})
