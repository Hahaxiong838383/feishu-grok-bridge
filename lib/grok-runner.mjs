/**
 * Spawn grok headless with sticky session resume / mint / stop support.
 * 2026-07-21: dynamic wall budget + max-turns/timeout same-session continue
 */
import { grokCheckpoint, grokBatchRules } from './grok-slices.mjs'
import { JOB_MS, MAX_SLICES, SLICE_MS } from './antigravity-slices.mjs'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { grokDriveMount } from './grok-drive.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  buildAgentRules,
  buildUserAgentRules,
  resolveTaskMode,
  isSessionConflictError,
  createLiveSessionTracker,
  assertGrokSessionAvailable,
  GrokSessionFenceError,
  isTerminalRunError,
  isRetriableRunError,
  resolveStickySession,
} from './grok-session.mjs'
import {
  estimateTaskBudget,
  formatBudgetMin,
} from './task-budget.mjs'
import { accountProbeHint, probeXaiAccount } from './xai-account-probe.mjs'
import {
  SECRET_ARGS_FD,
  buildBwrapArgs,
  buildSandboxEnv,
  buildSecretArgsPayload,
  ensureGrokEndpointModelConfig,
  toSandboxPath,
} from './sandbox.mjs'
import { beginTaskTrace, collectGrokUsage, grokUsageOffset } from './trace.mjs'
import {
  applySubscriptionLogin,
  isSubscriptionLoginUid,
  parseSubscriptionLoginUids,
} from './grok-subscription-login.mjs'
import { createOutputPublisher } from './interactive-wait.mjs'
import { parseUidGate, isUidInGate } from './uid-gate.mjs'
import { boundedErrorText } from './error-tail.mjs'

/**
 * `-m` 参数允许的模型名形状。
 *
 * 比 v1.47 之前的 `[A-Za-z0-9._-]+` 宽一格：多了 `/` 与 `:`——自定义网关的
 * 模型 id 带路径前缀是常态（真机见过 `ccsub2/gpt-5.4`），老正则会把它整个拒掉，
 * 表现为「用户明明选了模型但 `-m` 根本没传」，然后静默退回网关自己的默认
 * （实测那是个图像模型）。**静默降级比报错难查得多**，所以这一格必须放开。
 * 值本身在控制面已按发现列表校验过，这里是纵深防御的第二道。
 */
const MODEL_ARG_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/:]{0,79}$/

class GrokPartialError extends Error {
  constructor(partialOutput, cause) {
    super('Grok 自动续跑仍未收尾', { cause })
    this.name = 'GrokPartialError'
    this.code = 'GROK_PARTIAL'
    this.retryable = false
    this.partialOutput = partialOutput
    this.incompleteReason = 'continue_exhausted'
  }
}

/**
 * 决定这次任务 `-m` 传什么（v1.48.0）。
 *
 * 优先级：显式传参 > 自定义端点下发的模型 > 磁盘 config.toml 的钉定值。
 *
 * ⚠️ **端点模式绝不退回 `pinnedModel`**：config.toml 那份是 ensureGrokModelPin
 * 按 grok 官方模型池算的，`grok-4.5` 这种名字在别人的网关里多半根本不存在，
 * 传进去就是 `-m` 一个不存在的模型。宁可不传（让 grok 报错），也不传一个错的。
 *
 * 抽成纯函数是因为这里已经栽过一次：改动初版把模型写进了 `sandbox.grokModelPinned`，
 * 但真正决定 `-m` 的是磁盘上的 config.toml，两者根本不是同一个值。
 */
/**
 * 重试链上的错误取舍：**派生错误不许盖掉根因**。
 *
 * 「同一 session 已被占用」在重试语境下几乎总是**上一次失败的残留**——第一次的 grok
 * 进程建了 session、还没释放就因别的原因退出，第二次拿同一个 id 进去必然撞上。它描述的
 * 是我们自己重试的方式，**不是任务失败的原因**。抛它等于用一个派生现象盖掉真相。
 *
 * 2026-08-13 张雨琦晨报的真实代价：根因是额度耗尽 → 拉不到模型池 → 钉定模型非法，
 * 而用户收到的是「会话仍在收尾」。既指错方向（她以为是平台问题，实际该去充值），
 * 也让这类故障在日志里全部聚成 session_conflict 一类，**按真实原因统计和优化都无从谈起**。
 *
 * 反过来：若第一次本身就是会话冲突，第二次的错误才是新信息，照常抛第二次。
 *
 * @returns {Error} 该呈现给用户的那个错误（另一个仍应写进日志供排查）
 */
export function rootCauseOfRetry(firstErr, secondErr) {
  if (isTerminalRunError(secondErr)) return secondErr
  if (!firstErr) return secondErr
  if (isSessionConflictError(secondErr) && !isSessionConflictError(firstErr)) return firstErr
  return secondErr
}

export function resolveGrokModelArg({ model, endpointModel, endpointBaseUrl, pinnedModel } = {}) {
  if (typeof model === 'string' && MODEL_ARG_RE.test(model)) return model
  if (endpointModel && MODEL_ARG_RE.test(endpointModel)) return endpointModel
  if (endpointBaseUrl) return ''
  return pinnedModel && MODEL_ARG_RE.test(pinnedModel) ? pinnedModel : ''
}

/**
 * @param {object} deps
 * @param {Function} deps.log
 * @param {{ has: Function, add: Function, delete: Function }} deps.liveTracker
 * @param {Function} deps.archiveSessionDir
 * @param {Record<string,string>} [deps.extraEnv]  per-App 注入子进程 env（H-P1：
 *   user app 覆盖 GROK_ALLOWED_ROOTS 等；owner 不传 = 零变化）
 * @param {'grok'|'kimi'} [deps.engine]  引擎分发占位（P1.4 接 kimi runner）
 * @param {object|null} [deps.sandbox]  H-P1.3 bwrap 沙箱 spec（resolveSandboxSpec
 *   产物）。仅 user app 传入；owner 恒为 null/undefined = spawn 路径逐字节不变。
 */
