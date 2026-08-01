/**
 * 记忆播种与历史回填（H-P6，2026-07-26）。
 *
 * 川哥反馈：用户后台的「项目记忆 / 全局记忆」是空的，而且是英文的。
 * 实测根因（不是猜的）：这两个文件由引擎的记忆系统首次运行时脚手架出来，内容是
 * 一段英文模板（"This file is automatically managed by Grok's memory system"），
 * 真正的内容要等它自己的巩固（dream consolidation）才写入 —— 而巩固迟迟没产出，
 * 于是用户看到的永远是英文空壳。同目录下 `preferences/*.md` 却有真实中文条目，
 * 说明**捕获管线是通的，只是没落到这两个文件**。
 *
 * 本模块做两件事，都**幂等**：
 *   1. 播种：把英文空壳换成中文骨架（含用户基础信息），并说明这文件是干嘛的。
 *      对外文案一律称「助手」，不出现引擎名 —— 用户选的是 Grok 还是 Kimi 是
 *      订阅层面的事，记忆内容里提具体引擎只会让人困惑。
 *   2. 回填：把既往聊天里值得长期记住的点提炼进项目记忆，让用户一进来就不是空的。
 *
 * 安全边界：只读该用户自己的目录；回填走的是本用户记忆实例已配置的同一个 LLM
 * 代理（与巩固用的是同一条链路），不引入新的数据出口。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { mcpCall, MEMORY_WORKSPACE, MEMORY_PROJECT } from './memory-sync.mjs'
import { GLOBAL_PROJECT } from './memory-health.mjs'

const MEMORY_ROOT = process.env.H_MEMORY_ROOT || '/srv/h-platform/memory'
const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const LLM_URL = process.env.H_MEMORY_LLM_URL || 'http://127.0.0.1:18241/v1'
const LLM_MODEL = process.env.H_MEMORY_LLM_MODEL || 'proxy'
/** 播种完成标记：写进 frontmatter，避免重复播种覆盖用户自己写的东西。 */
const SEED_FLAG = 'h_seeded'

/**
 * 判断这份记忆文件是不是「还没有真内容」。
 *
 * 判据只认两种：完全空 / 仍是引擎的英文脚手架。**只要有一行用户或助手写的
 * 中文或实质内容就不动它** —— 播种覆盖真实记忆是不可接受的。
 */
export function looksUnseeded(text) {
  const s = String(text || '').trim()
  if (!s) return true
  if (s.includes(`${SEED_FLAG}: true`)) return false // 已播种过
  // 去掉 frontmatter、标题、引用说明、HTML 注释、空行后还剩什么
  const body = s
    .replace(/^---[\s\S]*?---\n?/, '')
    .replace(/^#.*$/gm, '')
    .replace(/^>.*$/gm, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^##\s*Preferences\s*$/gim, '')
    .trim()
  return body.length === 0
}

function frontmatter() {
  return `---\ntier: semantic\n${SEED_FLAG}: true\n---\n`
}

/** 全局记忆骨架：跨项目通用的长期信息。 */
export function buildGlobalSeed({ name = '', org = '' } = {}) {
  const who = [name && `- 称呼：${name}`, org && `- 部门：${org}`].filter(Boolean).join('\n')
  return `${frontmatter()}# 全局记忆

> 这里放**不论做什么任务都该知道**的长期信息。助手每次对话都会读到本文件。
> 你可以直接在这里编辑；助手在对话中学到新的长期信息，也会自动补写到这里。

## 关于我

${who || '- （还没有记录。可以补上你的称呼、所在部门等基础信息）'}

## 我的偏好

<!-- 例：回复先给结论再给理由；不要长篇铺垫；代码优先给可直接运行的完整片段 -->

## 长期约定

<!-- 例：涉及线上变更前必须先告诉我影响面；周末不要推送非紧急提醒 -->

## 常用信息

<!-- 例：常用的项目地址、账号别名、固定的汇报对象 -->
`
}

/** 项目记忆骨架：只在当前工作区生效。 */
export function buildProjectSeed({ name = '' } = {}) {
  return `${frontmatter()}# 项目记忆

> 这里放**只跟当前工作区有关**的信息：这个项目的背景、已经定下来的事、约定俗成的做法。
> 换到别的工作区就读不到了；要跨项目通用请写到「全局记忆」。

## 项目背景

<!-- 这个项目是做什么的、当前阶段、谁在参与 -->

## 已定事项

<!-- 已经拍板的决定，以及为什么这么定（写清理由，以后才不会反复讨论） -->

## 约定与规范

<!-- 命名、目录、流程上的固定做法 -->

## 待办与未决

<!-- 悬而未决的问题，下次继续时从这里接上 -->
${name ? `\n<!-- 由助手为 ${name} 初始化 -->\n` : ''}`
}

/** 找到该用户 wiki 下的两份 MEMORY.md（全局 + 各工作区）。 */
export async function findMemoryFiles(uid) {
  const wikiRoot = path.join(MEMORY_ROOT, uid, 'wiki')
  const out = { global: [], project: [] }
  async function walk(dir, depth = 0) {
    if (depth > 6) return
    let items = []
    try {
      items = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const it of items) {
      if (it.name.startsWith('.')) continue
      const full = path.join(dir, it.name)
      if (it.isDirectory()) {
        await walk(full, depth + 1)
      } else if (it.name === 'MEMORY.md') {
        const rel = path.relative(wikiRoot, full).split(path.sep).join('/')
        if (/\/workspace-[^/]+\/MEMORY\.md$/.test(rel)) out.project.push(full)
        else if (/\/grok\/MEMORY\.md$/.test(rel)) out.global.push(full)
      }
    }
  }
  await walk(wikiRoot)
  return out
}

/** 读该用户近期聊天历史的**用户发言**（助手回复不进记忆，避免自我强化）。 */
export async function readHistory(uid, { maxChars = 6000 } = {}) {
  const dir = path.join(USERS_ROOT, uid, 'workspace', '.chat-history')
  let files = []
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith('.jsonl'))
  } catch {
    return ''
  }
  const lines = []
  for (const f of files) {
    let raw = ''
    try {
      raw = await fs.readFile(path.join(dir, f), 'utf8')
    } catch {
      continue
    }
    for (const l of raw.split('\n')) {
      if (!l.trim()) continue
      try {
        const o = JSON.parse(l)
        // 只取用户说的话：助手回复里全是它自己的措辞，回填进记忆会形成
        // 自我强化循环（同 [[feedback_agent_persona_history_self_reinforcement]]）
        if (o.role === 'user' && o.text) lines.push({ at: o.at || '', text: String(o.text) })
      } catch {
        /* 坏行跳过 */
      }
    }
  }
  lines.sort((a, b) => String(a.at).localeCompare(String(b.at)))
  let acc = ''
  for (const l of lines) {
    const one = `- ${l.text.replace(/\s+/g, ' ').slice(0, 300)}\n`
    if (acc.length + one.length > maxChars) break
    acc += one
  }
  return acc
}

