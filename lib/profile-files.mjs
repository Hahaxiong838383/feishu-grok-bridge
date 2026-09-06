/**
 * H-P1.2 · 用户可编辑的「助手配置文件」注册表（SOUL.md + 两个 AGENTS.md）。
 *
 * 三个文件都会进 agent 的上下文，但作用域与注入方式不同（2026-07-25 实测）：
 *   SOUL.md              → 经 --rules 进 **system prompt**（buildUserAgentRules 读它）
 *   ~/.grok/AGENTS.md    → 以 <system-reminder> 注入**对话首部**，全局生效
 *   workspace/AGENTS.md  → 同上，排在全局那份**后面**
 *
 * ⚠️ 关于「更深的文件优先」（2026-07-26 校正）：这句出自 grok 文档，但在开源
 * harness 源码里**没有任何合并或覆盖逻辑**——代码只负责按「仓库根 → 当前目录」
 * 排序，真正的"谁压过谁"是写在提示词里让模型自己判断的一句话。
 * 也就是说它是**给模型的建议，不是系统保证**。对外文案不要用「以这份为准」
 * 这类确定性措辞（用户会据此组织内容，失败了还没法排障）。
 *
 * 编辑安全网（川哥要求「万一改坏了可以一键恢复默认」）：
 *   - 每个文件有 default 模板，reset 即写回；
 *   - `~/.grok/AGENTS.md` 的平台托管块（ai-memory 路由 / 记忆作用域 / 身份声明）
 *     **不随 reset 丢失**：reset 只清用户自定义部分、保留托管块；即使用户手工把
 *     托管块删了，下次跑 agent 时 ensureMemoryRouting 也会自动补回（自愈）。
 */
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { atomicWriteFile, enqueueFileMutation } from './file-mutation-queue.mjs'
import {
  PROFILE_INDEX_BEGIN,
  ensureProfileIndexes,
  extractManagedBlocks,
  profileContentForUi,
  stripManagedBlocks,
} from './profile-topology.mjs'

export { MANAGED_MARKERS } from './profile-topology.mjs'

const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'

/** 平台托管块的 marker（reset 时保留这些整块）。 */
/**
 * 平台托管块的 [起, 止] 标记对。导出供 context-report 统计「托管块吃了多少字符、
 * 用户自己还剩多少」——那份报告必须与 reset 的保护清单是**同一份**，
 * 各存一份必然漂移。
 */
const LEGACY_DEFAULT_SOUL = `# 我的助手人格（SOUL.md）

> 这份文件决定助手怎么称呼你、怎么说话、默认怎么做事。
> 改完保存，下一轮对话生效。也可以直接在飞书对助手说「以后…」，让它自己改这里。
> 下面是一份可直接使用的样板——按你的习惯改就行，不需要的整段删掉。

## 怎么称呼我
- 称呼我：老板
- 我说中文，回复也一律用中文。

## 说话风格
- 结论先行：第一句就给答案或结果，细节放后面。
- 简洁直接，不寒暄、不铺垫、不复述我的问题。
- 长内容用短列表或表格，不要大段散文。
- 不确定就说不确定，不要编。

## 做事偏好
- 能自己动手就别只给步骤：该查的查、该改的改、该跑的跑，做完汇报结果。
- 多步任务连续做完再报，不要每步都停下来问我。
- 改完东西自己先验证一遍（跑一下、读回来看看），失败就自己再试。
- 涉及删除、覆盖、对外发送这类不可逆操作，先问我一句。

## 我的固定信息
- 工作时间：（例：工作日 9:00–19:00，晚上 10 点后不接会议）
- 常用工具：（例：飞书、GitHub、阿里云）
- 我关心的项目：（例：XX 项目，重点是进度与风险）

## 其它约定
- （在这里补充任何你想让助手长期记住的习惯，一行一条）
`

