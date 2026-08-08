/**
 * H · 上下文装配实况报告（管理员白盒 · B 档）。
 *
 * ## 这是干什么的
 *
 * 回答一个问题：「**这个助手这一轮，到底被喂了什么？**」
 *
 * 它存在的理由是一类特定的 bug —— **规则写了但没生效**。这类 bug 不报错、
 * 不崩溃，只表现为「它怎么没按我说的做」，而现有界面上完全查不出是
 * 「文件没写进去」「托管块没装上」「skill 没被发现」还是「模型没听」。
 * 一天之内我们就踩了三个同类的：AGENTS.md 的字符上限根本不存在、
 * 「更深的文件优先」只是给模型的建议、sandbox 里 skills 优先级的注释
 * 写着 assumed 而理由其实是错的（结论碰巧对）。
 *
 * ## 按引擎出报告（2026-07-27 尉鸿轩事故后加）
 *
 * 第一个 kimi 用户接入当天，这份报告把他量了个「满屏不存在」——因为
 * 全部检查项写死了 grok 的装配面（.grok/AGENTS.md、config.toml、grok 日志），
 * 连引擎版本都是执行机上 grok 二进制的版本。**拿错尺子量出来的「异常」
 * 比没有数据更危险**：它会把排障引向根本不存在的问题。
 * 所以本模块按 engine 分支，只报**该引擎真实装配面**上的实测值；
 * 不适用的项显式标 na，绝不再用「不存在」冒充。
 * 引擎判断走 sanitizeEngine 单点（test/omp-engine.test.mjs 钉着，
 * 别写「kimi 否则 grok」式三元——minimax 被那么吞过一次）。
 *
 * ## 边界（必须如实说，界面上也要写）
 *
 * 引擎都是**闭源二进制/CLI**，我们**拿不到它们真正发给模型的 prompt**。
 * 本报告只如实记录**我们这一侧喂进去了什么**：哪些文件、各多少字符、
 * 托管块在不在、skills 目录里实际有什么、MCP 配没配上。
 * 它能覆盖绝大多数「规则没生效」类问题，但**不等于模型实际收到的内容**。
 * 任何把它当作「模型看到的东西」的读法都是错的。
 *
 * ## 只报实测值
 *
 * 每一项都来自**真实读文件 / 真实执行**，不从配置或代码推断：
 * 版本号来自 `<engine> --version` 的输出，字符数来自 readFile().length，
 * skills 来自 readdir，向量覆盖率来自 sqlite。读不到就报 null 并说明原因，
 * **不用默认值冒充**（「不知道」和「没有」在排障时是两回事）。
 *
 * ## 隐私
 *
 * 报告发往公网控制面。trace-layer 分支读的 F1 轨迹文件**含 prompt/reply
 * 全文**，这里只放行字符数与脱敏后截断的错误文本——与 task-trace.mjs 的
 * 白名单纪律同一条：**只放行已知安全的字段**，黑名单在上游加字段那天就会漏。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { MANAGED_MARKERS, PROFILE_FILES } from './profile-files.mjs'
import { buildTaskTrace } from './task-trace.mjs'
import { readUserFriction, summarizeFriction } from './user-friction.mjs'
import {
  sanitizeEngine,
  isOmpEngine,
  DEFAULT_GROK_MODEL,
  SANDBOX_GROK_BIN,
  SANDBOX_KIMI_BIN,
  SANDBOX_OMP_BIN,
} from './sandbox.mjs'
import { scrubSecrets } from './memory-digest.mjs'
import { harnessFor } from './memory-health.mjs'
import { readProfileSources } from './profile-topology.mjs'
import { probeTenant } from '../ops/verify-lark-scopes.mjs'
import { resolveProfile } from '../ops/lark-scope-profiles.mjs'

const execFileAsync = promisify(execFile)

const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
const SHARED_ROOT = process.env.H_SHARED_ROOT || '/srv/h-platform/shared'
const ORGS_ROOT = process.env.H_ORGS_ROOT || '/srv/h-platform/orgs'
const HOME = process.env.HOME || '/home/chuan'

/**
 * 飞书 scope 缓存。探一次要起两个 lark-cli 子进程，而 scope 只有人去开发者后台
 * 勾选 + 管理员审批才会变——分钟级的陈旧完全无害，每次报告都真探才是浪费。
 * 出错也缓存（TTL 短一些），避免 lark-cli 挂掉时每次报告都卡在超时上。
 */
