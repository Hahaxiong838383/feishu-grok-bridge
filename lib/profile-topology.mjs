import fs from 'node:fs/promises'
import path from 'node:path'
import { atomicWriteFile, enqueueFileMutation } from './file-mutation-queue.mjs'

export const PROFILE_INDEX_BEGIN = '<!-- h-profile-index:start -->'
export const PROFILE_INDEX_END = '<!-- h-profile-index:end -->'

export const MANAGED_MARKERS = [
  ['<!-- ai-memory:start -->', '<!-- ai-memory:end -->'],
  ['<!-- h-mem-scope:start -->', '<!-- h-mem-scope:end -->'],
  ['<!-- h-identity:start -->', '<!-- h-identity:end -->'],
  ['<!-- h-method:start -->', '<!-- h-method:end -->'],
  ['<!-- h-soul:begin -->', '<!-- h-soul:end -->'],
  ['<!-- h-global:begin -->', '<!-- h-global:end -->'],
  ['<!-- h-method:begin -->', '<!-- h-method:end -->'],
  ['<!-- h-mem:begin -->', '<!-- h-mem:end -->'],
  ['<!-- h-rules:begin -->', '<!-- h-rules:end -->'],
  ['<!-- h-feishu-docs:begin -->', '<!-- h-feishu-docs:end -->'],
  [PROFILE_INDEX_BEGIN, PROFILE_INDEX_END],
]

export const PROFILE_PATHS = Object.freeze({
  soul: 'SOUL.md',
  'agents-global': '.grok/AGENTS.md',
  'agents-workspace': 'workspace/AGENTS.md',
  rules: 'workspace/BEHAVIORAL_RULES.md',
})

const PROFILE_NAMES = Object.freeze({
  soul: '助手人格',
  'agents-global': '全局约定',
  'agents-workspace': '工作区约定',
  rules: '积累的规则',
})

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function markerRegex(begin, end) {
  return new RegExp(`${escapeRegex(begin)}[\\s\\S]*?${escapeRegex(end)}\\n?`, 'g')
}

export function stripManagedBlocks(text, { keepProfileIndex = false } = {}) {
  let next = String(text || '')
  for (const [begin, end] of MANAGED_MARKERS) {
    if (keepProfileIndex && begin === PROFILE_INDEX_BEGIN) continue
    next = next.replace(markerRegex(begin, end), '')
  }
  return next.replace(/\n{3,}/g, '\n\n').trim() + (next.trim() ? '\n' : '')
}

export function extractManagedBlocks(text) {
  const blocks = []
  const source = String(text || '')
  for (const [begin, end] of MANAGED_MARKERS) {
    const match = source.match(markerRegex(begin, end))?.[0]?.trim()
    if (match) blocks.push({ begin, end, text: match })
  }
  return blocks
}

function profileIndexBlock(key) {
  const current = PROFILE_NAMES[key] || key
  return `${PROFILE_INDEX_BEGIN}
> **配置索引（平台维护）** · 当前：${current}
>
> - \`~/SOUL.md\`：**称呼、人设、语气与协作风格的真源**；用户的常驻偏好与长期
>   事实（作息/习惯/约束）以助手长期记忆为准。
> - \`~/.grok/AGENTS.md\`：跨工作区都生效的通用约定。
> - \`~/workspace/AGENTS.md\`：仅当前工作区/项目生效的专用约定。
> - \`~/workspace/BEHAVIORAL_RULES.md\`：助手从纠正和事故中积累的可复现规则。
>
> 冲突按内容归属处理，不按文件先后硬覆盖：身份/称呼/语气认 SOUL；**常驻偏好认
> 记忆——SOUL.md 与记忆对同一信息说法不一致时，不要自行挑一个，把两个版本连同
> 出处摆给用户确认（P25）**；项目规则认工作区；通用规则认全局；历史教训认积累
> 规则。当前对话里用户明确的新要求优先于旧配置，但不得突破平台安全与权限边界。
> 不要在其它文件重复称呼或人设。
${PROFILE_INDEX_END}`
}

export function upsertProfileIndex(text, key) {
  const block = profileIndexBlock(key)
  const source = String(text || '')
  const re = markerRegex(PROFILE_INDEX_BEGIN, PROFILE_INDEX_END)
  if (re.test(source)) return source.replace(re, `${block}\n`)
  const heading = source.match(/^# .*(?:\n|$)/)
  if (!heading) return `${block}\n\n${source.trim()}\n`
  return `${heading[0].trimEnd()}\n\n${block}\n\n${source.slice(heading[0].length).replace(/^\s*/, '')}`
}

export async function ensureProfileIndexes(userRootHost, { log = () => {} } = {}) {
  const changed = []
  for (const [key, rel] of Object.entries(PROFILE_PATHS)) {
    const file = path.join(userRootHost, rel)
    try {
      await enqueueFileMutation(file, async () => {
        const current = await fs.readFile(file, 'utf8')
        const next = upsertProfileIndex(current, key)
        if (next === current) return
        await atomicWriteFile(file, next, { mode: 0o600 })
        changed.push(key)
      })
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
    }
  }
  if (changed.length) log('profile index updated', `count=${changed.length}`)
  return changed
}

async function readText(file) {
  try {
    return await fs.readFile(file, 'utf8')
  } catch {
    return ''
  }
}

export async function readProfileSources(userRootHost) {
  const raw = {}
  for (const [key, rel] of Object.entries(PROFILE_PATHS)) {
    raw[key] = await readText(path.join(userRootHost, rel))
  }
  return {
    soul: stripManagedBlocks(raw.soul).trim(),
    global: stripManagedBlocks(raw['agents-global']).trim(),
    workspace: stripManagedBlocks(raw['agents-workspace']).trim(),
    rules: stripManagedBlocks(raw.rules).trim(),
  }
}

export function renderProfileRuntimeContext(sources, { maxCharsPerFile = 4000 } = {}) {
  const parts = [
    [
      '【用户配置地图与冲突处理】',
      '身份、称呼、语气和协作风格只认 SOUL.md；常驻偏好与长期事实以助手记忆为准，',
      '与 SOUL.md 不一致时把两个版本连同出处摆给用户确认；跨工作区通用约定认 ~/.grok/AGENTS.md；',
      '当前项目专用约定认 ~/workspace/AGENTS.md；纠正和事故沉淀认 BEHAVIORAL_RULES.md。',
      '当前对话中用户明确的新要求优先于旧配置，但不得突破平台安全与权限边界。',
    ].join(''),
  ]
  const sections = [
    ['助手人格与固定信息（SOUL.md）', sources.soul],
    ['跨工作区全局约定', sources.global],
    ['当前工作区约定', sources.workspace],
    ['积累的行为规则', sources.rules],
  ]
  for (const [title, body] of sections) {
    if (body) parts.push(`【${title}】\n${body.slice(0, maxCharsPerFile)}`)
  }
  return parts.join('\n\n')
}

export function profileContentForUi(text) {
  // 配置索引和其它托管块一样由平台维护。旧版把索引原文混进 textarea，
  // 用户可以改、服务端保存时又会重建，结果看起来像“保存后被恢复”。
  // 编辑面只返回真正可写的用户正文；关联地图由页面单独只读展示。
  return stripManagedBlocks(text)
}