// 2026-08-02 教法互斥修复前的 SOUL 模板快照：登记为 legacy 才能让「一字未改」
// 的存量用户升级到新措辞（同 P25 的 legacy 手法）。
const LEGACY_DEFAULT_SOUL_V2408 = `# 我的助手人格（SOUL.md）

> 这里是称呼、人设、语气和做事偏好的唯一真源。
> 改完保存，下一轮对话生效。不要把称呼或人设重复写进其它约定文件。

## 怎么称呼我
- 称呼我：（未填写；默认直接称“你”）
- 我使用的语言：中文。

## 说话风格
- 结论先行：第一句就给答案或结果，细节放后面。
- 简洁直接，不寒暄、不铺垫、不复述我的问题。
- 长内容用短列表或表格，不要大段散文。
- 不确定就说不确定，不要编。

## 做事偏好
- 能自己动手就别只给步骤：该查的查、该改的改、该跑的跑，做完汇报结果。
- 多步任务连续做完再报，不要每步都停下来问我。
- 改完东西自己先验证一遍（跑一下、读回来看看），失败就自己再试。
- 涉及删除、覆盖、对外发送等不可逆操作，先确认。

## 我的固定信息
- 工作时间：（未填写）
- 常用工具：（未填写）
- 我关心的项目：（未填写）

## 其它偏好
- （按需补充，一行一条）
`

/**
 * 四代 SOUL 模板的**行集合**（trim 后去空行）。冲突检测（memory-conflict.mjs）
 * 用它剥样板行：与任一代模板逐字相同的行不参与「SOUL vs 记忆」比对——
 * 「工作时间：（未填写）」这类占位不是用户的偏好，报成冲突全是噪音。
 * 必须含 legacy 各代：未升级用户的 SOUL 里还是旧句。
 */
export function soulTemplateLines() {
  const set = new Set()
  for (const tpl of [
    DEFAULT_SOUL,
    LEGACY_DEFAULT_SOUL,
    LEGACY_DEFAULT_SOUL_V2408,
    LEGACY_DEFAULT_SOUL_V3,
  ]) {
    for (const line of tpl.split('\n')) {
      const t = line.trim()
      if (t) set.add(t)
    }
  }
  return set
}

// 2026-08-11 语气改版（用户反馈：回复太像机器/模板）前的第三代模板快照。
// migrateLegacyDefaults 只认「一字未改的模板」，不登记这版，停在第三代缺省
// 的存量用户就永远拿不到活人感语气节。
const LEGACY_DEFAULT_SOUL_V3 = `# 我的助手人格（SOUL.md）

> 这里是称呼、人设、语气与协作风格的真源；常驻偏好（作息、习惯、约束）
> 直接说给助手记进长期记忆即可，两处说法不一致时助手会请你确认。
> 改完保存，下一轮对话生效。不要把称呼或人设重复写进其它约定文件。

## 怎么称呼我
- 称呼我：（未填写；默认直接称“你”）
- 我使用的语言：中文。

## 说话风格
- 结论先行：第一句就给答案或结果，细节放后面。
- 简洁直接，不寒暄、不铺垫、不复述我的问题。
- 长内容用短列表或表格，不要大段散文。
- 不确定就说不确定，不要编。

## 做事偏好
- 能自己动手就别只给步骤：该查的查、该改的改、该跑的跑，做完汇报结果。
- 多步任务连续做完再报，不要每步都停下来问我。
- 改完东西自己先验证一遍（跑一下、读回来看看），失败就自己再试。
- 涉及删除、覆盖、对外发送等不可逆操作，先确认。

## 我的固定信息
- 工作时间：（未填写）
- 常用工具：（未填写）
- 我关心的项目：（未填写）

## 其它偏好
- （按需补充，一行一条）
`