const SCOPE_TTL_MS = Number(process.env.H_SCOPE_CACHE_MS || 15 * 60_000)
const SCOPE_TTL_ERR_MS = Number(process.env.H_SCOPE_CACHE_ERR_MS || 60_000)
const scopeCache = new Map()

/**
 * 该租户的权限现状。**只有这一层能回答「他为什么做不了某件事」**——
 * skills 层说明它知道怎么做，scope 层决定它能不能调那个 API。
 * 2026-07-31 某租户约日程连failed三轮授权卡，根因就是应用侧没配 calendar，
 * 而平台当时答不出「这个租户到底有哪些权限」，排查绕了一大圈。
 */
async function larkScopesFor(uid) {
  if (!uid) return null
  const hit = scopeCache.get(uid)
  if (hit && Date.now() - hit.at < hit.ttl) return hit.data
  let data = null
  try {
    const required = resolveProfile('tenant-standard')
    const r = await probeTenant(uid, path.join(USERS_ROOT, uid), required)
    data = {
      appId: r.appId || null,
      reachable: r.reachable,
      ok: r.ok,
      appScopeCount: r.appScopeCount,
      tokenScopeCount: r.tokenScopeCount,
      requiredCount: required.length,
      // 按域汇总，不平铺几百个 scope 名——界面要的是「缺 calendar 14 个」
      missingByDomain: r.missingByDomain,
      // 三种判定处理方式完全不同，界面必须能区分（详见 verify-lark-scopes 头注）
      needsConsole: r.missingInApp.length > 0, // 只能去开发者后台勾
      needsReauth: r.grantableByReauth.length > 0, // 用户重新点授权卡即可
      forbidden: r.forbidden, // 持有人事/薪酬等不该给 agent 的域
    }
  } catch (e) {
    data = { reachable: false, ok: false, error: String(e?.message || e).slice(0, 120) }
  }
  scopeCache.set(uid, { at: Date.now(), ttl: data.reachable ? SCOPE_TTL_MS : SCOPE_TTL_ERR_MS, data })
  return data
}
/**
 * P0b（契约 2026-08-03.7）· 该租户的 grok 模型现状：钉定值（config.toml 真值，
 * 不读内存态）+ 可选列表（models_cache.json，CLI 每次任务自己刷新——grok-4.6
 * 上线后自动出现在这里，平台不维护静态清单）。用户后台「模型」选择器吃这份。
 * 只留对话模型（grok-N 系），imagine/build 类不进选择器。
 */
/**
 * 这份模型缓存是不是来自用户自定义的网关（v1.48.0）。
 *
 * ⚠️ **判据只能看 `origin`，不能看 `auth_method`**：2026-08-08 实测，生产 11 个
 * 租户在普通 BYOS 模式下 `auth_method` 就已经是 `api_key`（平台注入的
 * XAI_API_KEY），只有我自己交互式登录的那台是 `session`。按 auth_method 分派
 * 会把全部现存租户误判成自定义端点、把他们的模型列表整个换掉
 * （[[feedback_criteria_must_match_object_variant]]：字段的含义要拿生产真值
 * 对一遍，不能照名字猜）。
 */
export function isCustomOrigin(origin) {
  if (!origin) return false
  let host
  try {
    host = new URL(origin).hostname.toLowerCase()
  } catch {
    return false
  }
  return !(host === 'x.ai' || host.endsWith('.x.ai') || host === 'grok.com' || host.endsWith('.grok.com'))
}

