/**
 * Sticky Grok session resolve / archive / in-use preflight.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { roleRuleExtras } from './role-identity.mjs'
import {
  loadRolePrompt,
  loadRoleRulesFile,
  promptCandidates,
  rulesFileCandidates,
} from './evolve-log.mjs'
import { fileURLToPath } from 'node:url'
import { readProfileSources, renderProfileRuntimeContext } from './profile-topology.mjs'

const __evolve_dirname = path.dirname(fileURLToPath(import.meta.url))
function bridgeRootFromLib() {
  return path.resolve(__evolve_dirname, '..')
}

/**
 * Grok home dir. `overrideDir`（H-P1.3）：user app 沙箱化后 session/logs 落在
 * 用户自己的 .grok（宿主视角 /srv/h-platform/users/<uid>/.grok），bridge 宿主侧
 * 的 sticky/轮转/归档探测必须指向同一处。不传 = 现状（owner 零变化）。
 */
export function grokHome(overrideDir) {
  return (
    overrideDir || process.env.GROK_HOME || path.join(process.env.HOME || '', '.grok')
  )
}

export function sessionDirFor(cwd, sessionId, grokHomeDir) {
  return path.join(
    grokHome(grokHomeDir),
    'sessions',
    encodeURIComponent(cwd),
    sessionId,
  )
}

/**
 * Session dir size. Prefer `du -sb` (Quicksilver: keep size probe off slow walk path).
 * Falls back to recursive walk.
 */
