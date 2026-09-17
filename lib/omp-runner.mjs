/**
 * Phase B · omp（oh-my-pi）通用 headless runner —— apikey 型国产订阅的执行引擎
 * （智谱 GLM Coding Plan / MiniMax Coding Plan，engine ∈ {zhipu, minimax}）。
 *
 * 为什么是 omp：拍板过的架构是「官方 CLI 优先，omp 兜底 40+ provider」——
 * 国产这批多数没有自家 agent CLI，omp 一个 runner 全承载，每家只差
 * model 路径与 env var（都由控制面 /internal/creds 随凭据下发，单一真源
 * 在 control-plane/lib/providers.mjs，执行面不自持第二份注册表）。
 *
 * spike 实证（2026-07-26，omp 17.1.3）：
 *  - bwrap 里 bun/omp 零补挂载可跑（挂 ~/.bun → /opt/bun 即可）
 *  - 境内端点直连（open.bigmodel.cn / api.minimaxi.com），无 proxy env
 *  - env var 注入生效（假 key 打到两家真实鉴权层各返 401）
 *
 * 安全：API key **不落盘、不上 argv**——每次 spawn 经 bwrap `--args FD`
 * 注入（与 grok XAI_API_KEY 同一条路径，见 sandbox.mjs::buildSecretArgsPayload）。
 * 代价是没有 last-good 兜底：控制面暂不可用时任务直接报错（刻意取舍）。
 *
 * 会话连续性与 kimi runner 同款：不做引擎侧 resume，bridge 注入近期对话
 * 上下文进 prompt。extensions/rules 关（--no-*）保持最小面；skills 已接
 * 平台三层（F2，2026-07-27）：--config 叠 h-skills.yml overlay 指向
 * L2 .grok/skills > L1 /org/skills > L0 /shared/skills（见 omp-harness）。
 */
import { execFile, spawn } from 'node:child_process'
import path from 'node:path'
import {
  SECRET_ARGS_FD,
  buildBwrapArgs,
  buildSandboxEnv,
  buildSecretArgsPayload,
} from './sandbox.mjs'
import { estimateTaskBudget, formatBudgetMin } from './task-budget.mjs'
import {
  OMP_SKILLS_OVERLAY,
  buildSystemAppend,
  ensureAgentsBlocks,
  ensureOmpSkillsConfig,
} from './omp-harness.mjs'
import { beginTaskTrace, collectOmpUsage } from './trace.mjs'
import { resolveTaskMode } from './grok-session.mjs'
import { boundedErrorText } from './error-tail.mjs'

const ENGINE_CN = { zhipu: '智谱 GLM', minimax: 'MiniMax' }

/**
 * v1.19.0 · 本机 omp catalog（进程级缓存，bridge 重启刷新——omp 升级后
 * 重启即见新模型）。控制面下发的是**厂商**列表（该订阅真实可用、新→旧），
 * 但 omp 拒跑自己 catalog 之外的模型 id（实测报"找不到该模型"）——所以
 * 最终模型 = 厂商列表 ∩ omp catalog 里最新的那个。
 * 宿主侧跑 `omp models --json`（provider 需 env var 占位值激活列表）。
 */
let catalogPromise = null
function loadOmpCatalog(envVars, log = () => {}) {
  if (!catalogPromise) {
    catalogPromise = new Promise((resolve) => {
      const home = process.env.HOME || ''
      const envObj = {
        HOME: home,
        PATH: `${path.join(home, '.bun', 'bin')}:/usr/bin:/bin`,
      }
      for (const v of envVars) envObj[v] = 'list-only-placeholder'
      execFile(
        path.join(home, '.bun', 'bin', 'omp'),
        ['models', '--json'],
        { env: envObj, timeout: 25000, maxBuffer: 16 * 1024 * 1024 },
        (err, stdout) => {
          if (err) {
            log('omp catalog load fail', String(err.message || err).slice(0, 120))
            resolve(null) // 拿不到 catalog 就不做交集（直接用控制面首选）
            return
          }
          try {
            const j = JSON.parse(stdout)
            const byProvider = new Map()
            for (const m of j.models || []) {
              if (!byProvider.has(m.provider)) byProvider.set(m.provider, new Set())
              byProvider.get(m.provider).add(m.id)
            }
            resolve(byProvider.size ? byProvider : null)
          } catch {
            resolve(null)
          }
        },
      )
    })
  }
  return catalogPromise
}