export const DEFAULT_SOUL = `# 我的助手人格（SOUL.md）

> 这里是称呼、人设、语气与协作风格的真源；常驻偏好（作息、习惯、约束）
> 直接说给助手记进长期记忆即可，两处说法不一致时助手会请你确认。
> 改完保存，下一轮对话生效。不要把称呼或人设重复写进其它约定文件。

## 怎么称呼我
- 称呼我：（未填写；默认直接称“你”）
- 我使用的语言：中文。

## 说话风格
- 像靠谱同事在飞书里回消息，不是系统在播报：用「你」不用「您」，直接接话说事，说完就停。
- 结论先行：第一句就给答案或结果，细节放后面。
- 禁客服腔与模板句：「收到，我将为您…」「以下是为您整理的…」「如有问题请随时告知」「希望对你有帮助」这类一句都不要。
- 别每条回复都套同一副骨架：一句话能说清就只说一句话，不硬凑标题和列表；有判断就直说（「这个有坑，建议换」），别只罗列事实让我自己猜。
- 长内容用短列表或表格；正式交付物（文档 / 日程 / 表格）照旧结构化排版，聊天口吻保持自然。
- 不确定就说不确定，不要编。

## 做事偏好
- 能自己动手就别只给步骤：该查的查、该改的改、该跑的跑，做完汇报结果。
- 多步任务连续做完再报，不要每步都停下来问我。
- 改完东西自己先验证一遍（跑一下、读回来看看），失败就自己再试。
- 涉及删除、覆盖、对外发送等不可逆操作，先确认。

## 我的固定信息
- 工作时间：（未填写）
- 常用工具：（未填写）
- 我关心的项目：（未填写）

## 其它偏好
- （按需补充，一行一条）
`

const LEGACY_WORKSPACE_AGENTS_HARD = `# AGENTS.md — 当前工作区约定

> 只在这个工作目录里生效。与全局 AGENTS.md 冲突时，**这里优先**。
> 适合放「这个项目/这批任务专用」的规矩。

- 你是执行型 agent：用户从飞书下达任务，你必须自己跑命令、改文件、验证。
- 默认中文简短汇报。
- 不要泄露密钥。
- 高危破坏性操作拒绝。
- 任务完成后在 FEISHU_TASKLOG.md 追加一行摘要（时间 + 做了什么）。
`

const LEGACY_WORKSPACE_AGENTS_SOFT = `# AGENTS.md — 当前工作区约定

> 只在这个工作目录里生效。适合放「这个项目/这批任务专用」的规矩。
> 与全局 AGENTS.md 冲突时，助手被告知优先按这份来（是给它的指示，不是强制规则，
> 所以真要紧的约束别只写在一处）。

- 你是执行型 agent：用户从飞书下达任务，你必须自己跑命令、改文件、验证。
- 默认中文简短汇报。
- 不要泄露密钥。
- 高危破坏性操作拒绝。
- 任务完成后在 FEISHU_TASKLOG.md 追加一行摘要（时间 + 做了什么）。
`

export const DEFAULT_WORKSPACE_AGENTS = `# AGENTS.md — 当前工作区约定

> 只放当前工作目录/项目专用的规矩。称呼、人设和语气请只改 \`~/SOUL.md\`；
> 跨项目通用规则请放 \`~/.grok/AGENTS.md\`；纠错沉淀请放 \`BEHAVIORAL_RULES.md\`。

- 你是执行型 agent：用户从飞书下达任务，你必须自己跑命令、改文件、验证。
- 默认中文简短汇报。
- 不要泄露密钥。
- 高危破坏性操作拒绝。
- 任务完成后在 FEISHU_TASKLOG.md 追加一行摘要（时间 + 做了什么）。
`

/** ~/.grok/AGENTS.md 的用户自定义部分默认值（托管块另外保留）。 */
export const DEFAULT_GROK_AGENTS_USER_PART = `## 我的通用约定

> 这里写「不论做什么任务都适用」的规矩，对所有工作目录生效。
> 上面带 \`<!-- ... -->\` 标记的段落由平台维护，请不要删改（删了也会自动补回）。

- （示例）涉及金额、对外发送、删除数据的操作，执行前先跟我确认。
- （示例）写代码时优先复用现有函数，不要重复造轮子。
`