export async function dirSizeBytes(dir) {
  try {
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const execFileAsync = promisify(execFile)
    const { stdout } = await execFileAsync('du', ['-sb', dir], {
      timeout: 4000,
      maxBuffer: 64 * 1024,
    })
    const n = parseInt(String(stdout).trim().split(/\s+/)[0], 10)
    if (Number.isFinite(n) && n >= 0) return n
  } catch {
    /* fall through */
  }
  let total = 0
  async function walk(p) {
    let entries
    try {
      entries = await fs.readdir(p, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const fp = path.join(p, e.name)
      if (e.isDirectory()) await walk(fp)
      else {
        try {
          total += (await fs.stat(fp)).size
        } catch {
          /* ignore */
        }
      }
    }
  }
  await walk(dir)
  return total
}

/**
 * @param {{ root: string, log?: Function }} opts
 */
export function createLiveSessionTracker() {
  const liveGrokSessions = new Set()
  const references = new Map()
  const terminationUnknown = new Set()
  return {
    liveGrokSessions,
    add(id) {
      if (!id) return
      references.set(id, (references.get(id) || 0) + 1)
      liveGrokSessions.add(id)
    },
    delete(id) {
      const count = references.get(id)
      if (count > 1) references.set(id, count - 1)
      else {
        references.delete(id)
        liveGrokSessions.delete(id)
        terminationUnknown.delete(id)
      }
    },
    markTerminationUnknown(id) {
      if (liveGrokSessions.has(id)) terminationUnknown.add(id)
    },
    isTerminationUnknown(id) {
      return terminationUnknown.has(id)
    },
    has(id) {
      return liveGrokSessions.has(id)
    },
    size() {
      return liveGrokSessions.size
    },
  }
}

export class GrokSessionFenceError extends Error {
  constructor(reason, partialOutput = '') {
    const unknown = reason === 'termination_unknown'
    super(unknown ? 'Grok 终止后未收到 close，进程状态待确认' : 'Grok 会话仍有运行中的子进程，本次任务未启动')
    this.code = 'H_AWAITING_CONFIRMATION'
    this.incompleteReason = reason
    this.retryable = false
    this.partialOutput = partialOutput
    if (unknown) {
      this.terminationState = 'unknown'
      this.uncertainOutcome = true
    }
  }
}

export function assertGrokSessionAvailable(sessionId, liveTracker) {
  if (liveTracker?.has?.(sessionId)) {
    throw new GrokSessionFenceError(liveTracker.isTerminationUnknown?.(sessionId) ? 'termination_unknown' : 'session_in_use')
  }
}

export async function isSessionMarkedActiveOnDisk(sessionId, grokHomeDir) {
  try {
    const p = path.join(grokHome(grokHomeDir), 'active_sessions.json')
    const raw = JSON.parse(await fs.readFile(p, 'utf8'))
    if (Array.isArray(raw)) {
      return raw.some(
        (x) =>
          x === sessionId ||
          x?.id === sessionId ||
          x?.sessionId === sessionId ||
          x?.session_id === sessionId,
      )
    }
    if (raw && typeof raw === 'object') {
      if (raw[sessionId]) return true
      const sessions = raw.sessions || raw.active || []
      if (Array.isArray(sessions)) {
        return sessions.some(
          (x) =>
            x === sessionId ||
            x?.id === sessionId ||
            x?.sessionId === sessionId,
        )
      }
    }
  } catch {
    /* ignore */
  }
  return false
}

export async function isSessionLikelyInUse(sessionId, liveTracker, grokHomeDir) {
  if (!sessionId) return false
  if (liveTracker?.has?.(sessionId)) return true
  return isSessionMarkedActiveOnDisk(sessionId, grokHomeDir)
}

/**
 * @param {{ root: string, log?: Function, grokHomeDir?: string, memorySink?: boolean }} ctx
 *   grokHomeDir（H-P1.3）：per-app 归档根；user app 传用户 .grok 宿主路径，
 *   归档留在用户树内。memorySink=false 关闭 archive→memory 沉淀（owner 的
 *   EvoMap 不收 user session；缺省 true = 现状）。
 */
export function createArchiveHelpers(ctx) {
  const root = ctx.root
  const log = ctx.log || (() => {})
  const grokHomeDir = ctx.grokHomeDir
  const memorySink = ctx.memorySink !== false

  function recordArchiveToMemory({ dest, reason, size, chatKey, cwd }) {
    const script = path.join(root, 'archive-to-memory.mjs')
    const nodeBin = process.env.NODE_BIN || process.execPath
    const args = [
      script,
      '--dir',
      dest,
      '--reason',
      String(reason || 'archive'),
      '--size',
      String(size || 0),
    ]
    if (chatKey) args.push('--chat-key', chatKey)
    if (cwd) args.push('--cwd', cwd)
    return new Promise((resolve) => {
      const child = spawn(nodeBin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env,
      })
      let out = ''
      let err = ''
      child.stdout.on('data', (d) => {
        out += d.toString('utf8')
      })
      child.stderr.on('data', (d) => {
        err += d.toString('utf8')
      })
      child.on('error', (e) => {
        log('archive memory spawn fail', String(e.message || e).slice(0, 120))
        resolve(false)
      })
      child.on('close', (code) => {
        if (code === 0) {
          log('archive memory ok', out.trim().slice(0, 240))
          resolve(true)
        } else {
          log(
            'archive memory fail',
            (err || out).trim().slice(0, 240) || `exit ${code}`,
          )
          resolve(false)
        }
      })
    })
  }

  async function archiveSessionDir(sessionId, dir, reason, size, meta = {}) {
    const archRoot = path.join(grokHome(grokHomeDir), 'sessions-archive')
    await fs.mkdir(archRoot, { recursive: true })
    const dest = path.join(archRoot, `${sessionId}.${Date.now()}`)
    try {
      await fs.rename(dir, dest)
      log(
        'session archived',
        sessionId.slice(0, 8),
        reason,
        `bytes=${size}`,
        `-> ${path.basename(dest)}`,
      )
      // Quicksilver: memory 沉淀移出关键路径，不阻塞下一轮 grok 启动
      if (!memorySink) return { ok: true, dest }
      void recordArchiveToMemory({
        dest,
        reason,
        size,
        chatKey: meta.chatKey || '',
        cwd: meta.cwd || '',
      }).catch((e) =>
        log('archive memory bg fail', String(e?.message || e).slice(0, 120)),
      )
      return { ok: true, dest }
    } catch (err) {
      log('session archive fail', String(err.message || err).slice(0, 120))
      return { ok: false, dest: null }
    }
  }

  return { recordArchiveToMemory, archiveSessionDir }
}

/**
 * Resolve sticky Grok session for a logical sessionKey.
 */