const BACKFILL_PROMPT = `下面是用户与助手的历史对话中**用户说过的话**。请从中提炼出值得长期记住的信息，写成中文 Markdown。

只提炼这四类，且必须是对话里**明确出现过**的内容：
1. 用户的偏好与工作习惯
2. 已经定下来的事情及其理由
3. 正在推进的项目背景
4. 悬而未决、下次要接着做的事

严格要求：
- **不要编造**。没有的类别直接省略该小节，不要写"暂无"。
- 不要记录一次性的临时问答（如"你是什么模型"）。
- 不要提及任何具体的模型名或引擎名。
- 每条一行，直述事实，不要加"用户说"这类前缀。
- 总长度不超过 600 字。若确实没有任何值得长期记住的内容，只输出：无

用户发言：
`

/** 调本用户记忆实例已配置的 LLM 代理做提炼。失败返回 ''（回填是可选增强）。 */
async function extractMemories(historyText, { log = () => {} } = {}) {
  if (!historyText.trim()) return ''
  try {
    const res = await fetch(`${LLM_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [{ role: 'user', content: BACKFILL_PROMPT + historyText }],
        max_tokens: 900,
        temperature: 0.2,
      }),
      signal: AbortSignal.timeout(60_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    const text = String(data?.choices?.[0]?.message?.content || '').trim()
    if (!text || text === '无') return ''
    return text
  } catch (err) {
    log('memory backfill llm fail', String(err.message || err).slice(0, 140))
    return ''
  }
}

/**
 * ②（2026-07-27）非 grok 引擎的 wiki 记忆脚手架。
 *
 * findMemoryFiles 找的 `/grok/MEMORY.md`、`/workspace-<x>/MEMORY.md` 对 grok
 * 用户由原生记忆同步管线（memory-sync 的 MCP 写页）自然长出来；kimi/omp
 * 用户没有这条腿——不建的话**播种与网关捕获都会 no-target 静默空转**
 *（尉鸿轩真机实测：mirror pages 恒 0，capture skipped=no-target）。
 *
 * 做法：经该用户实例的 MCP `memory_write_page` 建两页**完整中文骨架**
 *（带 h_seeded 标记）。为什么不建空壳再让 ensureMemorySeed 填：
 * ai-memory 只对**新建页**自动嵌入向量，重写页的向量滞留旧行（memory-sync
 * 已实锤的坑）——一步写完最终内容，向量一次到位。
 *
 * 路径段 `grok` 是历史布局名，三引擎共用同一布局：改名会破 findMemoryFiles
 * 与镜像映射的既有约定，且对用户不可见（界面只显示标题）。
 * 幂等：wiki 里已有任一记忆文件就不再建。
 */
export async function ensureMemoryScaffold(uid, mem, { name = '', org = '', log = () => {} } = {}) {
  if (!mem?.port || !mem?.token) return false
  const files = await findMemoryFiles(uid)
  if (files.global.length || files.project.length) return false
  // 服务端写页时自己会加 frontmatter（tier 走参数）——骨架里自带的那层要剥掉，
  // 否则用户后台看到双 frontmatter（真机实锤）。h_seeded 标记随之丢失没关系：
  // 幂等主闸是「文件已存在就不建」，且骨架含实质内容，looksUnseeded 也不会误判。
  const stripFm = (s) => s.replace(/^---[\s\S]*?---\n/, '')
  const write = (wikiPath, body) =>
    mcpCall(mem, 'memory_write_page', {
      path: wikiPath,
      body: stripFm(body),
      tier: 'semantic',
      workspace: MEMORY_WORKSPACE,
      project: MEMORY_PROJECT,
    })
  await write('grok/MEMORY.md', buildGlobalSeed({ name, org }))
  await write('grok/workspace-main/MEMORY.md', buildProjectSeed({ name }))
  log('memory scaffold created', uid, 'global+project')
  return true
}

/**
 * 确保 `_global` 项目存在（幂等，进程内缓存）。
 *
 * 为什么必须预建：检索姿势是 scopes 双对象（main + _global，见 memory-routing
 * 的 SCOPE_BLOCK）——而 ai-memory 对 scopes 里**不存在**的 project 直接
 * RPC 报错（`project '_global' not found`），不是跳过。没写过常驻偏好的用户
 * 没有 _global，bot 一检索就撞错。2026-08-01 巡检当场抓到：9/10 租户全红。
 * 建法用 write_page scope:"global" 写一页说明（project 不存在会自动建，实测）；
 * 说明页本身就是给用户看的（后台列表可见），不算污染。
 *
 * @returns {Promise<{ok:boolean, created?:boolean, reason?:string}>}
 */
const globalScopeReady = new Set()
export async function ensureGlobalScope(uid, mem, { log = () => {} } = {}) {
  if (!mem?.port || !mem?.token) return { ok: false, reason: 'no instance' }
  if (globalScopeReady.has(uid)) return { ok: true }
  try {
    await mcpCall(mem, 'memory_status', { workspace: MEMORY_WORKSPACE, project: GLOBAL_PROJECT })
    globalScopeReady.add(uid)
    return { ok: true }
  } catch (err) {
    // 只有「project 不存在」才走建；服务不可达等其他失败不能乱写
    if (!/not found/i.test(String(err?.message || err))) {
      return { ok: false, reason: String(err?.message || err).slice(0, 80) }
    }
  }
  try {
    await mcpCall(mem, 'memory_write_page', {
      path: 'preferences/README.md',
      title: '常驻个人偏好',
      body:
        '# 常驻个人偏好\n\n' +
        '这里存放你的长期个人偏好：作息、固定习惯、长期约束。\n' +
        '对助手说「记住：我晚上 10 点后不接会议」这类话，它会记到这里，' +
        '并在所有任务里生效。',
      scope: 'global',
    })
    globalScopeReady.add(uid)
    log('memory global scope created', uid)
    return { ok: true, created: true }
  } catch (err) {
    return { ok: false, reason: String(err?.message || err).slice(0, 80) }
  }
}

/**
 * 播种 + 回填，幂等。已有真实内容的文件一概不动。
 *
 * @returns {Promise<{seeded:string[], backfilled:boolean}>}
 */
export async function ensureMemorySeed(uid, { name = '', org = '', log = () => {} } = {}) {
  const files = await findMemoryFiles(uid)
  const seeded = []

  for (const f of files.global) {
    const cur = await fs.readFile(f, 'utf8').catch(() => '')
    if (!looksUnseeded(cur)) continue
    await fs.writeFile(f, buildGlobalSeed({ name, org }), 'utf8')
    seeded.push(f)
  }

  let backfilled = false
  for (const f of files.project) {
    const cur = await fs.readFile(f, 'utf8').catch(() => '')
    if (!looksUnseeded(cur)) continue
    let body = buildProjectSeed({ name })
    // 只在**首次播种**时回填：之后用户可能自己删过内容，别一遍遍塞回去
    const hist = await readHistory(uid)
    const extracted = await extractMemories(hist, { log })
    if (extracted) {
      body += `\n## 从既往对话整理\n\n${extracted}\n`
      backfilled = true
    }
    await fs.writeFile(f, body, 'utf8')
    seeded.push(f)
  }

  if (seeded.length) {
    log('memory seeded', uid, `files=${seeded.length}`, backfilled ? 'with-backfill' : 'scaffold-only')
  }
  return { seeded, backfilled }
}