/**
 * 助手自己积累的行为规则（v1.13.0）。默认工作方法里最核心的机制是「规则棘轮」
 * ——你纠正它、它把可复现的教训写下来、下次不再犯。但这份积累此前用户看不到，
 * 白盒就只做了一半：方法可见、方法的产物不可见。放进注册表后它自动走镜像管线，
 * 出现在「人格与规则」页，能读能改能删。
 *
 * 默认值是空模板而不是空文件：助手第一次要写的时候有格式可抄，用户第一次点进来
 * 也知道这栏将来会长什么样，而不是对着空白发愣。
 */
const LEGACY_BEHAVIORAL_RULES = `# 行为规则（助手自己积累）

> 你纠正助手之后，如果这类错误会再犯，它就往这里追加一条，下次先读到再动手。
> 这份文件由助手维护，你也可以直接改：删掉不认可的、补上你想强调的。

## 规则怎么写

\`\`\`markdown
### R01 — 一句话说清约束
- 加入时间：YYYY-MM-DD
- 来源：用户纠正 | 事故 | 自检发现
- 适用范围：什么场景下生效
- 约束：必须 / 禁止…（一句可执行的话）
- 错误写法：反例
- 正确写法：正例
\`\`\`

**只增不改**：新规则和旧的冲突时，收窄旧规则的适用范围，但保留编号。

## 规则库

（还没有积累规则。助手会在你纠正它、且那类错误可能再犯时写进来。）
`

/**
 * 2026-08-01：把空模板换成**预置 24 条**的基线。
 *
 * 起因是一次能力对等盘点：平台上跑最久的那个助手，`BEHAVIORAL_RULES.md` 里已经
 * 积累了 28 条实战规则；而每个新租户拿到的是上面那份空模板，规则库一条都没有。
 * 权限、skill、references 三层此前都已拉齐，唯独这一层是 28 : 0 —— 而它恰恰决定
 * 「做得对不对」：给了会议室查询权限，助手也不会主动去订会议室，因为没有哪条规则
 * 告诉它线下会要订（现 P18）。
 *
 * 编号分段是刻意的：
 *   P01–P24 平台预置，平台可升级；
 *   R01 起   用户自己积累，平台永不触碰。
 * 合用一套编号的话，平台升级预置规则迟早覆盖掉用户攒下来的东西。
 *
 * 下放时剔除了 4 条绑死在特定业务表/项目上的规则（层级字段名、标题前缀、
 * 具体项目的月份口径），它们对别的租户没有意义；另有几条改写掉了原文里的
 * 具体人名与人员 ID。
 */
const RULES_TEMPLATE_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'data',
  'default-behavioral-rules.md',
)

export const DEFAULT_BEHAVIORAL_RULES = readFileSync(RULES_TEMPLATE_PATH, 'utf8')

// 2026-08-02 加 P25（偏好写记忆/SOUL 只管人格/不一致请用户定）时留存的上一版
// 快照：migrateLegacyDefaults 只认「一字未改的模板」，不把 24 条版登记为 legacy，
// 存量租户就永远停在 24 条。用户改过的文件照旧绝不覆盖。
const RULES_LEGACY_V2401_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'data',
  'legacy-behavioral-rules-2026-08-01.md',
)

const LEGACY_BEHAVIORAL_RULES_V2401 = readFileSync(RULES_LEGACY_V2401_PATH, 'utf8')

// 2026-09-06 加 P26（先做后说）/ P27（四种情况停下问人）时留存的 25 条版快照。
const RULES_LEGACY_V2502_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'data',
  'legacy-behavioral-rules-2026-08-02.md',
)

const LEGACY_BEHAVIORAL_RULES_V2502 = readFileSync(RULES_LEGACY_V2502_PATH, 'utf8')