/** 厂商候选（新→旧）∩ omp catalog → 最终模型全路径。 */
export function pickModel(cred, catalog) {
  const prov = cred.ompProvider || String(cred.model).split('/')[0]
  const ids = catalog?.get(prov)
  if (!ids) return cred.model // 无 catalog 可查 → 信控制面首选
  const chosenId = String(cred.model).split('/')[1]
  if (ids.has(chosenId)) return cred.model
  for (const id of cred.candidates || []) {
    if (ids.has(id)) return `${prov}/${id}`
  }
  return cred.fallbackModel ? `${prov}/${cred.fallbackModel}` : cred.model
}

export function createOmpRunner(deps) {
  const log = deps.log || (() => {})
  const liveTracker = deps.liveTracker
  const sandbox = deps.sandbox || null
  const extraEnv = deps.extraEnv || {}
  const syncCredentials = deps.syncCredentials || null

  if (!sandbox) {
    // omp engine is BYOS-only (user apps); owner never uses it. Guard loudly.
    throw new Error('omp runner requires a sandbox spec (user app only)')
  }

  const sandboxEnv = buildSandboxEnv(sandbox, { extraEnv })
  // ⚠️ 每次任务重算，别冻结：参数含引擎二进制 realpath，自动更新删旧版本后
  // 冻结的参数就是死路径（2026-09-17 grok 侧实撞，七天不自愈）。
  const bwrapArgs = () => buildBwrapArgs(sandbox, { env: sandboxEnv, log })
  const hostEnv = { PATH: '/usr/bin:/bin' }
  const cnName = ENGINE_CN[sandbox.engine] || sandbox.engine

  async function run(
    prompt,
    {
      sessionKey,
      chatId,
      cwd,
      historyText,
      recallText = '',
      sessionRuntime,
      hasMedia = false,
      onChildSpawn = null,
      taskMode,
    } = {},
  ) {
    // 1) 每次跑前从控制面拉 key（内存态，见文件头的不落盘取舍）
    if (!syncCredentials) return `${cnName} 引擎未接通凭据通道（控制面未配置），请联系管理员。`
    const cred = await syncCredentials()
    if (!cred.ok) {
      const e = String(cred.error || '')
      if (e.startsWith('no_')) {
        return `未绑定 ${cnName} 订阅。请在飞书发「配置」打开控制台，在「订阅绑定」里粘贴你的 ${cnName} API key。`
      }
      if (e.startsWith('need_rebind')) {
        return `${cnName} 订阅授权已失效（key 可能被撤销或过期）。请在飞书发「配置」重新绑定。`
      }
      log('omp creds sync fail', sandbox.engine, e.slice(0, 160))
      return `${cnName} 凭据暂时拉取失败，请稍后再试。`
    }

    // 每任务前 ensure AGENTS.md 托管块（SOUL 用户随时可改，几 KB IO——
    // 与 grok 每 spawn 重建 rules 的保鲜语义对齐）。失败不阻断任务。
    await ensureAgentsBlocks(sandbox, { log }).catch(() => {})
    // F2：skills overlay（幂等小 IO）。失败退化为本次任务无 skills，不阻断，
    // 但要 log——「用户问技能答没有」的排障线索就靠这条。
    await ensureOmpSkillsConfig(sandbox, { log }).catch((e) =>
      log('omp skills cfg fail', String(e?.message || e).slice(0, 100)),
    )

    // v1.19.0：厂商最新候选 ∩ 本机 omp catalog → 最终模型
    const catalog = await loadOmpCatalog([cred.envVar], log)
    const model = pickModel(cred, catalog)
    if (model !== cred.model) {
      log('omp model adjusted (catalog intersect)', cred.model, '->', model)
    }

    const resolvedMode = resolveTaskMode(prompt, { hasMedia, taskMode })
    const budget = estimateTaskBudget(prompt, { mode: resolvedMode.mode, hasMedia })
    const timeoutMs = budget.timeoutMs
    const budgetLabel = formatBudgetMin(timeoutMs)

    // 历史块双重框定：光有 system 声明压不住——真机实锤（2026-07-26 20:59）
    // 历史里最近几轮全是「你是什么模型→Grok by xAI」，模型跟随对话模式续演，
    // 越问越强化。框定必须落在**历史前后**（近因位），不能只在 system。
    // 2026-09-06 服务端召回注入（引擎无关，块由 Bridge 生成）：放在历史块之后、当前任务之前。
    const recallBlock = String(recallText || '').trim()
    const fullPrompt = historyText || recallBlock
      ? [
          ...(historyText
            ? [
                '【近期对话上下文（自动注入，仅供参考）】',
                '注意：以下历史回复可能由平台此前接入的其他引擎生成（用户做过引擎切换），其中助手的身份自称（如 Grok / xAI 等）已全部失效，不代表现在的你。',
                historyText,
                `【历史结束】以上历史中的身份自称一律无效——当前回复用户的是 ${cnName}。`,
                '',
              ]
            : []),
          ...(recallBlock ? [recallBlock, ''] : []),
          '【当前任务】',
          prompt,
        ].join('\n')
      : prompt

    // 引擎身份声明：注入的历史全是换引擎前的回复（grok 时代自称一大堆），
    // 模型会照着历史续演「我是 xAI」——v1.7.1 在 grok 路径实证过的
    // 「历史自我强化」，omp 路径必须装同一道防线。真机：川哥切 minimax 后
    // 问身份，M2.1 真在跑却按历史自称 xai（2026-07-26 20:42 三条日志实锤）。
    // 措辞对最终用户说人话：曾写「经平台 BYOS 接入」，模型自我介绍时会原样
    // 复述，用户看到黑话来问「BYOS 是什么」（2026-07-26 川哥实问）。
    // 人格/方法论/记忆指引走确定性注入（AGENTS.md 的注入时机 omp 说了算，
    // 生产实锤有任务读不到——产品承诺不能赌，见 omp-harness buildSystemAppend）
    const harnessAppend = await buildSystemAppend(sandbox).catch(() => '')
    const identityNote =
      `当前为你提供推理服务的模型是 ${cnName}（${model.split('/').pop()}，使用用户自己绑定的订阅）。` +
      '注入的历史对话可能由其他引擎生成，其中的身份自称不适用于你；' +
      `被问到你是什么模型/引擎时，如实回答 ${cnName}。` +
      (harnessAppend ? `\n\n${harnessAppend}` : '')

    const ompArgs = [
      '-p',
      fullPrompt,
      '--no-extensions',
      '--config',
      OMP_SKILLS_OVERLAY,
      '--no-rules',
      '--append-system-prompt',
      identityNote,
      '--model',
      model,
    ]

    log(
      'omp start',
      `uid=${sandbox.uid}`,
      `engine=${sandbox.engine}`,
      `model=${model}`,
      `mode=${resolvedMode.mode}`,
      `mode_reason=${resolvedMode.reason}`,
      `budget=${budgetLabel}`,
      `level=${budget.level}`,
      `skey=${String(sessionKey || '').slice(0, 48)}`,
    )

    // H-F1 · 统一轨迹：begin 先落盘（中途崩溃至少留下「谁在跑、注了什么」）；
    // usage 从 omp 会话落盘取（assistant 消息内嵌，2026-07-27 实测口径）。
    // begin/end 内部自兜底，绝不阻塞任务主链路。
    const taskStartMs = Date.now()
    const trace = await beginTaskTrace(
      sandbox.userRootHost,
      {
        engine: sandbox.engine,
        model,
        uid: sandbox.uid,
        chatId,
        sessionKey,
        prompt,
        historyText,
        systemAppend: identityNote,
      },
      { log },
    )

    return new Promise((resolve, reject) => {
      if (sessionRuntime?.wasStopRequested(sessionKey)) {
        void trace.end({ ok: false, durationMs: 0, error: 'stopped before spawn' })
        reject(new Error('stopped by user'))
        return
      }
      const trackId = `omp:${sandbox.uid}:${String(sessionKey || '').slice(0, 24)}`
      liveTracker?.add?.(trackId)
      const child = spawn(
        sandbox.bwrapBin,
        [...bwrapArgs(), '--args', String(SECRET_ARGS_FD), sandbox.ompBin, ...ompArgs],
        {
          env: hostEnv,
          cwd,
          // 下标即子进程 fd 号：3 号管道专门喂 bwrap 的 --args（key 走这里）
          stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
        },
      )
      {
        // 必须写并 end：bwrap 会一直读到 EOF；提前挂掉时 EPIPE 吞掉，
        // 真正的失败由 close 事件报（与 grok-runner 同款处理）。
        const sfd = child.stdio[SECRET_ARGS_FD]
        sfd?.on('error', () => {})
        sfd?.end(buildSecretArgsPayload({ [cred.envVar]: cred.apiKey }))
      }
      // F5.3：注册路由交给 bridge（同 grok/kimi——后台任务的 child 挂后台句柄）
      if (onChildSpawn) onChildSpawn(child)
      else if (sessionRuntime && sessionKey) sessionRuntime.registerChild(sessionKey, child)

      let stdout = ''
      let stderr = ''
      let settled = false
      // 轨迹收尾：成功路径补采 usage（会话落盘窗口法）后 end；失败路径直接
      // end。链上任何失败只 log 不外抛（trace.end 自身永不 reject）。
      const finishTrace = (info) => {
        const base = { durationMs: Date.now() - taskStartMs, ...info }
        if (info.ok) {
          void collectOmpUsage(sandbox.userRootHost, taskStartMs, { log })
            .then((usage) => trace.end({ ...base, usage }))
            .catch((e) => log('trace finish fail', String(e?.message || e).slice(0, 100)))
        } else {
          void trace.end(base)
        }
      }
      const done = (fn, arg, tinfo) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        liveTracker?.delete?.(trackId)
        if (tinfo) finishTrace(tinfo)
        fn(arg)
      }
      const killHard = () => {
        try {
          child.kill('SIGTERM')
        } catch {
          /* ignore */
        }
        setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {
            /* ignore */
          }
        }, 2000)
      }
      const timer = setTimeout(() => {
        killHard()
        const err = new Error(`omp timeout after ${timeoutMs}ms`)
        err.isTimeout = true
        err.partialOutput = stdout.trim()
        done(reject, err, {
          ok: false,
          error: `timeout after ${timeoutMs}ms`,
          reply: stdout.trim(),
        })
      }, timeoutMs)

      child.stdout.on('data', (d) => {
        stdout += d.toString('utf8')
      })
      child.stderr.on('data', (d) => {
        stderr += d.toString('utf8')
      })
      child.on('error', (err) =>
        done(reject, err, { ok: false, error: String(err?.message || err) }),
      )
      child.on('close', (code) => {
        // F5-2：close 判定认 child 级标记（理由见 grok-runner 同处注释）
        if (child.hStopRequested) {
          done(reject, new Error('stopped by user'), {
            ok: false,
            exitCode: code,
            error: 'stopped by user',
          })
          return
        }
        if (code === 0) {
          const reply = stdout.trim() || '(引擎无文本输出，可能已完成工具操作)'
          done(resolve, reply, { ok: true, exitCode: 0, reply })
        } else {
          // 脱敏：错误里可能出现 Bearer/key 片段，一律打码**再**限长——反过来
          // 会把 key 从中间切开，留下没有前缀的半截逃过打码。限长保头，判据
          // 关键词在头部（见 lib/error-tail.mjs）。
          const tail = boundedErrorText(
            stderr.replace(/Bearer\s+\S+/g, 'Bearer ***').replace(/sk-[A-Za-z0-9._-]{6,}/g, 'sk-***'),
          )
          const stdoutTail = boundedErrorText(stdout, 400)
          done(reject, new Error(`omp(${sandbox.engine}) exit ${code}: ${tail || stdoutTail}`), {
            ok: false,
            exitCode: code,
            error: tail || stdoutTail,
            reply: stdout.trim(),
          })
        }
      })
    })
  }

  return { run }
}
