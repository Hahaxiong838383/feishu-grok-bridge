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
 * ## 边界（必须如实说，界面上也要写）
 *
 * grok 是**闭源二进制**，我们**拿不到它真正发给模型的 prompt**。
 * 本报告只如实记录**我们这一侧喂进去了什么**：哪些文件、各多少字符、
 * 托管块在不在、skills 目录里实际有什么、MCP 配没配上。
 * 它能覆盖绝大多数「规则没生效」类问题，但**不等于模型实际收到的内容**。
 * 任何把它当作「模型看到的东西」的读法都是错的。
 *
 * ## 只报实测值
 *
 * 每一项都来自**真实读文件 / 真实执行**，不从配置或代码推断：
 * 版本号来自 `grok --version` 的输出，字符数来自 readFile().length，
 * skills 来自 readdir，向量覆盖率来自 sqlite。读不到就报 null 并说明原因，
 * **不用默认值冒充**（「不知道」和「没有」在排障时是两回事）。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { MANAGED_MARKERS, PROFILE_FILES } from './profile-files.mjs'
import { buildTaskTrace } from './task-trace.mjs'
import { readUserFriction, summarizeFriction } from './user-friction.mjs'

const execFileAsync = promisify(execFile)

const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
const SHARED_ROOT = process.env.H_SHARED_ROOT || '/srv/h-platform/shared'
const ORGS_ROOT = process.env.H_ORGS_ROOT || '/srv/h-platform/orgs'
const GROK_BIN = process.env.GROK_BIN || path.join(process.env.HOME || '/home/chuan', '.grok/bin/grok')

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
function splitManaged(text) {
  if (text == null) return null
  const blocks = {}
  let managedChars = 0
  // MANAGED_MARKERS 是 [起, 止] 对的数组（与 profile-files 的 reset 保护同一份）
  for (const [begin, end] of MANAGED_MARKERS) {
    const i = text.indexOf(begin)
    const j = text.indexOf(end)
    const name = /<!--\s*([a-z0-9-]+)/i.exec(begin)?.[1] || begin
    const present = i >= 0 && j > i
    blocks[name] = present
    if (present) managedChars += j + end.length - i
  }
  return { total: text.length, managedChars, userChars: Math.max(0, text.length - managedChars), blocks }
}

/** 引擎真实版本（执行 --version 拿，不从配置推）。 */
async function engineVersion() {
  try {
    const { stdout } = await execFileAsync(GROK_BIN, ['--version'], { timeout: 15_000 })
    return String(stdout).trim().split('\n')[0].slice(0, 80)
  } catch (err) {
    return null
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
 * 生成该用户的上下文装配实况。
 * @param {string} uid
 * @param {{org?: string, root?: string}} [meta] root = bridge 根目录（摩擦记录落在那儿）
 */
export async function buildContextReport(uid, meta = {}) {
  const userRoot = path.join(USERS_ROOT, uid)
  const grokHome = path.join(userRoot, '.grok')

  // ── 1. 经 --rules 进 system prompt 的那份 ──────────────────────
  const soul = await readOrNull(path.join(userRoot, 'SOUL.md'))

  // ── 2. 以 <system-reminder> 注入对话首部的那些 ─────────────────
  const agentsGlobalRaw = await readOrNull(path.join(grokHome, 'AGENTS.md'))
  const agentsWsRaw = await readOrNull(path.join(userRoot, 'workspace', 'AGENTS.md'))
  const rulesRaw = await readOrNull(path.join(userRoot, 'workspace', 'BEHAVIORAL_RULES.md'))

  // ── 3. skills 三层：真读目录，不看配置声明 ─────────────────────
  const l2 = await listSkillDir(path.join(grokHome, 'skills'))
  const l0 = await listSkillDir(path.join(SHARED_ROOT, 'skills'))
  const l1 = meta.org ? await listSkillDir(path.join(ORGS_ROOT, meta.org, 'skills')) : null
  // 同名遮蔽：L2 压过 L0/L1。**理由不是「paths 里排第一」**——grok 源码显示
  // config.paths 的优先级低于 `~/.grok/skills`（User 档），而 L2 目录正是它。
  // 结论对但成因与 sandbox.mjs 原注释写的不同，这里记下真实成因。
  const l2Names = new Set((l2 || []).map((s) => s.name))
  const shadowed = [...(l0 || []), ...(l1 || [])].filter((s) => l2Names.has(s.name)).map((s) => s.name)

  // ── 4. 记忆通道 ───────────────────────────────────────────────
  const grokCfg = await readOrNull(path.join(grokHome, 'config.toml'))
  const mcpConfigured = grokCfg ? grokCfg.includes('[mcp_servers.ai-memory]') : null
  const memoryEnabled = grokCfg ? /\[memory\][^[]*?\benabled\s*=\s*true/s.test(grokCfg) : null
  const mem = await memoryStats(uid)

  return {
    uid,
    generatedAt: new Date().toISOString(),
    // 界面必须原样显示这句：本报告是「我们喂了什么」，不是「模型收到了什么」
    scopeNote:
      'grok 是闭源二进制，拿不到它真正发给模型的 prompt。以下是执行机这一侧实测到的投喂内容。',
    engine: { bin: GROK_BIN, version: await engineVersion() },
    systemPrompt: {
      via: '--rules',
      soulExists: soul != null,
      soulChars: soul?.length ?? null,
    },
    conversationHead: {
      via: '<system-reminder> 合成 user 消息（不进 system prompt）',
      agentsGlobal: splitManaged(agentsGlobalRaw),
      agentsWorkspace: agentsWsRaw == null ? null : { total: agentsWsRaw.length },
      behavioralRules: rulesRaw == null ? null : { total: rulesRaw.length },
    },
    skills: {
      l2: l2, // null = 目录不存在
      l0: l0,
      l1: l1,
      shadowedByL2: shadowed,
    },
    memory: {
      mcpConfigured,
      memoryEnabled,
      vectors: mem,
    },
    // A 档：最近几次任务怎么跑的（只读自 grok 自己的日志，白名单取字段）
    trace: await buildTaskTrace(uid, { maxTasks: 8 }),
    // 更长时段的成败统计。与 trace 的分工：trace 是「最近几次的细节」，
    // 这里是「两周的趋势」——「昨天开始一直超时」只有后者看得出来。
    // **不含任何正文**（见 user-friction.mjs），拿不到 root 就不出这一节。
    friction: meta.root
      ? summarizeFriction(await readUserFriction(meta.root, uid, { days: 14 }))
      : null,
    profileFilesRegistered: PROFILE_FILES.map((f) => f.key),
  }
}