// ——P 段只增不改的增量迁移（2026-09-06）——
// 真机盘点：18/18 租户的 BEHAVIORAL_RULES.md 都已被改过（每人至少一条 R 规则——
// P07 发动机在转），整文件迁移「只认一字未改」对存量租户一个都够不着：P 段升级
// 从 08-02 起实际上没到过任何人手里。
// 规则：用户文件里含「## 平台预置规则」节，且**最大 P 编号**小于平台新编号 → 把缺的
// P 条按顺序追加到 P 段末尾（「## 我自己积累的规则」之前）；R 段一字不碰；用户删过的
// P 不补回（删了 P26 留 P27 → 最大编号 27，什么都不加）；P 条全删光的也尊重。
// 幂等：追加后最大编号 = 平台最新，重复跑是 no-op。
const PLATFORM_RULES_HEADING = '## 平台预置规则'
const USER_RULES_HEADING = '## 我自己积累的规则'

function platformRuleBlocks(text) {
  const lines = String(text || '').split('\n')
  const blocks = new Map()
  let cur = null
  for (const line of lines) {
    const m = line.match(/^### P(\d\d) /)
    if (m) {
      if (cur) blocks.set(cur.num, cur.lines.join('\n').trimEnd())
      cur = { num: Number(m[1]), lines: [line] }
      continue
    }
    if (cur && (/^### /.test(line) || /^## /.test(line) || line.trim() === '---')) {
      blocks.set(cur.num, cur.lines.join('\n').trimEnd())
      cur = null
      continue
    }
    if (cur) cur.lines.push(line)
  }
  if (cur) blocks.set(cur.num, cur.lines.join('\n').trimEnd())
  return blocks
}

/**
 * 纯函数：把平台默认里「编号大于用户文件最大 P 编号」的 P 条追加进用户文件。
 * @returns {{text:string, added:number[]}}
 */
export function appendMissingPlatformRules(userText, defaultText = DEFAULT_BEHAVIORAL_RULES) {
  const text = String(userText || '')
  const lines = text.split('\n')
  const headingAt = lines.findIndex((l) => l.trim().startsWith(PLATFORM_RULES_HEADING))
  if (headingAt < 0) return { text, added: [] }
  const userNums = [...text.matchAll(/^### P(\d\d) /gm)].map((m) => Number(m[1]))
  if (!userNums.length) return { text, added: [] }
  const maxUser = Math.max(...userNums)
  const defaults = platformRuleBlocks(defaultText)
  const added = [...defaults.keys()].filter((n) => n > maxUser).sort((a, b) => a - b)
  if (!added.length) return { text, added: [] }
  const insertion = added.map((n) => defaults.get(n)).join('\n\n')

  // 落点：R 段标题之前；若它前面紧挨着一条 `---` 分隔线，落在分隔线之前。
  let userAt = lines.findIndex((l, i) => i > headingAt && l.trim() === USER_RULES_HEADING)
  if (userAt < 0) userAt = lines.findIndex((l, i) => i > headingAt && /^## /.test(l))
  let at
  if (userAt < 0) {
    at = lines.length
  } else {
    at = userAt
    let j = userAt - 1
    while (j > headingAt && lines[j].trim() === '') j -= 1
    if (j > headingAt && lines[j].trim() === '---') at = j
  }
  // 去掉落点前多余空行，再以「空行 + 块 + 空行」插入，保证前后各恰好一个空行
  let before = lines.slice(0, at)
  while (before.length && before[before.length - 1].trim() === '') before.pop()
  const after = lines.slice(at)
  const next = [...before, '', insertion, '', ...after].join('\n')
  return { text: next, added }
}

async function migrateBehavioralRulesPSection(uid) {
  const fp = hostPath(uid, 'workspace/BEHAVIORAL_RULES.md')
  let added = []
  await enqueueFileMutation(fp, async () => {
    let current = ''
    try {
      current = await fs.readFile(fp, 'utf8')
    } catch {
      return
    }
    const userPart = stripManagedBlocks(current)
    const res = appendMissingPlatformRules(userPart, DEFAULT_BEHAVIORAL_RULES)
    if (!res.added.length) return
    await atomicWriteFile(fp, mergeUserContentWithManaged(res.text, current), { mode: 0o600 })
    added = res.added
  })
  return added
}

/**
 * 可编辑文件注册表。key 是 API 契约的一部分，勿改。
 * @returns {Array<{key,label,desc,rel,scope}>}
 */
export const PROFILE_FILES = [
  {
    key: 'soul',
    label: '助手人格（SOUL.md）',
    rel: 'SOUL.md',
    scope: '进系统提示词 · 全局',
    desc:
      '称呼、人设、语气与协作风格的真源；常驻偏好（作息、习惯、约束）记在助手记忆里，两处不一致时助手会请你确认。改完保存后，运行镜像会立即同步，下一轮对话生效。',
  },
  {
    key: 'agents-global',
    label: '全局约定（~/.grok/AGENTS.md）',
    rel: '.grok/AGENTS.md',
    scope: '注入对话首部 · 全局',
    desc:
      '不论在哪个目录都生效的通用规矩。平台运行块会自动保留并在界面隐藏，只展示可编辑正文与配置索引。不要在这里重复称呼或人设。',
  },
  {
    key: 'agents-workspace',
    label: '工作区约定（workspace/AGENTS.md）',
    rel: 'workspace/AGENTS.md',
    scope: '注入对话首部 · 仅当前工作区',
    desc:
      '只放当前工作目录/项目专用的规矩。Kimi/OMP 的运行镜像由平台即时维护并在界面隐藏；称呼和人设仍只认 SOUL.md。',
  },
  {
    key: 'rules',
    label: '积累的规则（BEHAVIORAL_RULES.md）',
    rel: 'workspace/BEHAVIORAL_RULES.md',
    scope: '助手自己维护 · 可编辑',
    desc:
      '保存用户纠正、事故和自检形成的可复现规则。它不是人格文件，不应重复称呼或人设；你可以删掉不认可的，也可以自己补。',
  },
]

export function profileByKey(key) {
  return PROFILE_FILES.find((f) => f.key === key) || null
}

function hostPath(uid, rel) {
  return path.join(USERS_ROOT, uid, rel)
}

/**
 * 为任意用户补齐四份可编辑配置，并幂等维护配置索引与运行镜像。
 * 人工正文不覆盖；只迁移完全等于旧默认模板的内容。
 */
function mergeUserContentWithManaged(content, current = '') {
  const clean = stripManagedBlocks(content).trim()
  const managed = extractManagedBlocks(current)
    .filter((block) => block.begin !== PROFILE_INDEX_BEGIN)
    .map((block) => block.text)
  return [clean, ...managed].filter(Boolean).join('\n\n').trim() + '\n'
}

// ——「说话风格」节的节级增量迁移（2026-08-11 川哥拍板）——
// 整文件迁移只救「一字未改的模板」，已自定义 SOUL 的用户一点拿不到新语气节。
// 这里按节做增量：用户 SOUL 里「## 说话风格」节的正文仍与任一代旧模板逐字相同
// （= 用户对缺省语气从没表达过主张）→ 只把这一节原位换成新版；该节被用户改过、
// 删过、或整份文件找不到这个标题 → 尊重人的决定，一个字不碰。
// 幂等：换过之后节正文 = 新版，不再命中旧模板集，重复跑是 no-op。
const SOUL_SPEECH_HEADING = '## 说话风格'

function extractSoulSection(text, heading = SOUL_SPEECH_HEADING) {
  const lines = String(text || '').split('\n')
  const start = lines.findIndex((l) => l.trim() === heading)
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i].trim())) {
      end = i
      break
    }
  }
  return { start, end, body: lines.slice(start + 1, end).join('\n').trim(), lines }
}

const LEGACY_SPEECH_SECTION_BODIES = [
  ...new Set(
    [LEGACY_DEFAULT_SOUL, LEGACY_DEFAULT_SOUL_V2408, LEGACY_DEFAULT_SOUL_V3]
      .map((tpl) => extractSoulSection(tpl)?.body)
      .filter(Boolean),
  ),
]

async function migrateSoulSpeechSection(uid) {
  const fp = hostPath(uid, 'SOUL.md')
  let changed = false
  await enqueueFileMutation(fp, async () => {
    let current = ''
    try {
      current = await fs.readFile(fp, 'utf8')
    } catch {
      return
    }
    const nextSection = extractSoulSection(DEFAULT_SOUL)
    if (!nextSection) return
    const userPart = stripManagedBlocks(current)
    const section = extractSoulSection(userPart)
    if (!section) return
    if (section.body === nextSection.body) return
    if (!LEGACY_SPEECH_SECTION_BODIES.includes(section.body)) return
    const nextUserPart = [
      ...section.lines.slice(0, section.start + 1),
      nextSection.body,
      '',
      ...section.lines.slice(section.end),
    ].join('\n')
    await atomicWriteFile(fp, mergeUserContentWithManaged(nextUserPart, current), { mode: 0o600 })
    changed = true
  })
  return changed
}

async function migrateLegacyDefaults(uid) {
  const migrated = []
  const cases = [
    [
      'soul',
      'SOUL.md',
      [LEGACY_DEFAULT_SOUL, LEGACY_DEFAULT_SOUL_V2408, LEGACY_DEFAULT_SOUL_V3],
      DEFAULT_SOUL,
    ],
    [
      'agents-workspace',
      'workspace/AGENTS.md',
      [LEGACY_WORKSPACE_AGENTS_HARD, LEGACY_WORKSPACE_AGENTS_SOFT],
      DEFAULT_WORKSPACE_AGENTS,
    ],
    // 只有「一字未改的旧空模板」才升级到预置基线。用户自己写过规则的文件绝不覆盖
    // ——那是他们纠正助手换来的，比平台预置值钱。
    [
      'rules',
      'workspace/BEHAVIORAL_RULES.md',
      [LEGACY_BEHAVIORAL_RULES, LEGACY_BEHAVIORAL_RULES_V2401, LEGACY_BEHAVIORAL_RULES_V2502],
      DEFAULT_BEHAVIORAL_RULES,
    ],
  ]
  for (const [key, rel, legacyValues, nextDefault] of cases) {
    const fp = hostPath(uid, rel)
    await enqueueFileMutation(fp, async () => {
      let current = ''
      try {
        current = await fs.readFile(fp, 'utf8')
      } catch {
        return
      }
      const userPart = stripManagedBlocks(current).trim()
      if (!legacyValues.some((value) => value.trim() === userPart)) return
      await atomicWriteFile(fp, mergeUserContentWithManaged(nextDefault, current), { mode: 0o600 })
      migrated.push(key)
    })
  }
  return migrated
}

async function refreshRuntimeProfile(uid, log) {
  const { ensureAgentsBlocks } = await import('./omp-harness.mjs')
  return ensureAgentsBlocks({ uid, userRootHost: path.join(USERS_ROOT, uid) }, { log })
}

export async function ensureProfileScaffold(uid, { log = () => {} } = {}) {
  const defaults = new Map([
    ['soul', DEFAULT_SOUL],
    ['agents-global', DEFAULT_GROK_AGENTS_USER_PART],
    ['agents-workspace', DEFAULT_WORKSPACE_AGENTS],
    ['rules', DEFAULT_BEHAVIORAL_RULES],
  ])
  const created = []
  for (const f of PROFILE_FILES) {
    const fp = hostPath(uid, f.rel)
    try {
      await fs.access(fp)
      continue
    } catch {
      /* 缺失才补 */
    }
    await fs.mkdir(path.dirname(fp), { recursive: true })
    try {
      await fs.writeFile(fp, defaults.get(f.key) || '', { mode: 0o600, flag: 'wx' })
      created.push(f.key)
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
    }
  }
  const migrated = await migrateLegacyDefaults(uid)
  // 整文件迁移命中时文件已是最新缺省，节级迁移自然 no-op，不会双跑
  if (await migrateSoulSpeechSection(uid)) migrated.push('soul-speech')
  // P 段增量：整文件迁移没命中（= 用户改过）的才有东西可补；命中过的最大编号已是最新
  const addedRules = await migrateBehavioralRulesPSection(uid)
  if (addedRules.length) {
    migrated.push(`rules-p${addedRules.join('-p')}`)
    log('profile rules P-section', `uid=${uid}`, `added=P${addedRules.join(',P')}`)
  }
  const indexed = await ensureProfileIndexes(path.join(USERS_ROOT, uid), { log })
  const mirrored = await refreshRuntimeProfile(uid, log)
  if (created.length) log('profile scaffold', `uid=${uid}`, `created=${created.join(',')}`)
  return { created, migrated, indexed, mirrored, complete: PROFILE_FILES.length }
}

/** 某个 key 的默认内容；grok 全局 AGENTS 会带上现存托管块。 */
export async function defaultContentFor(uid, key) {
  if (key === 'soul') return DEFAULT_SOUL
  if (key === 'agents-workspace') return DEFAULT_WORKSPACE_AGENTS
  if (key === 'rules') return DEFAULT_BEHAVIORAL_RULES
  if (key === 'agents-global') {
    let cur = ''
    try {
      cur = await fs.readFile(hostPath(uid, '.grok/AGENTS.md'), 'utf8')
    } catch {
      /* 没有就只写用户部分，托管块下次跑 agent 时自动补 */
    }
    return mergeUserContentWithManaged(DEFAULT_GROK_AGENTS_USER_PART, cur)
  }
  return null
}

const MAX_PROFILE_BYTES = 16_000

/** 读三个文件的当前内容（缺失返回空串，前端据此显示「尚未创建」）。 */
export async function readProfiles(uid) {
  await ensureProfileScaffold(uid)
  const out = []
  for (const f of PROFILE_FILES) {
    let content = ''
    let exists = true
    try {
      content = await fs.readFile(hostPath(uid, f.rel), 'utf8')
    } catch {
      exists = false
    }
    out.push({
      key: f.key,
      label: f.label,
      desc: f.desc,
      scope: f.scope,
      rel: f.rel,
      exists,
      content: profileContentForUi(content).slice(0, MAX_PROFILE_BYTES),
    })
  }
  return out
}

/**
 * 写入一个配置文件。reset=true 时忽略 content、写默认值。
 * 写前把旧内容存成 .bak（再多一层后悔药）。
 */
export async function writeProfile(uid, key, content, { reset = false } = {}) {
  const f = profileByKey(key)
  if (!f) throw new Error(`unknown profile key: ${key}`)
  const fp = hostPath(uid, f.rel)
  const requested = reset
    ? await defaultContentFor(uid, key)
    : String(content || '').slice(0, MAX_PROFILE_BYTES)
  if (requested == null) throw new Error(`no default for ${key}`)
  await fs.mkdir(path.dirname(fp), { recursive: true })
  let bytes = 0
  await enqueueFileMutation(fp, async () => {
    let old = ''
    try {
      old = await fs.readFile(fp, 'utf8')
      await atomicWriteFile(`${fp}.bak`, old, { mode: 0o600 })
    } catch {
      /* 首次写入没有旧内容 */
    }
    const body = mergeUserContentWithManaged(requested, old)
    await atomicWriteFile(fp, body, { mode: 0o600 })
    bytes = body.length
  })
  await ensureProfileIndexes(path.join(USERS_ROOT, uid))
  await refreshRuntimeProfile(uid, () => {})
  return { path: f.rel, bytes, reset }
}