async function grokModelsFor(uid) {
  if (!uid) return null
  const grokHome = path.join(USERS_ROOT, uid, '.grok')
  const out = { pinned: null, available: [], defaultModel: DEFAULT_GROK_MODEL, custom: false }
  try {
    const toml = await fs.readFile(path.join(grokHome, 'config.toml'), 'utf8')
    const section = toml.match(/\[models\][^[]*/)?.[0] || ''
    out.pinned = section.match(/(?:^|\n)\s*default\s*=\s*"([^"]+)"/)?.[1] || null
  } catch {
    /* scaffold 未初始化 */
  }
  try {
    const cache = JSON.parse(await fs.readFile(path.join(grokHome, 'models_cache.json'), 'utf8'))
    const ids = Object.keys(cache?.models || {})
    out.custom = isCustomOrigin(cache?.origin)
    // 自定义网关：**一个都不过滤**（川哥 2026-08-08 定，接入范围是任意
    // OpenAI 兼容网关）。真机实测某网关 26 个模型里只有 7 个叫 grok-*，
    // 套官方过滤器会丢掉 19 个，gpt-5.x 全没。
    // 官方端点：维持原过滤（只留对话用的 grok-N 系，imagine/build 不进选择器）。
    out.available = out.custom
      ? ids.sort()
      : ids.filter((id) => /^grok-\d/.test(id) && !/imagine|build/.test(id)).sort()
  } catch {
    /* 首任务前缓存还没生成 */
  }
  return out
}

const GROK_BIN = process.env.GROK_BIN || path.join(HOME, '.grok/bin/grok')
// 宿主机路径（与 sandbox.mjs 的 kimiBinHost/ompDirHost 默认值同源）
const KIMI_BIN = process.env.SANDBOX_KIMI_BIN || path.join(HOME, '.kimi-code/bin/kimi')
const OMP_BIN = path.join(process.env.SANDBOX_OMP_DIR_HOST || path.join(HOME, '.bun'), 'bin', 'omp')

/** 读文件；不存在返回 null（与「空文件」区分开）。 */
async function readOrNull(p) {
  try {
    return await fs.readFile(p, 'utf8')
  } catch {
    return null
  }
}

/** 列目录里的 skill 名（每个 skill 是一个含 SKILL.md 的子目录）。 */
async function listSkillDir(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    const out = []
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      try {
        const st = await fs.stat(path.join(dir, e.name, 'SKILL.md'))
        out.push({ name: e.name, bytes: st.size })
      } catch {
        /* 没有 SKILL.md 的目录不算 skill */
      }
    }
    return out.sort((a, b) => (a.name < b.name ? -1 : 1))
  } catch {
    return null // 目录不存在 —— 与「目录存在但空」不同
  }
}

/**
 * 拆出托管块与用户自写部分的字符数。
 * 「用户写的规则占多少」是关键指标：托管块吃掉太多就是在挤压用户。
 */
function splitManaged(text, expectedBlocks = []) {
  if (text == null) return null
  const observedBlocks = {}
  let managedChars = 0
  // MANAGED_MARKERS 是 [起, 止] 对的数组（与 profile-files 的 reset 保护同一份）
  for (const [begin, end] of MANAGED_MARKERS) {
    const i = text.indexOf(begin)
    const j = text.indexOf(end)
    const name = /<!--\s*([a-z0-9-]+)/i.exec(begin)?.[1] || begin
    const present = i >= 0 && j > i
    // 同名不同版式的 marker 对（h-method:start vs h-method:begin，grok 与
    // omp/kimi 各用一种）：present 优先，别让「另一版式不存在」把真值盖成缺
    if (!(name in observedBlocks) || present) observedBlocks[name] = present
    if (present) managedChars += j + end.length - i
  }
  const blocks = Object.fromEntries(expectedBlocks.map((name) => [name, observedBlocks[name] === true]))
  const expected = new Set(expectedBlocks)
  const unexpectedBlocks = Object.keys(observedBlocks).filter((name) => observedBlocks[name] && !expected.has(name))
  return {
    total: text.length,
    managedChars,
    userChars: Math.max(0, text.length - managedChars),
    blocks,
    unexpectedBlocks,
  }
}