export function createGrokRunner(deps) {
  const log = deps.log || (() => {})
  const liveTracker = deps.liveTracker || createLiveSessionTracker()
  const archiveSessionDir = deps.archiveSessionDir
  const extraEnv = deps.extraEnv || {}
  const engine = deps.engine || 'grok'
  const sandbox = deps.sandbox || null
  const sandboxUsesBwrap = Boolean(sandbox && sandbox.runtime !== 'native')
  // H-P1.4: BYOS credential sync (user apps). owner passes null → zero change.
  const syncCredentials = deps.syncCredentials || null
  const spawnFn = deps.spawn || spawn

  // 沙箱 env 与单次任务无关，创建时算一次。
  // 沙箱内 grok 看到的是 --clearenv + 白名单（绝不 spread bridge 进程 env）。
  const sandboxEnv = sandbox ? buildSandboxEnv(sandbox, { extraEnv }) : null
  // ⚠️ bwrap 参数必须**每次任务重算**，不能在创建时冻结（2026-09-17 事故）：
  // 参数里含 grok 二进制的 realpath，而 grok 自动更新会删掉旧版本目录。
  // `buildBwrapArgs` 内的 liveBindSource 本就是为此写的（2026-08-30），但它被关在
  // 只执行一次的地方——worker 于 09-11 启动时解析到 1.0.25 并冻结，grok 升到 1.0.34
  // 删掉 1.0.25 后，全部沙箱租户任务 bwrap 秒挂，**七天不自愈，只有重启才好**。
  // 成本：几次 accessSync + 数组拼接，相对 spawn 一个 agent 可忽略。
  const freshBwrapArgs = () => (sandboxUsesBwrap ? buildBwrapArgs(sandbox, { env: sandboxEnv, log }) : null)
  // bwrap 进程自身（宿主侧）也只给最小 env，双层防泄漏。
  const sandboxHostEnv = sandboxUsesBwrap ? { PATH: '/usr/bin:/bin' } : sandboxEnv

  /**
   * @param {object} opts
   * @param {(text:string)=>void} [opts.onProgress] 每收到一块 stdout 就回调，
   *   参数是**累积到此刻的全量文本**（不是增量）—— 流式卡片要的就是全量，
   *   平台自己算增量。回调里抛异常不能影响 grok 执行，故一律吞掉。
   */
  /**
   * 钉定模型真值（config.toml [models] default，ensureGrokModelPin 写的那份）。
   * fail-open：读不到/形态不对返回 null，buildArgs 不传 -m 保持现状。
   */
  /** 沙箱里有没有 grok session（订阅登录写的 auth.json）——有就别 fail-fast，让它自己走 session。 */
  async function hasSessionAuth(grokHomeHost) {
    try {
      const stat = await fs.stat(path.join(grokHomeHost, 'auth.json'))
      return stat.isFile() && stat.size > 0
    } catch {
      return false
    }
  }

  async function readPinnedModel(grokHomeHost) {
    if (!grokHomeHost) return null
    try {
      const toml = await fs.readFile(path.join(grokHomeHost, 'config.toml'), 'utf8')
      const section = toml.match(/\[models\][^[]*/)?.[0] || ''
      const v = section.match(/(?:^|\n)\s*default\s*=\s*"([^"]+)"/)?.[1] || null
      return v && /^[A-Za-z0-9._-]+$/.test(v) ? v : null
    } catch {
      return null
    }
  }

  async function runGrok(
    prompt,
    {
      sessionKey,
      chatId,
      cwd,
      mapStore,
      historyText,
      recallText = '',
      sessionRuntime,
      hasMedia = false,
      role = 'leader',
      onProgress = null,
      onChildSpawn = null,
      onUserActionRequired = null,
      taskMode = null,
      model = null,
      // 2026-09-22：把本次真正传给 -m 的模型交给调用方（runGrokTraced 记进 task_end）。
      // 不再写共享的 sandbox.grokModelPinned：同一租户并发两条任务时，后起的会把先起的
      // 覆盖掉（真机 10:01 的 4.6 任务 task_end 记成了 10:03 那条的 4.7）。
      grokTurn = null,
      authorizationPending = null,
      onModelResolved = null,
    },
  ) {
    const bin = process.env.GROK_BIN || `${process.env.HOME}/.grok/bin/grok`

    // 授权墙探测（kimi-runner 同款，2026-07-30 补齐 grok 侧）：跨轮单发，
    // 避免每轮重建 publisher 重复发授权卡+重复起 broker flow；同时记录
    // 「本任务撞过授权墙」——撞墙的超时不硬续（墙不会自己消失，硬续=烧满
    // 全部轮次；授权完成后 bridge 的 retryAfterAuth 负责重跑）。
    let userActionRequested = false
    const publishOutput = createOutputPublisher({
      onProgress,
      onUserActionRequired: onUserActionRequired
        ? (req) => {
            userActionRequested = true
            return onUserActionRequired(req)
          }
        : null,
      log: (...args) => log('grok', ...args, `uid=${sandbox?.uid || 'owner'}`),
    })

    // H-P1.4: refresh BYOS credential before spawning (user apps only). owner
    // has no syncCredentials → skipped entirely. grok returns an access token
    // to inject as XAI_API_KEY (see control-client makeCredentialSync).
    let xaiApiKey = null
    // v1.48.0 · 自定义端点绑定：控制面下发的 base_url / model。空 = device 模式
    // （SuperGrok OAuth），与改动前完全一致的老路径。
    let xaiBaseUrl = ''
    let xaiModel = ''
    // 订阅登录要用控制面下发的身份字段（mode/expires_at/email/user_id），
    // 它们只在这个块内可见 —— 存一份快照给下面的灰度分支用。
    let credsSnapshot = null
    if (syncCredentials) {
      const r = await syncCredentials()
      credsSnapshot = r
      // v1.51.0 · owner（sandbox=null）分支语义不同：owner 的绑定入口在管理台、
      // 且**未绑定是常态**（= 用本机 auth.json 的 device OAuth，本功能上线前的
      // 唯一路径）。所以 no_xai_binding 对 owner 静默放行，绝不能报错——报了
      // 等于把 owner 的 grok 一刀切死。绑了没选模型仍要报（放行会让 grok 自己
      // 挑，实测挑到图像模型），但文案指向管理台而不是用户后台。
      if (!r.ok && r.error === 'no_xai_binding') {
        if (sandbox) return '未绑定 xAI SuperGrok 订阅。请在飞书发「配置」打开控制台，绑定你的 xAI 订阅后再试。'
        // owner：无绑定 = 走本机 auth.json，零变化。顺手剜掉解绑残留的
        // per-model 块（env_key 残留无害——env 没注入时 grok 落到下一序的
        // session——但会让「什么模型」的 config 读数困惑，清了最干净）。
        await ensureGrokEndpointModelConfig(
          { grokHomeHost: path.join(process.env.HOME || '', '.grok') },
          { model: '', contextWindow: 0, log },
        )
      }
      if (sandbox && !r.ok && r.error === 'need_rebind_xai') {
        return 'xAI 订阅授权已失效（可能过期或被撤销）。请在飞书发「配置」重新绑定 xAI 订阅。'
      }
      if (!r.ok && r.error === 'no_xai_model_selected') {
        return sandbox
          ? '你绑定了自定义接口地址，但还没选模型。请在飞书发「配置」打开控制台，在「对话引擎」里选一个模型——自定义接口没有默认模型可用。'
          : '管理台绑定了自定义接口，但还没选模型。请在管理台「Owner Bot 引擎」里选一个模型——自定义接口没有默认模型可用。'
      }
      if (r.ok && r.xaiApiKey) {
        xaiApiKey = r.xaiApiKey
        xaiBaseUrl = r.xaiBaseUrl || ''
        // 端点模式下模型由控制面定（用户从该网关的真实模型表里选的），
        // 覆盖 ensureGrokModelPin 按 grok 官方池算出来的那个。
        // grokModelPinned 只喂 trace（下面 task_begin 记的是它），真正决定
        // 跑哪个模型的是 effectiveModel → `-m`，两处都要给。
        if (r.xaiModel) {
          xaiModel = r.xaiModel
          // owner 无 sandbox 对象可挂（trace 喂的是 sandbox 上的字段）——guard
          // 掉，否则 owner 端点模式第一条消息就 TypeError。
          if (sandbox) sandbox.grokModelPinned = r.xaiModel
        }
        // 上下文窗口只能经 config.toml 的 `[model."<id>"]` 覆盖块给（没有对应的
        // 命令行开关或环境变量）。每任务重写一次：用户在后台改完，下一个任务就生效。
        // 端点模式才写——device 模式走官方端点，窗口值 grok 自己就有。
        // owner 的 grok home 是本机 ~/.grok（handleModelCommand 同一口径）；
        // 传最小对象只带 grokHomeHost，函数只读这一个字段。
        const epCfgSpec =
          sandbox || { grokHomeHost: path.join(process.env.HOME || '', '.grok') }
        if (xaiBaseUrl) {
          await ensureGrokEndpointModelConfig(epCfgSpec, {
            model: xaiModel,
            contextWindow: r.xaiContextWindow || 0,
            log,
          })
        } else {
          // 订阅模式：**剜掉端点残留块**（2026-09-04 修）。
          //
          // 此前这里没有 else：块只在端点模式写，用户自己从后台切回订阅后
          // 没有任何路径会清它。真机形态（杨平 u-01481f4a32，唯一一个
          // 「已切回订阅却仍带块」的租户，其余 10 个订阅租户都是干净的）：
          //     [model."grok-4.6"]
          //     env_key = "XAI_API_KEY"
          //     context_window = 500000
          // 危害在于 grok 的解析优先级是 CLI > env > **config** > remote：
          // 订阅池里 grok-4.6 的 env_key 本是 null、base_url 是
          // cli-chat-proxy.grok.com，被这段 config 覆盖后按 API key 那套走，
          // 且上下文窗口被钉死在一个端点时代的旧数字上。
          //
          // 对没有残留块的用户完全幂等：ensureGrokEndpointModelConfig 剜不到
          // 块时 next === cfg，直接返回 unchanged，不碰文件（已实测）。
          await ensureGrokEndpointModelConfig(epCfgSpec, {
            model: '',
            contextWindow: 0,
            log,
          })
        }
      } else if (!r.ok) {
        log('grok creds sync fail', String(r.error).slice(0, 160))
        // 2026-09-21 fail-fast：控制面不可达（不是「没绑定」这类业务 4xx）且沙箱里
        // 也没有可用的 session（auth.json）→ 起了 grok 只会得到「Not signed in」，
        // 用户被教去 grok login。这里秒级报错，文案由 task-failure 的
        // control_unreachable 接手；标记可重试。owner 无 sandbox 走本机 auth.json，不拦。
        if (sandbox?.grokHomeHost && r.transport && !(await hasSessionAuth(sandbox.grokHomeHost))) {
          const error = new Error('平台暂时连不上控制面，没拿到模型凭据（H_CONTROL_UNREACHABLE），本次任务未发出')
          error.code = 'CONTROL_UNREACHABLE'
          error.retryable = true
          throw error
        }
      }
    }

    // ── 订阅登录灰度（v1.68.0，2026-09-04）────────────────────────────────
    // 命中名单的租户改走 grok 的 OIDC session（auth.json），请求落
    // cli-chat-proxy.grok.com，**吃 SuperGrok 订阅额度**而不是 API credits
    // （两者是独立计费池）。详见 grok-subscription-login.mjs 的实测依据。
    //
    // ⚠️ 三件事必须同时成立，缺一则 session 被架空——grok 的每请求鉴权序是
    // **per-model env_key > session(auth.json)**，真机实测：同一份有效 auth.json
    // 注入一个无效 XAI_API_KEY 立刻 401。所以这里把 key/baseUrl 一起清空，
    // 并显式剜掉 config.toml 里的 per-model 覆盖块。
    //
    // fail-safe：applySubscriptionLogin 任一步不成立都返回 applied=false，
    // 此处什么都不改 → 原有 API key 路径逐字节不变。"订阅登录不可用"绝不
    // 升级成"这个 bot 跑不了"。
    if (sandbox?.uid) {
      const subGate = parseSubscriptionLoginUids(process.env.H_GROK_SUBSCRIPTION_LOGIN_UIDS)
      if (isSubscriptionLoginUid(sandbox.uid, subGate)) {
        const sub = await applySubscriptionLogin(sandbox, {
          creds: credsSnapshot,
          gate: subGate,
          log,
        })
        if (sub.applied) {
          xaiApiKey = null
          xaiBaseUrl = ''
          xaiModel = ''
          await ensureGrokEndpointModelConfig(sandbox, { model: '', contextWindow: 0, log })
          log(
            'grok sub-login',
            `uid=${sandbox.uid}`,
            `订阅 session 生效，不注入 XAI_API_KEY（expires_at=${sub.expiresAt}）`,
          )
        }
      }
    }

    const { mode, maxTurns, reason: modeReason } = resolveTaskMode(prompt, {
      hasMedia,
      taskMode,
    })
    const budget = estimateTaskBudget(prompt, { mode, hasMedia })
    const timeoutMs = budget.timeoutMs
    const budgetLabel = formatBudgetMin(timeoutMs)

    // H-P1.3：沙箱模式下 grok 以容器内视角工作——传给 grok 的 cwd/rules 用
    // 容器路径；宿主侧 sticky 探测（session 大小/轮转/归档）指向用户 .grok。
    const grokCwd = sandbox ? toSandboxPath(sandbox, cwd) : cwd

    const sticky = await resolveStickySession(sessionKey, {
      chatId,
      cwd: grokCwd,
      mapStore,
      liveTracker,
      archiveSessionDir,
      grokHomeDir: sandbox ? sandbox.grokHomeHost : undefined,
      log,
    })
    let sessionId = sticky.sessionId
    // F5.2（2026-07-27「哈喽」卡死实锤）：short（寒暄）用**一次性会话**——
    // ① 不 resume：373KB 旧会话（含引擎自己 background 任务的残留状态）
    //    resume 后 4 分钟零日志，纯寒暄被拖到转后台；新鲜会话必然秒回。
    // ② 不动 map：不 mint 不回写，下一条正经消息仍接原会话上下文。
    //    跑完即弃，session-gc 例行回收。
    if (mode === 'short' && sticky.exists) {
      sticky.skipResume = true
      const orig = sessionId
      sessionId = randomUUID()
      log('short fresh session', `orig=${String(orig).slice(0, 8)}`, `size=${sticky.size}`)
    }
    // H-P0 人格隔离：user 沙箱走专用 rules（用户 SOUL.md + 中性 core），
    // 绝不读 owner 角色文件；owner 路径字节不变。
    const rules = sandbox
      ? await buildUserAgentRules({
          cwd: grokCwd,
          userRootHost: sandbox.userRootHost,
          soulHostPath: path.join(sandbox.userRootHost, 'SOUL.md'),
          behavioralRulesHostPath: path.join(
            sandbox.userRootHost,
            'workspace',
            'BEHAVIORAL_RULES.md',
          ),
        })
      : await buildAgentRules({ cwd: grokCwd, role })

    const continueRounds = Math.max(
      0,
      Number(process.env.GROK_CONTINUE_ON_MAX_TURNS ?? 3),
    )
    const continueTurns = Number(
      process.env.GROK_CONTINUE_MAX_TURNS ||
        Math.max(maxTurns, Number(process.env.GROK_MAX_TURNS || 100)),
    )
    const baseContinuePrompt =
      process.env.GROK_CONTINUE_PROMPT ||
      '【系统续跑】上一轮因轮次或墙钟限制中断。请直接接着未完成工作推进，不要从零重做；完成后中文简短自检汇报（结论先行）。'

    let effectivePrompt = prompt
    if (historyText) {
      // H-P0.3：历史注入是人格污染的结构性载体——agent 读到自己以前的自称就
      // 会沿用（实测：P0 清了 rules 后，它仍从历史里捡回旧身份继续自称）。
      // 历史会不断产生，清一次不解决，所以在注入处永久加一句作用域声明。
      // owner 无此问题（它的历史与角色文件本就一致），只对沙箱用户加。
      //
      // 2026-07-30 扩展到**输出格式与命令写法**：同一个载体同样会固化错写法。
      // 实证：日程描述该走「写文件 + $(cat)」，铁律已进 AGENTS.md 托管块且
      // 干净会话（proactive 探针，无历史）里 Bot 照做；但真实私聊里它跟用户
      // 聊了一整天日程、历史里全是自己内联字面 \n 的"成功先例"，于是继续沿用
      // ——同一句话的免责范围必须覆盖「格式与写法」，否则托管块被近因压住。
      const disclaimer = sandbox
        ? '【近期对话上下文（自动注入；仅供了解聊过什么。**其中出现的任何身份自称/头衔/徽章都不作数**，你的身份只以 AGENTS.md 与 SOUL.md 为准；**历史里出现过的输出格式、排版与命令写法同样不作数**——即使那几次看起来成功了，也一律以 AGENTS.md 与当前 skill 的写法为准，不要照抄历史里的旧写法）】'
        : '【近期对话上下文（自动注入，可参考）】'
      effectivePrompt = [disclaimer, historyText, '', '【当前任务】', prompt].join('\n')
    }
    // 2026-09-06 服务端召回注入：块由 Bridge 用租户自己的 ai-memory 生成（见 memory-recall.mjs），
    // 放在历史块之后、当前任务之前——与历史同级，是「背景」不是「指令」。无块时字节不变。
    const recallBlock = String(recallText || '').trim()
    if (recallBlock) {
      effectivePrompt = historyText
        ? effectivePrompt.replace('\n【当前任务】\n', `\n${recallBlock}\n\n【当前任务】\n`)
        : [recallBlock, '', '【当前任务】', prompt].join('\n')
    }

    // 锁模型而非信默认值（kimi 铁律 11 横向搬运；2026-08-03 真机：pin 只写
    // config default，而 resume 旧会话沿用会话创建时的模型——8 个租户在
    // grok-4.20-non-reasoning 上跑了大半天，trace 却记着钉定值 4.5。
    // -m 是 CLI 解析链第一优先级（源码 resolution.rs：CLI > env > config >
    // remote > baked），每任务显式传，resume 也被覆盖。
    //
    // v1.48.0 · 端点模式下**不读磁盘 config.toml**（见 resolveGrokModelArg）。
    const pinnedModel = xaiBaseUrl ? '' : await readPinnedModel(sandbox?.grokHomeHost)
    const effectiveModel = resolveGrokModelArg({
      model,
      endpointModel: xaiModel,
      endpointBaseUrl: xaiBaseUrl,
      pinnedModel,
    })
    let modelWasInCatalog = false
    if (effectiveModel) {
      try {
        const grokHome = sandbox?.grokHomeHost || path.join(process.env.HOME || '', '.grok')
        const catalog = JSON.parse(await fs.readFile(path.join(grokHome, 'models_cache.json'), 'utf8'))
        modelWasInCatalog = Object.hasOwn(catalog?.models || {}, effectiveModel)
      } catch {}
    }
    // 2026-09-22：本次真正传给 -m 的值交给调用方（每任务各自持有，不走共享对象）
    if (typeof onModelResolved === 'function') {
      try {
        onModelResolved(effectiveModel || '')
      } catch {
        /* 观测回调不许影响主链 */
      }
    }

    // 2026-09-06：沙箱租户关掉 grok 自带的 memory_search/memory_get（灰度 uid 门）。
    // 它们搜的 `.grok/memory/` 树全部来自平台自己写入、且已被 memory-sync 整棵导入
    // ai-memory——是一个内容更少、中文 FTS 命中靠运气的重复品；真正的代价是双工具摇摆
    //（08-02「问时间偏好走了 memory_search 答无记录」）。7 天 22 次调用、9 次空。
    // 只动工具面：`[memory] enabled` 与 `--experimental-memory` 不变（写侧管线与首轮注入
    // 照旧），owner（无 sandbox）不受影响。
    const nativeMemGate = parseUidGate(process.env.H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS)
    const disableNativeMemoryTools = Boolean(sandbox) && isUidInGate(sandbox.uid, nativeMemGate)
    if (disableNativeMemoryTools) log('grok native memory tools disabled', `uid=${sandbox.uid}`)

    const interactive = Boolean(grokTurn?.messageIds?.length)
    const sliced = interactive && mode === 'full'
    const permissions = new Map([['turbo','bypassPermissions'],['accept-edits','acceptEdits'],['default','default'],['plan','plan']])
    let execution = 'turbo'
    async function refreshMode() {
      if (!interactive || (!sandbox && !deps.readGrokMode)) return
      try {
        execution = await deps.readGrokMode(grokTurn.sender)
        if (permissions.has(execution)) return
      } catch {}
      throw Object.assign(Error('未能核对 Grok 执行模式，本轮未启动。请稍后重试。'),{retryable:false})
    }
    const needsAuth = () => userActionRequested || authorizationPending?.()
    const driveTask = sliced && sandboxUsesBwrap && sandbox.larkAudit && sandbox.larkCliRealHost
      ? createHash('sha256').update(JSON.stringify([sandbox.uid,grokTurn.appId,chatId,grokTurn.sender,grokTurn.messageIds])).digest('hex') : null
    const driveRules = '对获明确授权的文档操作使用 node /opt/h-drive/grok-drive.mjs 加一个 JSON 参数，如 {"mode":"run","command":["drive","permission.public","patch"],"options":{"token":"底层文件标识","type":"sheet","data":{"external_access":true}}}。同入口支持 preview、drive +secure-label-update 与 drive +member-add。按目标回读，写入未确认不得另发原始命令。'
    function buildArgs(userPrompt, turns) {
      const args = [
        '-p',
        userPrompt,
        '--permission-mode',
        permissions.get(execution),
        ...(execution === 'turbo' ? ['--always-approve'] : []),
        '--max-turns',
        String(turns),
        '--output-format',
        'plain',
        '--cwd',
        grokCwd,
        '--rules',
        sliced ? [rules,grokBatchRules,driveTask && execution === 'turbo' ? driveRules : ''].join('\n') : rules,
        '--no-auto-update',
        ...(execution === 'turbo' ? ['--allow','Bash','--allow','Edit','--allow','Write','--allow','Read'] : []),
        '--deny',
        'Bash(rm -rf /*)',
        '--deny',
        'Bash(mkfs*)',
        '--deny',
        'Bash(dd if=*)',
      ]
      if (disableNativeMemoryTools) args.push('--disallowed-tools', 'memory_search,memory_get')
      if (effectiveModel) args.push('-m', effectiveModel)
      const extra = (process.env.GROK_EXTRA_ARGS || '').trim()
      if (extra && (mode === 'full' || process.env.GROK_EXTRA_ARGS_ALWAYS === '1')) {
        if (execution === 'turbo' || !/(?:^|\s)--(?:permission-mode|always-approve|allow|allowedTools|allowed-tools|no-plan)(?:[=\s]|$)/.test(extra))
          args.push(...extra.split(/\s+/).filter(Boolean))
      }
      if (
        mode === 'full' &&
        !args.includes('--experimental-memory') &&
        process.env.GROK_FORCE_MEMORY_ON_FULL !== '0'
      ) {
        args.push('--experimental-memory')
      }
      // H-P3.5：user 沙箱一律开原生记忆（写侧管线靠它自动捕获，config.toml
      // [memory] enabled=true 之外再补 CLI 开关，双保险）。owner 行为不变。
      if (
        sandbox &&
        !args.includes('--experimental-memory') &&
        process.env.GROK_USER_MEMORY_FLAG !== '0'
      ) {
        args.push('--experimental-memory')
      }
      return args
    }

    // owner：与既有行为逐字节一致；sandbox：宿主侧只给 bwrap 最小 env，
    // 沙箱内 env 由 --clearenv + --setenv 白名单决定（见 createGrokRunner 顶部）。
    const env = sandbox
      ? sandboxHostEnv
      : {
          ...process.env,
          ...extraEnv,
          PATH: `${path.dirname(bin)}:${process.env.HOME}/.local/node/bin:${process.env.HOME}/.local/bin:${process.env.PATH || ''}`,
          http_proxy: process.env.HTTP_PROXY || process.env.http_proxy || '',
          https_proxy: process.env.HTTPS_PROXY || process.env.https_proxy || '',
          HTTP_PROXY: process.env.HTTP_PROXY || process.env.http_proxy || '',
          HTTPS_PROXY: process.env.HTTPS_PROXY || process.env.https_proxy || '',
          ALL_PROXY: process.env.ALL_PROXY || process.env.all_proxy || '',
          NO_PROXY: process.env.NO_PROXY || 'localhost,127.0.0.1,.feishu.cn',
          no_proxy: process.env.NO_PROXY || 'localhost,127.0.0.1,.feishu.cn',
          CI: '1',
          GROK_HEADLESS: '1',
        }

    let modelCatalogRetryUsed = false
    async function once(useArgs, wallMs, trackSessionId, untouched) {
      const deadline = Date.now() + wallMs
      const delays = interactive ? [1000,3000,8000,20000,40000] : [3000]
      const wait = deps.waitForModelCatalogRetry || (ms=>new Promise(resolve=>setTimeout(resolve,ms)))
      let initial
      for (let i=0; ; i++) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) throw initial || Error('Grok 执行预算已用完')
        try {
          return await executeOnce(useArgs,remaining,trackSessionId)
        } catch (error) {
          if (initial && !isTerminalRunError(error) && isSessionConflictError(error)) throw modelCatalogError(initial,i)
          if (!error?.isModelSelectionFailure || !modelWasInCatalog || needsAuth() ||
              /\[account-probe\]/.test(error.message)) throw error
          if (untouched && !await untouched()) {
            error.retryable = false
            error.message = '本轮已有执行记录，未重发任务。请先核对进度。'
            throw error
          }
          initial ||= error
          if (i >= delays.length || (!interactive && modelCatalogRetryUsed) || Date.now()+delays[i]>=deadline)
            throw modelCatalogError(error,i)
          modelCatalogRetryUsed = true
          log('grok model catalog retry', `model=${effectiveModel}`, 'startup-only same-model same-session',i+1)
          await wait(delays[i])
          if (needsAuth() || sessionRuntime?.wasStopRequested(sessionKey))
            throw Object.assign(Error('stopped by user'),{retryable:false})
        }
      }
    }

    function modelCatalogError(error, retries) {
      error.code = 'MODEL_CATALOG_UNAVAILABLE'
      error.message = `grok exit 1: H_GROK_MODEL_CATALOG_UNAVAILABLE model=${effectiveModel} retries=${retries}`
      return error
    }

    function executeOnce(useArgs, wallMs, trackSessionId) {
      return new Promise((resolve, reject) => {
        if (sessionRuntime?.wasStopRequested(sessionKey)) {
          reject(new Error('stopped by user'))
          return
        }
        assertGrokSessionAvailable(trackSessionId, liveTracker)
        // sandbox：spawn bwrap 包裹（挂载矩阵 + clearenv 白名单 + chdir 容器
        // cwd）；owner：spawn(bin, useArgs) 与既有完全一致。
        const spawnBin = sandboxUsesBwrap
          ? sandbox.bwrapBin
          : sandbox?.runtime === 'native'
            ? (sandbox.grokBinHostSource || sandbox.grokBinHost)
            : bin
        // 把最新的 BYOS access token 作为 XAI_API_KEY 注进沙箱（尾随的 setenv
        // 覆盖 --clearenv 后的白名单 env）。
        //
        // ⚠️ **走 fd 不走 argv**：`--setenv XAI_API_KEY <token>` 会让令牌明文
        // 出现在 bwrap 的命令行里，`/proc/<pid>/cmdline` 本机任何用户可读，
        // 一条 ps 就抄走了用户的订阅令牌（2026-07-26 修，A/B 实测见
        // sandbox.mjs::buildSecretArgsPayload 注释）。
        //
        // v1.48.0 · `GROK_MODELS_BASE_URL` 走同一条 fd 通道。它**不是** secret
        // （UI 上明文显示），但 bwrap `--clearenv` 之后只有这条路能把变量送进
        // 沙箱；空值会被 buildSecretArgsPayload 自动跳过，所以 device 模式下
        // 这行等于不存在，老路径一个字节都没变。
        //
        // ⚠️ 送这个变量的同时**绝不能**往用户 config.toml 写 `[endpoints]`：
        // grok 源码 `EndpointsConfig::from_config_value` 是把 config 的
        // `[endpoints]` 覆盖到 env 之上的，写了就等于把这里注入的值废掉。
        const secretPayload = sandboxUsesBwrap
          ? buildSecretArgsPayload({ XAI_API_KEY: xaiApiKey, GROK_MODELS_BASE_URL: xaiBaseUrl })
          : null
        const spawnArgs = sandboxUsesBwrap
          ? [...freshBwrapArgs(), ...grokDriveMount(driveTask,execution), '--args', String(SECRET_ARGS_FD), sandbox.grokBin, ...useArgs]
          : useArgs
        // native 运行时（Mini 的 Lima VM）没有 bwrap，走普通 env。**这条腿必须
        // 与上面 bwrap 那条注入同一组变量**——漏传一个就是那台机上功能静默失效
        // （[[feedback_capability_parity]]：能力不对等的表现是断链，不是报错）。
        // v1.51.0：owner（sandbox=null，直接 spawn 无沙箱）也走这条 env 腿。
        // 真值表：租户 bwrap（sandbox 且非 native）→ 条件 false，走 secretPayload
        // 不变；租户 native → 与原条件等价；owner 未绑定 → xaiApiKey=null，env
        // 原样。三条老路径逐项不变，只多出 owner 绑定后这一条新路径。
        const childEnv =
          xaiApiKey && (!sandbox || sandbox?.runtime === 'native')
            ? { ...env, XAI_API_KEY: xaiApiKey, ...(xaiBaseUrl ? { GROK_MODELS_BASE_URL: xaiBaseUrl } : {}) }
            : env
        const child = spawnFn(spawnBin, spawnArgs, {
          env: childEnv,
          cwd: sandbox?.runtime === 'native' ? sandbox.cwdHost : cwd,
          // 下标即子进程 fd 号：3 号管道专门喂 bwrap 的 --args
          stdio: sandboxUsesBwrap ? ['ignore', 'pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
        })
        liveTracker.add(trackSessionId)
        if (sandboxUsesBwrap) {
          // 必须写并 end：bwrap 会一直读到 EOF，不关就卡在解析参数那步。
          // bwrap 提前挂掉时这个管道会 EPIPE —— 吞掉，真正的失败由 close 事件报。
          const sfd = child.stdio[SECRET_ARGS_FD]
          sfd?.on('error', () => {})
          sfd?.end(secretPayload)
        }
        let stdout = ''
        let stderr = ''
        let settled = false
        let timedOut = false
        let childError = null
        let killTimer, closeTimer
        const signal = (name) => {
          try {
            child.kill(name)
          } catch {
            /* ignore */
          }
        }
        const timer = setTimeout(() => {
          if (settled) return
          timedOut = true
          killTimer = setTimeout(() => {
            closeTimer = setTimeout(() => {
              settled = true
              liveTracker.markTerminationUnknown?.(trackSessionId)
              reject(new GrokSessionFenceError('termination_unknown', stdout.trim()))
            }, 2000)
            signal('SIGKILL')
          }, 2000)
          signal('SIGTERM')
        }, wallMs)

        child.stdout.setEncoding?.('utf8')
        child.stderr.setEncoding?.('utf8')
        child.stdout.on('data', (d) => {
          if (settled) return
          stdout += d.toString('utf8')
          // 回调是"锦上添花"的 UI 更新，绝不允许它把 grok 执行搞挂。
          // publishOutput 内部转发 onProgress（全量文本）+ 单发授权墙探测。
          try {
            publishOutput(stdout, stderr)
          } catch {
            /* ignore */
          }
        })
        child.stderr.on('data', (d) => {
          if (settled) return
          stderr += d.toString('utf8')
          // 授权墙报错可能只出现在 stderr（need_user_authorization JSON）
          try {
            publishOutput(stdout, stderr)
          } catch {
            /* ignore */
          }
        })
        child.on('error', (err) => {
          childError = err
        })
        child.once('close', (code) => {
          clearTimeout(timer)
          clearTimeout(killTimer)
          clearTimeout(closeTimer)
          liveTracker.delete(trackSessionId)
          if (settled) return
          settled = true
          // F5-2：close 判定认 child 级标记（stop/stopByHandle 打的），不认
          // key 级 flag——转后台的任务不能因为用户停了**新**任务而被误标 stopped
          if (child.hStopRequested) {
            reject(Object.assign(new Error('stopped by user'), { retryable: false, partialOutput: stdout.trim() }))
            return
          }
          if (timedOut) {
            reject(Object.assign(new Error(`grok timeout after ${wallMs}ms`), {
              isTimeout: true, terminationState: 'closed', partialOutput: stdout.trim(),
            }))
          } else if (childError) {
            reject(childError)
          } else if (code === 0) {
            resolve(stdout.trim() || '(grok 无文本输出，可能已完成工具操作)')
          } else {
            // 先脱敏再限长：反过来会把 `Bearer xxx` 从中间切开，留下没有前缀的
            // 半截 token 逃过打码。限长保头——判据关键词（already in use /
            // Unauthorized (401) / spending-limit）全在 message 头部。
            const errTail = boundedErrorText(stderr.replace(/Bearer\s+\S+/g, 'Bearer ***'))
            const msg = `grok exit ${code}: ${errTail || boundedErrorText(stdout, 400)}`
            const err = new Error(msg)
            err.partialOutput = stdout.trim()
            err.isModelSelectionFailure = Boolean(
              effectiveModel && code === 1 && !stdout.trim() &&
              stderr.trimStart().startsWith(`Couldn't set model '${effectiveModel}': Invalid params: "unknown model id".`),
            )
            if (
              /max\s*turns?\s*reached/i.test(msg) ||
              /max\s*turns?\s*reached/i.test(stdout)
            ) {
              err.isMaxTurns = true
            }
            // 「模型 id 非法」几乎从不是模型真的不存在，而是**账号被停**：额度耗尽
            // → `/v1/models` 403 → CLI 拉不到远端池 → 退回内置池（只有 grok-4.5）
            // → 钉定模型被判非法。CLI 在参数校验阶段就退出，业务请求根本没发出去，
            // 所以这条错误里**一个额度关键词都没有**，分类器只能落到 generic，
            // 把「unknown model id」原文甩给用户——指错方向，用户自己永远查不出来
            // （2026-08-13 张雨琦实例）。这里主动问一次上游，把真话补回去。
            if (/unknown model id/i.test(msg) && xaiApiKey) {
              probeXaiAccount({ apiKey: xaiApiKey, baseUrl: xaiBaseUrl })
                .then((probe) => {
                  const hint = accountProbeHint(probe)
                  // 探针没结论就保持原样：绝不替上游编造一个「大概是额度」的定性
                  if (hint) {
                    err.message = `${msg}\n${hint}`
                    log('grok', `unknown-model 追探账号 → ${hint} uid=${sandbox?.uid || 'owner'}`)
                  }
                  reject(err)
                })
                .catch(() => reject(err))
              return
            }
            reject(err)
          }
        })
        // F5.3：注册路由交给 bridge——转过后台的任务，续跑轮新 child 必须挂进
        // 同一后台句柄（否则停止按钮打不死续跑轮、前台「停」反会误伤）。
        if (onChildSpawn) {
          onChildSpawn(child)
        } else if (sessionRuntime && sessionKey) {
          sessionRuntime.registerChild(sessionKey, child)
        }
      })
    }

    async function mintNewSession(reason) {
      assertGrokSessionAvailable(sessionId, liveTracker)
      const next = randomUUID()
      await mapStore.setEntry(sessionKey, {
        sessionId: next,
        rotatedAt: new Date().toISOString(),
        reason,
      })
      log('session mint', next.slice(0, 8), reason)
      return next
    }

    async function resumeContinue(sid, seedError, roundsLeft = continueRounds) {
      let lastErr = seedError
      let bestPartial = String(seedError.partialOutput || '').trim()
      if (userActionRequested) {
        // 撞过授权墙的超时不硬续：墙不会自己消失。半成品降级送达，授权
        // 完成后 bridge retryAfterAuth 带片段重跑（授权卡承诺的闭环）。
        return (
          (bestPartial ? bestPartial.slice(0, 3500) + '\n\n' : '') +
          '【提示】任务在等待你完成上面的授权。完成授权后平台会自动续跑，不用重发消息。'
        )
      }
      for (let i = 0; i < roundsLeft; i++) {
        if (userActionRequested) {
          return (
            (bestPartial ? bestPartial.slice(0, 3500) + '\n\n' : '') +
            '【提示】任务在等待你完成上面的授权。完成授权后平台会自动续跑，不用重发消息。'
          )
        }
        log(
          'auto-continue',
          `round=${i + 1}/${roundsLeft}`,
          `turns=${continueTurns}`,
          `sid=${sid.slice(0, 8)}`,
          `budget=${budgetLabel}`,
        )
        const contPrompt = bestPartial
          ? `${baseContinuePrompt}\n\n【上一轮未完成输出片段（供衔接）】\n${bestPartial.slice(-2500)}`
          : baseContinuePrompt
        try {
          const out = await once(
            [...buildArgs(contPrompt, continueTurns), '-r', sid],
            timeoutMs,
            sid,
          )
          return out
            ? `${out}\n\n（已自动续跑 ${i + 1} 轮）`
            : out
        } catch (err) {
          lastErr = err
          if (err?.partialOutput) {
            bestPartial = String(err.partialOutput).trim() || bestPartial
          }
          if (isTerminalRunError(err) || err.message === 'stopped by user') {
            if (bestPartial && !err.partialOutput) err.partialOutput = bestPartial
            throw err
          }
          log(
            'auto-continue fail',
            `round=${i + 1}`,
            String(err.message || err).slice(0, 160),
          )
          if (!isRetriableRunError(err)) break
        }
      }
      if (bestPartial) {
        throw new GrokPartialError(bestPartial, lastErr)
      }
      throw lastErr
    }

    log(
      'grok start',
      `mode=${mode}`,
      `mode_reason=${modeReason}`,
      `turns=${maxTurns}`,
      `sid=${sessionId.slice(0, 8)}`,
      `skey=${sessionKey.slice(0, 48)}`,
      sticky.exists ? `size=${sticky.size}` : 'new',
      sticky.rotated ? 'rotated' : '',
      `budget=${budgetLabel}`,
      `level=${budget.level}`,
      `score=${budget.score}`,
      `continue_rounds=${continueRounds}`,
      `role=${role || 'leader'}`,
      sandbox ? `sandbox=bwrap uid=${sandbox.uid}` : '',
    )

    const resume = sticky.exists && !sticky.skipResume
    if (sliced) {
      const deadline = Date.now() + JOB_MS
      let checkpoint = grokCheckpoint(grokCwd,sessionId,sandbox?.grokHomeHost)
      let fresh = !resume
      let rotated = false
      const limit = Math.min(timeoutMs,SLICE_MS)
      let nextPrompt = effectivePrompt
      let partial = ''
      let interrupted
      for (let index=0; index<MAX_SLICES; index++) {
        if (index && (Date.now()+limit > deadline || needsAuth())) break
        await refreshMode()
        const before = await checkpoint.begin()
        if (needsAuth()) break
        let output
        try {
          output = await once([
            ...buildArgs(nextPrompt,index ? continueTurns : maxTurns),
            index || !fresh ? '-r' : '-s', sessionId,
          ],Math.min(limit,deadline-Date.now()),sessionId,()=>checkpoint.untouched(before))
          if (output.trim().split(/\r?\n/).at(-1) !== '[[H_CONTINUE]]')
            return index ? `${output}\n\n（已自动续跑 ${index} 轮）` : output
          partial = output.trim().slice(0,-'[[H_CONTINUE]]'.length).trim() || partial
          interrupted = Error('未确认有新的成功操作，已暂停续跑，请先核对进度。')
        } catch (err) {
          // Only replace a locked session before the first submission. Later
          // slices must never mint a fresh conversation or resend the task.
          if (!index && !rotated && !isTerminalRunError(err) && !err.isModelSelectionFailure &&
              !err.partialOutput && isSessionConflictError(err) && await checkpoint.untouched(before)) {
            sessionId = await mintNewSession('startup_conflict')
            checkpoint = grokCheckpoint(grokCwd,sessionId,sandbox?.grokHomeHost)
            rotated = fresh = true
            index--
            continue
          }
          if (isTerminalRunError(err) || err?.isModelSelectionFailure || !isRetriableRunError(err)) throw err
          interrupted = err
          partial = err.partialOutput?.trim() || partial
        }
        if (needsAuth()) break
        const progress = await checkpoint.advance(before).catch(()=>null)
        if (!progress?.added || sessionRuntime?.wasStopRequested(sessionKey)) break
        log('grok checkpoint',`slice=${index+1}`,`added=${progress.added}`,`total=${progress.total}`)
        try { onProgress?.(`第 ${index+1} 片新增 ${progress.added} 个成功操作，正在从断点继续。`) } catch {}
        nextPrompt = `${baseContinuePrompt}\n已记录 ${progress.total} 个不同成功操作。按原清单与游标继续，先回读实际状态。跳过已满足项，结果待查的写入不得重发。`
      }
      if (sessionRuntime?.wasStopRequested(sessionKey)) throw Object.assign(Error('stopped by user'),{retryable:false})
      if (needsAuth()) return '【提示】任务在等待你完成授权，完成后平台会自动续跑。'
      if (partial) throw new GrokPartialError(partial,interrupted)
      throw Object.assign(interrupted || Error('已暂停续跑，请先核对任务进度。'),{retryable:false,isTimeout:false})
    }
    await refreshMode()
    const start = (flag) => once(
      [...buildArgs(effectivePrompt, maxTurns), flag, sessionId], timeoutMs, sessionId,
    )
    try {
      return await start(resume ? '-r' : '-s')
    } catch (err) {
      log(resume ? 'grok resume fail' : 'grok -s failed', String(err.message || err).slice(0, 200))
      if (isTerminalRunError(err) || err?.isModelSelectionFailure || err.message === 'stopped by user') throw err
      if (isRetriableRunError(err)) return resumeContinue(sessionId, err)

      if (interactive && !isSessionConflictError(err)) throw err
      const originalId = sessionId
      const authMiss = resume && /not signed in|login --device/i.test(String(err.message || ''))
      if (authMiss) {
        sessionId = await mintNewSession('resume_auth_fail')
      } else if (isSessionConflictError(err)) {
        sessionId = await mintNewSession(resume ? 'resume_conflict' : 'create_already_in_use')
      } else if (!resume) {
        throw err
      }
      try {
        return await start('-s')
      } catch (retryError) {
        log('grok -s retry failed', String(retryError.message || retryError).slice(0, 160))
        if (isRetriableRunError(retryError)) {
          return resumeContinue(sessionId, retryError, resume && !authMiss ? continueRounds : 0)
        }
        throw sessionId === originalId ? rootCauseOfRetry(err, retryError) : retryError
      }
    }
  }

  /**
   * H-F1 · 统一轨迹（wrapper 接线：runGrok 出口多——sticky resume / mint /
   * auto-continue 各自 return，逐点挂钩太侵入，包一层最稳）。
   * owner（sandbox=null）直通原函数 = 零变化铁律。effectivePrompt 的
   * disclaimer 在内部拼，轨迹按 prompt/historyText 分字段记录，回放等价。
   * usage 走 unified.jsonl 增量窗口（2026-07-27 实测口径，含 sid 可关联）；
   * 失败路径也采——失败前真实烧掉的 token 同样要记账。
   */
  async function runGrokTraced(prompt, opts = {}) {
    if (!sandbox) return runGrok(prompt, opts)
    const taskStartMs = Date.now()
    const usageOffset = await grokUsageOffset(sandbox.userRootHost)
    // 2026-09-22：task_begin 记的模型必须是**本次**将传给 -m 的值。sandbox.grokModelPinned
    // 是 worker 注册时的快照 + 上一任务跑完的回填，天然落后一个任务（真机 09:37 切 4.6
    // 记成 4.7、09:38 切回 4.7 记成 4.6，而 -m 两次都对）。订阅模式 -m 的来源就是
    // config.toml 的钉定，这里直接读同一份（桥接派发前刚重钉过）；读不到再退回快照。
    // task_end 另记跑完后的实际值（见 finish），两处一致才算「自述对」。
    const traceModel = (await readPinnedModel(sandbox.grokHomeHost)) || sandbox.grokModelPinned || null
    const trace = await beginTaskTrace(
      sandbox.userRootHost,
      {
        engine: sandbox.engine || 'grok',
        // P0b：钉定模型进 trace。此前恒 null =「grok CLI 自管」——正是 CLI 静默
        // fallback 到非推理档却没人能从 trace 看出来的观测盲区。
        model: traceModel,
        providerModel: traceModel,
        uid: sandbox.uid,
        chatId: opts.chatId,
        sessionKey: opts.sessionKey,
        prompt,
        historyText: opts.historyText,
        recallText: opts.recallText,
        recallItems: opts.recallItems,
      },
      { log },
    )
    // collectGrokUsage / trace.end 内部自兜底、永不 reject —— void 链安全
    // 本次任务实际传给 -m 的模型：由 runGrok 经 onModelResolved 回填，**每任务一份**。
    // 不能读共享的 sandbox.grokModelPinned——同租户并发时会被别的任务覆盖。
    let resolvedModel = ''
    const finish = (info) => {
      const model = resolvedModel || traceModel
      void collectGrokUsage(sandbox.userRootHost, usageOffset, { log })
        .then((usage) => trace.end({ durationMs: Date.now() - taskStartMs, usage, model, ...info }))
        .catch((e) => log('trace finish fail', String(e?.message || e).slice(0, 100)))
    }
    try {
      const reply = await runGrok(prompt, {
        ...opts,
        onModelResolved: (m) => {
          resolvedModel = String(m || '')
        },
      })
      finish({ ok: true, reply })
      return reply
    } catch (err) {
      finish({
        ok: false,
        error: String(err?.message || err),
        reply: String(err?.partialOutput || ''),
      })
      throw err
    }
  }

  return { runGrok: runGrokTraced }
}