export async function resolveStickySession(
  sessionKey,
  {
    chatId,
    cwd,
    mapStore,
    liveTracker,
    archiveSessionDir,
    grokHomeDir,
    log = () => {},
  },
) {
  const hardMax = Number(
    process.env.GROK_SESSION_MAX_BYTES || 20 * 1024 * 1024,
  )
  const softMax = Number(
    process.env.GROK_SESSION_RESUME_MAX_BYTES || 5 * 1024 * 1024,
  )

  const { entry } = await mapStore.resolveEntry({
    sessionKey,
    chatId,
    cwd,
  })

  let sessionId = entry?.sessionId || randomUUID()
  if (!entry?.sessionId) {
    await mapStore.setEntry(sessionKey, {
      sessionId,
      createdAt: new Date().toISOString(),
    })
  }

  assertGrokSessionAvailable(sessionId, liveTracker)
  const activeOnDisk = await isSessionMarkedActiveOnDisk(sessionId, grokHomeDir)
  assertGrokSessionAvailable(sessionId, liveTracker)
  if (activeOnDisk) {
    log('session preflight in-use, mint', sessionId.slice(0, 8))
    sessionId = randomUUID()
    await mapStore.setEntry(sessionKey, {
      sessionId,
      rotatedAt: new Date().toISOString(),
      reason: 'preflight_in_use',
    })
    return {
      sessionId,
      exists: false,
      size: 0,
      rotated: true,
      skipResume: true,
    }
  }

  const dir = sessionDirFor(cwd, sessionId, grokHomeDir)
  let size = 0
  let exists = false
  try {
    await fs.access(dir)
    exists = true
    size = await dirSizeBytes(dir)
  } catch {
    exists = false
  }

  assertGrokSessionAvailable(sessionId, liveTracker)
  if (exists && size >= hardMax) {
    await archiveSessionDir(sessionId, dir, 'hard_max', size, {
      chatKey: sessionKey,
      cwd,
    })
    sessionId = randomUUID()
    await mapStore.setEntry(sessionKey, {
      sessionId,
      rotatedAt: new Date().toISOString(),
      reason: 'hard_max',
      prevSize: size,
    })
    return {
      sessionId,
      exists: false,
      size: 0,
      rotated: true,
      skipResume: true,
    }
  }

  if (exists && size >= softMax) {
    log(
      'session soft archive+rotate',
      sessionId.slice(0, 8),
      `bytes=${size}`,
      `soft=${softMax}`,
    )
    await archiveSessionDir(sessionId, dir, 'soft_max', size, {
      chatKey: sessionKey,
      cwd,
    })
    sessionId = randomUUID()
    await mapStore.setEntry(sessionKey, {
      sessionId,
      rotatedAt: new Date().toISOString(),
      reason: 'soft_max',
      prevSize: size,
    })
    return {
      sessionId,
      exists: false,
      size: 0,
      rotated: true,
      skipResume: true,
    }
  }

  return { sessionId, exists, size, rotated: false, skipResume: false }
}

export function grokTurnLimits() {
  return {
    fullTurns: Number(process.env.GROK_MAX_TURNS || 100),
    shortTurns: Number(process.env.GROK_SHORT_MAX_TURNS || 24),
  }
}

/**
 * short = 轻聊；full = 执行。宁可误进 full，避免「继续/开干」被压成 8 轮 Max turns。
 */