function profileSourceReport(engine, sources, raws) {
  const via = engine === 'kimi'
    ? 'workspace/AGENTS.md 运行镜像'
    : isOmpEngine(engine)
      ? '--append-system-prompt + workspace 运行镜像'
      : '--rules 四源配置'
  return {
    soul: { label: '助手人格 SOUL.md', exists: raws.soul != null, chars: sources.soul.length, via },
    global: { label: '跨工作区全局约定', exists: raws.global != null, chars: sources.global.length, via },
    workspace: { label: '当前工作区约定', exists: raws.workspace != null, chars: sources.workspace.length, via },
    rules: { label: '积累的行为规则', exists: raws.rules != null, chars: sources.rules.length, via },
  }
}

/** 引擎真实版本（执行 --version 拿，不从配置推）。按引擎选二进制。 */
async function engineVersion(engine) {
  let bin = GROK_BIN
  let prefix = ''
  let env
  if (engine === 'kimi') {
    bin = KIMI_BIN
    prefix = 'kimi ' // kimi --version 只输出裸版本号（实测 0.29.1），补上名字
  } else if (isOmpEngine(engine)) {
    bin = OMP_BIN
    prefix = 'omp '
    // omp 是 bun shebang 脚本，PATH 里没有 bun 会直接 ENOENT
    env = { ...process.env, PATH: `${path.dirname(OMP_BIN)}:${process.env.PATH || '/usr/bin:/bin'}` }
  }
  try {
    const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 15_000, env })
    const line = String(stdout).trim().split('\n')[0].slice(0, 80)
    return line ? (line.toLowerCase().startsWith(prefix.trim()) ? line : prefix + line) : null
  } catch {
    return null
  }
}

/** 引擎二进制宿主机路径（报告里展示用）。 */
function runtimeEngineInfo(engine, runtime = {}) {
  const mode = runtime?.mode === 'native' ? 'native' : 'bwrap'
  const executionSite = String(runtime?.executionSite || '').trim().slice(0, 32) || null
  if (mode === 'native') {
    return {
      mode,
      executionSite,
      entry: '站点共享 H 引擎（native）',
    }
  }
  return {
    mode,
    executionSite,
    entry: engine === 'kimi' ? SANDBOX_KIMI_BIN : isOmpEngine(engine) ? SANDBOX_OMP_BIN : SANDBOX_GROK_BIN,
  }
}

/** 该用户 ai-memory 的向量覆盖率（真值查 sqlite，与用户后台同一口径）。 */
async function memoryStats(uid) {
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(path.join(MEMORY_ROOT, uid, 'db', 'memory.sqlite'), { readOnly: true })
    const total = db.prepare('select count(*) n from pages where is_latest = 1').get().n
    const withVector = db
      .prepare(
        `select count(*) n from pages p where p.is_latest = 1
           and exists (select 1 from page_embeddings e where e.page_id = p.id)`,
      )
      .get().n
    db.close()
    return { total: Number(total), withVector: Number(withVector), missing: Number(total) - Number(withVector) }
  } catch {
    return null
  }
}

/**
 * 非 grok 引擎的「最近任务」：读 F1 统一轨迹层（引擎无关，三引擎都在写）。
 * grok 保留原来的引擎日志细粒度版（有工具链/token/首字延迟，这里没有）。
 *
 * ⚠️ 轨迹文件含 prompt/reply **全文**（隐私域，不出 dev198）——本函数是
 * 白名单取数：只放行 数值/布尔/时间戳 + 脱敏截断后的错误文本。
 */
