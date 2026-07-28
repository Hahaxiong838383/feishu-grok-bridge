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
import path from 'node:path'

const USERS_ROOT = process.env.H_USERS_ROOT || '/srv/h-platform/users'

/** 平台托管块的 marker（reset 时保留这些整块）。 */
/**
 * 平台托管块的 [起, 止] 标记对。导出供 context-report 统计「托管块吃了多少字符、
 * 用户自己还剩多少」——那份报告必须与 reset 的保护清单是**同一份**，
 * 各存一份必然漂移。
 */
export const MANAGED_MARKERS = [
  ['<!-- ai-memory:start -->', '<!-- ai-memory:end -->'],
  ['<!-- h-mem-scope:start -->', '<!-- h-mem-scope:end -->'],
  ['<!-- h-identity:start -->', '<!-- h-identity:end -->'],
  // 默认工作方法摘要（v1.13.0）。marker 定义在 memory-routing.mjs，这里列出来是
  // 为了 reset 时保住它——虽然 ensureMemoryRouting 下轮会自愈，但那中间有个
  // 用户按了「恢复默认」就丢方法论的窗口，没必要留。
  ['<!-- h-method:start -->', '<!-- h-method:end -->'],
  // omp/kimi 的 workspace/AGENTS.md 托管块（v1.22.0）。marker 定义在
  // omp-harness.mjs 的 BLOCKS，这里列出来是让 splitManaged 能把它们算进
  // 「平台托管」口径——否则 kimi/omp 的报告恒报托管 0 字符（改那边记得改这里）。
  ['<!-- h-soul:begin -->', '<!-- h-soul:end -->'],
  ['<!-- h-method:begin -->', '<!-- h-method:end -->'],
  ['<!-- h-mem:begin -->', '<!-- h-mem:end -->'],
  ['<!-- h-rules:begin -->', '<!-- h-rules:end -->'],
]

export const DEFAULT_SOUL = `# 我的助手人格（SOUL.md）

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

export const DEFAULT_WORKSPACE_AGENTS = `# AGENTS.md — 当前工作区约定

> 只在这个工作目录里生效。适合放「这个项目/这批任务专用」的规矩。
> 与全局 AGENTS.md 冲突时，助手被告知优先按这份来（是给它的指示，不是强制规则，
> 所以真要紧的约束别只写在一处）。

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
export const DEFAULT_BEHAVIORAL_RULES = `# 行为规则（助手自己积累）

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
      '定义助手怎么称呼你、说话风格、做事偏好。它最先读到的就是这份，影响每一次回复的语气与做法。改完下一轮对话生效。',
  },
  {
    key: 'agents-global',
    label: '全局约定（~/.grok/AGENTS.md）',
    rel: '.grok/AGENTS.md',
    scope: '注入对话首部 · 全局',
    desc:
      '不论在哪个目录做什么任务都生效的规矩，适合放通用红线（例如「删数据前先确认」）。文件里带 <!-- --> 标记的段落是平台维护的（记忆作用域、身份声明），删了会自动补回，不必手动修。',
  },
  {
    key: 'agents-workspace',
    label: '工作区约定（workspace/AGENTS.md）',
    rel: 'workspace/AGENTS.md',
    scope: '注入对话首部 · 仅当前工作区',
    desc:
      '只在当前工作目录生效，适合放「这个项目专用」的规矩。与全局约定冲突时，助手被告知优先按这份来——这是给它的指示而非强制规则，要紧的约束别只写一处。',
  },
  {
    key: 'rules',
    label: '积累的规则（BEHAVIORAL_RULES.md）',
    rel: 'workspace/BEHAVIORAL_RULES.md',
    scope: '助手自己维护 · 可编辑',
    desc:
      '你纠正助手之后，它会把可复现的教训写成一条规则存在这里，下次动手前先读。这是它越用越顺手的机制。你可以删掉不认可的，也可以自己补。',
  },
]

export function profileByKey(key) {
  return PROFILE_FILES.find((f) => f.key === key) || null
}

function hostPath(uid, rel) {
  return path.join(USERS_ROOT, uid, rel)
}

/**
 * 为任意用户补齐四份可编辑配置。只创建缺失文件，已有人工内容和平台托管块
 * 一字不动；因此可在启动、镜像刷新和存量迁移中反复调用。
 */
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
      await fs.writeFile(fp, defaults.get(f.key) || '', {
        mode: 0o600,
        flag: 'wx',
      })
      created.push(f.key)
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
    }
  }
  if (created.length) log('profile scaffold', `uid=${uid}`, `created=${created.join(',')}`)
  return { created, complete: PROFILE_FILES.length }
}

/** 抽出文本里所有平台托管块（按出现顺序）。 */
function extractManagedBlocks(text) {
  const out = []
  for (const [begin, end] of MANAGED_MARKERS) {
    const i = text.indexOf(begin)
    const j = text.indexOf(end)
    if (i >= 0 && j > i) out.push(text.slice(i, j + end.length))
  }
  return out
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
    const managed = extractManagedBlocks(cur)
    return [...managed, DEFAULT_GROK_AGENTS_USER_PART].join('\n\n').trim() + '\n'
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
      content: content.slice(0, MAX_PROFILE_BYTES),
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
  const body = reset
    ? await defaultContentFor(uid, key)
    : String(content || '').slice(0, MAX_PROFILE_BYTES)
  if (body == null) throw new Error(`no default for ${key}`)
  await fs.mkdir(path.dirname(fp), { recursive: true })
  try {
    const old = await fs.readFile(fp, 'utf8')
    await fs.writeFile(`${fp}.bak`, old, { mode: 0o600 })
  } catch {
    /* 首次写入没有旧内容 */
  }
  await fs.writeFile(fp, body, { mode: 0o600 })
  return { path: f.rel, bytes: body.length, reset }
}