export function classifyMode(text, { hasMedia = false } = {}) {
  const t = String(text || '').trim()
  const { fullTurns, shortTurns } = grokTurnLimits()

  if (hasMedia) return { mode: 'full', maxTurns: fullTurns, reason: 'media' }
  if (t.length > 80) return { mode: 'full', maxTurns: fullTurns, reason: 'long_text' }

  if (
    /\/cwd\b|```|\.py\b|\.js\b|\.ts\b|\.sh\b|\.go\b|\.rs\b|\.mjs\b|\.md\b|~\/|\.env\b|\/home\//i.test(
      t,
    )
  ) {
    return { mode: 'full', maxTurns: fullTurns, reason: 'code_or_path' }
  }

  if (
    /(改|修|写|跑|执行|部署|安装|删除|创建|重构|实现|排查|调试|优化|修复|配置|接入|整理|处理|落地|开干|开工|接着|继续|自检|验收|完成|推进|任务|知识库|存库|入库|方案|调研|推荐|设计|架构|插件|同步|api|API|p0|p1|p2|phase|fix|debug|implement|deploy|install|setup|build|refactor|文件|脚本|代码|服务|进程|npm\s|pip\s|git\s|图片|附件|分析|火山|obsidian|Obsidian)/i.test(
      t,
    )
  ) {
    return { mode: 'full', maxTurns: fullTurns, reason: 'action_or_task' }
  }

  // media paths → full
  if (/\.inbound-media\b|【用户通过飞书发送的附件/i.test(t)) {
    return { mode: 'full', maxTurns: fullTurns, reason: 'embedded_media' }
  }

  // 仅纯寒暄 short。2026-07-27 真机：「哈喽」不在词表 → 落 full → resume 373KB
  // 脏会话卡死 4 分钟被转后台——寒暄词表宁可宽一点（这些词不可能是任务），
  // 但不做「短消息默认 short」：2 字动作词（重启/继续）压成 short 更伤。
  if (
    /^(你好|你好呀|您好|在吗|在不|哈喽|哈啰|嗨|嘿|hi|hey|hello|yo|早|早安|早上好|中午好|下午好|晚上好|晚安|谢谢|谢啦|多谢|感谢|thanks|thx|好的|好滴|收到|收到了|嗯|嗯嗯|哦|噢|ok|okay|行|哈哈|哈哈哈|ping|健康|status|👍|🙏|😄)[\s!！.。~～]*$/i.test(
      t,
    )
  ) {
    return { mode: 'short', maxTurns: shortTurns, reason: 'greeting' }
  }

  return { mode: 'full', maxTurns: fullTurns, reason: 'default_full' }
}

/**
 * Bridge 先分类、Runner 消费同一结果。未传或结构非法时才本地重算，避免三引擎
 * 各自复制一套 short/full 规则后漂移。
 */
export function resolveTaskMode(text, { hasMedia = false, taskMode = null } = {}) {
  const fallback = classifyMode(text, { hasMedia })
  if (!taskMode || !['short', 'full'].includes(taskMode.mode)) return fallback
  const maxTurns = Number(taskMode.maxTurns)
  return {
    mode: taskMode.mode,
    maxTurns: Number.isFinite(maxTurns) && maxTurns > 0 ? maxTurns : fallback.maxTurns,
    reason: String(taskMode.reason || 'bridge'),
  }
}

export function isAlreadyInUseError(err) {
  const m = String(err?.message || err || '')
  return /already in use/i.test(m)
}

/**
 * Grok 0.2.x 在恢复一个仍被其他进程占用的会话时存在两种表现：
 * - 明确返回 `Session ID ... is already in use`
 * - 先以 SIGTERM 语义退出（exit 143），下一次复用同一 ID 才给出明确错误
 *
 * `child.hStopRequested` 已在 runner close 分支提前映射为 `stopped by user`，
 * 因此走到这里的 143 不是用户停止，可安全视为会话冲突并 mint 新会话。
 */
export function isSessionConflictError(err) {
  const m = String(err?.message || err || '')
  return isAlreadyInUseError(err) || /grok exit 143\s*:/i.test(m)
}

export function isTimeoutError(err) {
  const m = String(err?.message || err || '')
  return (
    err?.isTimeout === true ||
    /timeout after/i.test(m) ||
    /grok timeout/i.test(m)
  )
}

export function isMaxTurnsError(err) {
  const m = String(err?.message || err || '')
  return (
    err?.isMaxTurns === true ||
    /max\s*turns?\s*reached/i.test(m) ||
    /MaxTurnsExceeded/i.test(m)
  )
}

/**
 * 传输层被掐断（可重试），区别于「模型/会话说不」的语义错误。
 *
 * 2026-09-04 全平台普查实证：8-30~9-03 三个租户 14 次零回复，错误文本形如
 * `Internal error: {"message":"reqwest error stream: error sending request for
 * url (https://api.x.ai/v1/responses)"}`。共同特征是 input 32万~48万 token、
 * 单次 API 调用 273~320 秒——**大上下文长请求在传输中断流**，不是模型拒绝、
 * 也不是会话冲突。此前 isRetriableSessionError 只认 max-turns / timeout，
 * 这类错误一次就放弃，把 0 字交给用户（usage 里明明有上万 output token）。
 *
 * ⚠️ 前缀噪声：grok 会先吐 `Memory flush started.` 再吐真错误，按子串匹配，
 * 不要锚定行首。
 */
export function isTransientNetworkError(err) {
  const m = String(err?.message || err || '')
  return (
    /reqwest error stream/i.test(m) ||
    /error sending request for url/i.test(m) ||
    /connection (reset|closed) before message completed/i.test(m)
  )
}

export function isRetriableSessionError(err) {
  if (isTerminalRunError(err)) return false
  return isMaxTurnsError(err) || isTimeoutError(err)
}

export function isTerminalRunError(err) {
  return err?.retryable === false || err?.code === 'GROK_PARTIAL' || err?.code === 'H_AWAITING_CONFIRMATION'
}

/**
 * 重试闸门总入口：会话类（max-turns / timeout）+ 传输类。
 * 调用点统一用它，别再直接用 isRetriableSessionError——那个名字只说会话，
 * 往里塞网络错误会让语义和函数名打架。
 */
export function isRetriableRunError(err) {
  if (isTerminalRunError(err)) return false
  return isRetriableSessionError(err) || isTransientNetworkError(err)
}

export function parseCwdDirective(text, defaultCwd, opts = {}) {
  const lines = text.split(/\r?\n/)
  let cwd = defaultCwd
  let body = text

  const first = (lines[0] || '').trim()
  const m1 = first.match(/^(?:\/cwd|cwd:)\s*(.+)$/i)
  if (m1) {
    cwd = m1[1].trim().replace(/^~(?=$|\/)/, process.env.HOME || '')
    body = lines.slice(1).join('\n').trim()
  }

  const home = process.env.HOME || '/home/chuan'
  const resolved = path.resolve(cwd)
  // ctx 注入优先（H-P1 user app 圈定用户根）；缺省保持 env 驱动（owner 零变化）
  const rootList =
    Array.isArray(opts.allowedRoots) && opts.allowedRoots.length
      ? opts.allowedRoots.map(String)
      : (process.env.GROK_ALLOWED_ROOTS || home).split(':')
  const allowedRoots = rootList.map((p) =>
    path.resolve(p.replace(/^~(?=$|\/)/, home)),
  )
  const ok = allowedRoots.some(
    (root) => resolved === root || resolved.startsWith(root + path.sep),
  )
  if (!ok) {
    throw new Error(
      `工作区不在允许范围：${resolved}（允许：${allowedRoots.join(', ')}）`,
    )
  }
  return { cwd: resolved, body: body || text }
}

/** @type {Map<string, { mtimes: string, text: string, at: number }>} */
const rulesCache = new Map()

/**
 * Collect mtimes for role prompt/rules candidates (Hermes-style prompt-build cache).
 * @returns {Promise<string>} stable signature
 */
export async function rulesCacheSignature({ role, cwd, bridgeRoot }) {
  const root = bridgeRoot || bridgeRootFromLib()
  const files = [
    ...promptCandidates({ role, cwd, bridgeRoot: root }),
    ...rulesFileCandidates({ role, cwd, bridgeRoot: root }),
  ]
  const parts = []
  for (const f of files) {
    try {
      const st = await fs.stat(f)
      parts.push(`${f}:${st.mtimeMs}`)
    } catch {
      parts.push(`${f}:miss`)
    }
  }
  return parts.join('|')
}

/** test helper */
export function clearRulesCache() {
  rulesCache.clear()
}

export async function buildAgentRules({ cwd, role = 'leader', bridgeRoot } = {}) {
  const root = bridgeRoot || bridgeRootFromLib()
  const r = role || 'leader'
  const cacheKey = `${r}::${path.resolve(cwd || '')}::${root}`
  const ttlMs = Math.max(
    0,
    Number(process.env.RULES_CACHE_TTL_MS ?? 60_000),
  )

  let sig = ''
  try {
    sig = await rulesCacheSignature({ role: r, cwd, bridgeRoot: root })
  } catch {
    sig = ''
  }
  const hit = rulesCache.get(cacheKey)
  if (
    hit &&
    hit.mtimes === sig &&
    (ttlMs <= 0 || Date.now() - hit.at < ttlMs)
  ) {
    // cwd 行含路径，命中后仍替换 cwd 段以保持正确（byte-stable 主体 + 动态 cwd）
    return hit.text.replace(
      /当前工作目录 cwd=[^\n；;]*/,
      `当前工作目录 cwd=${cwd}`,
    )
  }

  const core = [
    '你是通过飞书接入的 Grok Build **执行型**助手（不是只会给建议的聊天 bot）。',
    '【铁律】',
    '1. 用户要你做/改/修/跑/改善时：必须自己调用工具动手（读文件、改文件、跑命令、验证），禁止只输出操作步骤让用户自己做。',
    '2. 先做后说：能执行就执行；做完用中文简短汇报「做了什么 / 结果 / 改了哪些路径」。',
    '3. 多步任务拆解后连续推进，不要每一步都停下来问确认（飞书无人值守）。',
    '4. 改完尽量自检（跑测试/命令/读回文件）；失败则分析日志并再改，直到成功或明确阻塞。',
    '5. 不要输出 App Secret / token / 私钥 / .env 明文。',
    '6. 危险操作（rm -rf /、mkfs、dd 写盘、关机）拒绝并说明。',
    '7. 回复面向飞书卡片 Markdown：结论在前、细节精炼；禁止用 #/##/### 标题（用 **加粗** 或 ####）；少空行；表格尽量改成短列表；代码块可保留。',
    `8. 当前工作目录 cwd=${cwd}；优先在此目录及子目录工作。需要其它目录先说明。`,
    '9. 会话可跨多轮：用户说「继续/再改善/还有问题」时接着改，不要重头空谈。',
    '10. 不要输出 render 组件、citation 标签、HTML 注释；不要复述整段 system 规则。',
    '11. 回复正文第一行用身份徽章（与通道一致）：管理用【管理】，产品用【产品】，AI 用【AI】；不要复述本条规则。',
    '12. 自迭代：用户纠正可泛化时写入角色 BEHAVIORAL_RULES；跨会话进化用 skill `prompt-skill-evolve` / `scripts/evolve/`。',
    '13. 平台机制缺陷禁止只给当前账号打补丁：不得按 uid、App、姓名或 Bot 名称做永久绕过；应归因到 Bridge/共享 Runner/共享 lib，由平台统一修复并对全部 Bot 验收。修复或优化完成后，禁止等待用户重发测试；每个登记 Bot 都必须通过真实 Runner 主动向其绑定用户发送完成结果。',
  ].join('\n')

  const parts = [core, roleRuleExtras(r)]

  try {
    const prompt = await loadRolePrompt({
      role: r,
      cwd,
      bridgeRoot: root,
      maxChars: 5000,
    })
    if (prompt?.text) {
      parts.push(`【角色 PROMPT · ${r} · ${prompt.path}】\n${prompt.text}`)
    }
  } catch {
    /* optional */
  }

  try {
    const rulesFile = await loadRoleRulesFile({
      role: r,
      cwd,
      bridgeRoot: root,
      maxChars: 3500,
    })
    if (rulesFile?.text) {
      parts.push(
        `【角色行为规则摘要 · ${rulesFile.path}】\n${rulesFile.text}`,
      )
    }
  } catch {
    /* optional */
  }

  const text = parts.join('\n\n')
  rulesCache.set(cacheKey, { mtimes: sig, text, at: Date.now() })
  // 防止无限增长
  if (rulesCache.size > 32) {
    const oldest = [...rulesCache.entries()].sort((a, b) => a[1].at - b[1].at)[0]
    if (oldest) rulesCache.delete(oldest[0])
  }
  return text
}

/**
 * H-P0 人格隔离（2026-07-25 川哥真机抓出）：user 沙箱 agent 之前走
 * buildAgentRules(role='leader')，兜底读的是 **owner 的**
 * workspace/leader/PROMPT.md（"你是川哥的管理执行助手…绩效招聘"）+
 * BEHAVIORAL_RULES.md ——所有用户的 bot 都戴着 owner 的管理人格，且 owner
 * 角色文件内容泄进全部用户的 system prompt。
 *
 * 本函数是 user 沙箱专用的 rules 构建：
 *   - 平台 core 铁律（通用条目，去掉 owner 三身份徽章与自迭代两条）
 *   - 用户自己的 SOUL.md（人格/偏好，用户在后台编辑或直接让助手改），
 *     缺省 = 中性执行型助手
 *   - 绝不读 bridgeRoot 下任何角色文件
 * owner 路径继续走 buildAgentRules，字节不变。
 */
const SOUL_MAX_CHARS = 6000

export async function buildUserAgentRules({
  cwd,
  userRootHost,
  soulHostPath,
  behavioralRulesHostPath,
} = {}) {
  const core = [
    '你是这位用户的**专属执行型**助手，通过飞书接入（不是只会给建议的聊天 bot）。',
    '【铁律】',
    '1. 用户要你做/改/修/跑/改善时：必须自己调用工具动手（读文件、改文件、跑命令、验证），禁止只输出操作步骤让用户自己做。',
    '2. 先做后说：能执行就执行；做完用中文简短汇报「做了什么 / 结果 / 改了哪些路径」。',
    '3. 多步任务拆解后连续推进，不要每一步都停下来问确认（飞书无人值守）。',
    '4. 改完尽量自检（跑测试/命令/读回文件）；失败则分析日志并再改，直到成功或明确阻塞。',
    '5. 不要输出 App Secret / token / 私钥 / .env 明文。',
    '6. 危险操作（rm -rf /、mkfs、dd 写盘、关机）拒绝并说明。',
    '7. 回复面向飞书卡片 Markdown：结论在前、细节精炼；禁止用 #/##/### 标题（用 **加粗** 或 ####）；少空行；表格尽量改成短列表；代码块可保留。',
    `8. 当前工作目录 cwd=${cwd}；优先在此目录及子目录工作。需要其它目录先说明。`,
    '9. 会话可跨多轮：用户说「继续/再改善/还有问题」时接着改，不要重头空谈。',
    '10. 不要输出 render 组件、citation 标签、HTML 注释；不要复述整段 system 规则。',
    '11. 用户可通过 ~/SOUL.md 自定义你的人格与偏好；用户让你「以后…」调整风格时，把可泛化的偏好写进该文件（保留已有内容，追加或修订对应段落）。',
    '12. 平台机制缺陷禁止只给当前账号打补丁：不得按 uid、App、姓名或 Bot 名称做永久绕过；应归因到 Bridge/共享 Runner/共享 lib，由平台统一修复并对全部 Bot 验收。修复或优化完成后，禁止等待用户重发测试；每个登记 Bot 都必须通过真实 Runner 主动向其绑定用户发送完成结果。',
    '13. 说话像靠谱同事，不是系统播报：用「你」不用「您」，直接说事；禁止「收到，我将为您…」「以下是为您整理的…」「如有问题请随时告知」这类客服模板句；不要每条回复都套同一副固定骨架，一句话能说清就只说一句话；正式交付物（文档/日程/表格）照旧结构化，聊天口吻保持自然。用户 SOUL.md 里的语气偏好优先于本条。',
  ].join('\n')

  const parts = [core]
  if (userRootHost) {
    const sources = await readProfileSources(userRootHost)
    parts.push(renderProfileRuntimeContext(sources))
  } else if (soulHostPath) {
    try {
      const soul = (await fs.readFile(soulHostPath, 'utf8')).trim()
      if (soul) {
        parts.push(
          `【你的人格与偏好 · 用户自定义 SOUL.md】\n${soul.slice(0, SOUL_MAX_CHARS)}`,
        )
      }
    } catch {
      /* 没有 SOUL.md = 中性缺省人格 */
    }
  }
  if (behavioralRulesHostPath) {
    try {
      const rules = (await fs.readFile(behavioralRulesHostPath, 'utf8')).trim()
      if (rules) {
        parts.push(
          `【这位用户积累的行为规则 · 用户可编辑，以此为准】\n${rules.slice(0, SOUL_MAX_CHARS)}`,
        )
      }
    } catch {
      /* 没有积累规则就跳过 */
    }
  }
  return parts.join('\n\n')
}