async function buildTraceFromLayer(uid, { maxTasks = 8, maxDays = 3 } = {}) {
  const dir = path.join(USERS_ROOT, uid, 'traces')
  let days
  try {
    days = (await fs.readdir(dir)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-maxDays)
  } catch {
    return { ok: false, source: 'trace-layer', reason: '轨迹目录不存在（该用户还没跑过任务）' }
  }
  const begins = new Map()
  const tasks = []
  for (const day of days) {
    let files = []
    try {
      files = await fs.readdir(path.join(dir, day))
    } catch {
      continue
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue
      const text = await readOrNull(path.join(dir, day, f))
      if (!text) continue
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        let j
        try {
          j = JSON.parse(line)
        } catch {
          continue
        }
        if (j.type === 'task_begin') {
          begins.set(j.taskId, j)
        } else if (j.type === 'task_end') {
          const b = begins.get(j.taskId) || {}
          tasks.push({
            // 白名单字段，绝不带 prompt/reply 正文（轨迹隐私域 → 公网控制面）
            startedAt: b.ts || j.ts || null,
            ok: !!j.ok,
            durationMs: Number.isFinite(j.durationMs) ? j.durationMs : null,
            promptChars: Number.isFinite(b.promptChars) ? b.promptChars : null,
            replyChars: Number.isFinite(j.replyChars) ? j.replyChars : null,
            exitCode: Number.isFinite(j.exitCode) ? j.exitCode : null,
            error: j.error ? scrubSecrets(String(j.error)).slice(0, 160) : null,
          })
        }
      }
    }
  }
  tasks.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
  return { ok: true, source: 'trace-layer', tasks: tasks.slice(0, maxTasks) }
}

/**
 * 生成该用户的上下文装配实况。
 * @param {string} uid
 * @param {{org?: string, root?: string, engine?: string, runtime?: {mode?: string, executionSite?: string}}} [meta]
 *   root = bridge 根目录（摩擦记录落在那儿）；engine 缺省按 grok（老调用方兼容）。
 */
export async function buildContextReport(uid, meta = {}) {
  const engine = sanitizeEngine(meta.engine)
  const runtime = runtimeEngineInfo(engine, meta.runtime)
  const userRoot = path.join(USERS_ROOT, uid)
  const grokHome = path.join(userRoot, '.grok')

  // ── 0. 各引擎共通的实测文件 ───────────────────────────────────
  const soul = await readOrNull(path.join(userRoot, 'SOUL.md'))
  const agentsGlobalRaw = await readOrNull(path.join(grokHome, 'AGENTS.md'))
  const agentsWsRaw = await readOrNull(path.join(userRoot, 'workspace', 'AGENTS.md'))
  const rulesRaw = await readOrNull(path.join(userRoot, 'workspace', 'BEHAVIORAL_RULES.md'))
  const profileSources = await readProfileSources(userRoot)
  const profileSourcesReport = profileSourceReport(engine, profileSources, {
    soul,
    global: agentsGlobalRaw,
    workspace: agentsWsRaw,
    rules: rulesRaw,
  })
  const expectedBlocks = [...harnessFor(engine).blocks, 'h-profile-index']

  // ── 1. 人设 / system prompt 注入面（按引擎）─────────────────────
  let systemPrompt
  if (engine === 'kimi') {
    // Kimi 没有 append-system-prompt 参数，四类用户配置经 workspace/AGENTS.md
    // 运行镜像确定性汇合（每任务保鲜；用户界面隐藏镜像，只展示唯一真源）。
    systemPrompt = {
      via: 'workspace/AGENTS.md 四源运行镜像（每任务保鲜）',
      wired: true,
      soulExists: soul != null,
      soulChars: soul?.length ?? null,
    }
  } else if (isOmpEngine(engine)) {
    // OMP 同时保留 workspace 镜像与 --append-system-prompt 确定性注入。
    systemPrompt = {
      via: '--append-system-prompt 四源配置 + workspace/AGENTS.md 镜像',
      wired: true,
      soulExists: soul != null,
      soulChars: soul?.length ?? null,
    }
  } else {
    systemPrompt = {
      via: '--rules 四源配置（SOUL/全局/工作区/积累规则）',
      wired: true,
      soulExists: soul != null,
      soulChars: soul?.length ?? null,
    }
  }

  // ── 2. 对话首部 / prompt 注入面（按引擎）───────────────────────
  let conversationHead
  if (engine === 'kimi') {
    // 四源运行镜像与平台块落在 workspace/AGENTS.md → 跑 splitManaged
    conversationHead = {
      via: '历史内联进 -p prompt；kimi 原生读工作目录 AGENTS.md（含四源运行镜像）',
      agentsGlobal: null,
      agentsGlobalNa: '不适用（kimi 托管块在 workspace/AGENTS.md，见下行拆分）',
      agentsWorkspace: splitManaged(agentsWsRaw, expectedBlocks),
      behavioralRules: null,
      behavioralRulesNa: '经 workspace/AGENTS.md 的 h-rules 运行镜像注入',
      managedBlockNote: '只检查 Kimi workspace 真正要求的托管块；Grok 专属块在此不适用。',
      profileSources: profileSourcesReport,
    }
  } else if (isOmpEngine(engine)) {
    // omp 的托管镜像落在 workspace/AGENTS.md，另有 system append 双保险。
    conversationHead = {
      via: '历史内联进 prompt；workspace/AGENTS.md 每任务 ensure 托管块',
      agentsGlobal: null,
      agentsGlobalNa: '不适用（omp 托管块在 workspace/AGENTS.md，见下行拆分）',
      agentsWorkspace: splitManaged(agentsWsRaw, expectedBlocks),
      behavioralRules: null,
      behavioralRulesNa: '经 system append + workspace h-rules 双通道注入',
      managedBlockNote: '只检查 OMP workspace 真正要求的托管块；Grok 专属块在此不适用。',
      profileSources: profileSourcesReport,
    }
  } else {
    conversationHead = {
      via: '<system-reminder> 合成 user 消息（不进 system prompt）',
      agentsGlobal: splitManaged(agentsGlobalRaw, expectedBlocks),
      agentsWorkspace: agentsWsRaw == null ? null : { total: agentsWsRaw.length },
      behavioralRules: rulesRaw == null ? null : { total: rulesRaw.length },
      managedBlockNote: '这里只检查 Grok 全局 AGENTS 真正要求的托管块；人格、全局约定、工作区约定和积累规则由 --rules 四源配置注入，不要求 h-soul/h-global/h-mem/h-rules/h-feishu-docs。',
      profileSources: profileSourcesReport,
    }
  }

  // ── 3. skills 三层：真读目录，不看配置声明 ─────────────────────
  // 落盘点三引擎共用一份（F2 设计）：L2 = <userRoot>/.grok/skills，
  // grok 自动发现 / kimi --skills-dir 显式传 / omp h-skills.yml overlay。
  const l2 = await listSkillDir(path.join(grokHome, 'skills'))
  const l0 = await listSkillDir(path.join(SHARED_ROOT, 'skills'))
  const l1 = meta.org ? await listSkillDir(path.join(ORGS_ROOT, meta.org, 'skills')) : null
  // 同名遮蔽：L2 压过 L0/L1。grok 的成因是 config.paths 优先级低于 User 档
  // （源码实证）；kimi/omp 的遮蔽语义未文档化，E2E 观察同为 L2 优先。
  const l2Names = new Set((l2 || []).map((s) => s.name))
  const shadowed = [...(l0 || []), ...(l1 || [])].filter((s) => l2Names.has(s.name)).map((s) => s.name)
  const skillsVia =
    engine === 'kimi'
      ? '--skills-dir 显式传入（L2/L1/L0）'
      : isOmpEngine(engine)
        ? '.omp/h-skills.yml overlay（每任务 ensure）'
        : 'grok 原生发现（User 档 + config.paths）'

  // ── 4. 记忆通道（按引擎真探各自的 MCP 配置位；② 起三引擎全接）──
  let memory
  if (engine === 'kimi') {
    const mcpRaw = await readOrNull(path.join(userRoot, '.kimi-code', 'mcp.json'))
    memory = {
      mcpConfigured: mcpRaw ? mcpRaw.includes('"ai-memory"') : null,
      memoryEnabled: null,
      nativeNa: '不适用（记忆走 MCP 检索 + 网关层捕获，无引擎原生记忆）',
      vectors: await memoryStats(uid),
    }
  } else if (isOmpEngine(engine)) {
    const mcpRaw = await readOrNull(path.join(userRoot, '.omp', 'agent', 'mcp.json'))
    memory = {
      mcpConfigured: mcpRaw ? mcpRaw.includes('"ai-memory"') : null,
      memoryEnabled: null,
      nativeNa: '不适用（记忆走 MCP 检索 + 网关层捕获，无引擎原生记忆）',
      vectors: await memoryStats(uid),
    }
  } else {
    const grokCfg = await readOrNull(path.join(grokHome, 'config.toml'))
    memory = {
      wired: true,
      mcpConfigured: grokCfg ? grokCfg.includes('[mcp_servers.ai-memory]') : null,
      memoryEnabled: grokCfg ? /\[memory\][^[]*?\benabled\s*=\s*true/s.test(grokCfg) : null,
      vectors: await memoryStats(uid),
    }
  }

  // ── 5. 最近任务：grok 走引擎日志（细粒度），其余走 F1 轨迹层 ──
  const trace =
    engine === 'kimi' || isOmpEngine(engine)
      ? await buildTraceFromLayer(uid, { maxTasks: 8 })
      : await buildTaskTrace(uid, { maxTasks: 8 })

  const engineLabel = engine === 'kimi' ? 'kimi' : isOmpEngine(engine) ? `omp(${engine})` : 'grok'
  return {
    uid,
    generatedAt: new Date().toISOString(),
    // 界面必须原样显示这句：本报告是「我们喂了什么」，不是「模型收到了什么」
    scopeNote: `${engineLabel} 是闭源二进制/CLI，拿不到它真正发给模型的 prompt。以下是执行机这一侧实测到的投喂内容。`,
    engine: {
      name: engine,
      // `bin` 为老控制面兼容字段，但值已经改为租户运行时可见入口，绝不再上报
      // `/home/chuan`、`/Users/<管理员>` 等宿主私人路径。
      bin: runtime.entry,
      entry: runtime.entry,
      runtime: runtime.mode,
      executionSite: runtime.executionSite,
      version: await engineVersion(engine),
    },
    systemPrompt,
    conversationHead,
    skills: {
      via: skillsVia,
      l2: l2, // null = 目录不存在
      l0: l0,
      l1: l1,
      shadowedByL2: shadowed,
    },
    // skills 说明它「知道怎么做」，larkScopes 决定它「能不能调那个 API」——
    // 两者缺一，助手都会失败，但失败长得一模一样，必须并排看才分得清。
    larkScopes: await larkScopesFor(uid),
    // 模型现状（P0b）：用户后台模型选择器的数据源，列表随 CLI 缓存自动更新
    grokModels: await grokModelsFor(uid),
    memory,
    trace,
    // 更长时段的成败统计。与 trace 的分工：trace 是「最近几次的细节」，
    // 这里是「两周的趋势」——「昨天开始一直超时」只有后者看得出来。
    // **不含任何正文**（见 user-friction.mjs），拿不到 root 就不出这一节。
    friction: meta.root
      ? summarizeFriction(await readUserFriction(meta.root, uid, { days: 14 }))
      : null,
    profileFilesRegistered: PROFILE_FILES.map((f) => f.key),
  }
}

export { runtimeEngineInfo }
