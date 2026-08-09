import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { readTraceLines } from './trace.mjs'

export const SKILL_REPEAT_WINDOW_DAYS = 7
export const SKILL_REPEAT_MIN_SUCCESS = 3
export const SKILL_SUGGEST_COOLDOWN_DAYS = 7

const DAY_MS = 24 * 60 * 60 * 1000
const STOP_WORDS = new Set([
  '帮我', '请你', '一下', '一个', '这个', '那个', '然后', '进行', '完成', '需要', '使用',
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'please',
])

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex')
}

export function parseSkillProposalUidAllowlist(value) {
  const source = String(value || '').trim()
  if (!source) return null
  return new Set(source.split(',').map((item) => item.trim()).filter(Boolean))
}

export function sanitizeTaskText(input, max = 360) {
  return String(input || '')
    .replace(/https?:\/\/\S+/gi, '[链接]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[邮箱]')
    .replace(/\b(?:ou|om|oc|cli|u)-?[A-Za-z0-9_]{8,}\b/g, '[标识符]')
    .replace(/\b(?:sk|xox[baprs]|ghp|github_pat)_[A-Za-z0-9_-]{8,}\b/gi, '[密钥]')
    .replace(/(?:\/Users\/|\/home\/|\/srv\/|[A-Za-z]:\\)[^\s`"']+/g, '[路径]')
    .replace(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/g, '[日期]')
    .replace(/\b\d{4,}\b/g, '[数字]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function tokenSet(input) {
  const text = sanitizeTaskText(input, 2000).toLowerCase()
  const out = new Set()
  for (const token of text.match(/[a-z][a-z0-9_-]{1,30}/g) || []) {
    if (!STOP_WORDS.has(token)) out.add(token)
  }
  for (const block of text.match(/[\u3400-\u9fff]{2,}/g) || []) {
    for (const char of block) {
      if (!/[的了和并把给请需用做在将]/.test(char)) out.add(`字:${char}`)
    }
    for (let index = 0; index < block.length - 1; index += 1) {
      const token = block.slice(index, index + 2)
      if (!STOP_WORDS.has(token)) out.add(token)
    }
  }
  return out
}

export function taskSimilarity(left, right) {
  const a = tokenSet(left)
  const b = tokenSet(right)
  if (!a.size || !b.size) return 0
  let common = 0
  for (const token of a) if (b.has(token)) common += 1
  const overlap = common / Math.min(a.size, b.size)
  const jaccard = common / (a.size + b.size - common)
  return overlap * 0.7 + jaccard * 0.3
}

function dateFolders(now, days) {
  const out = []
  for (let offset = 0; offset < days; offset += 1) {
    const date = new Date(now.getTime() - offset * DAY_MS)
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    out.push(`${year}-${month}-${day}`)
  }
  return out
}

export async function collectRecentSuccessfulTasks(userRoot, {
  now = new Date(),
  days = SKILL_REPEAT_WINDOW_DAYS,
  maxTasks = 80,
} = {}) {
  const tasks = []
  const seenTaskIds = new Set()
  const traceRoot = path.join(userRoot, 'traces')
  for (const folder of dateFolders(now, days)) {
    const dir = path.join(traceRoot, folder)
    const files = await fs.readdir(dir).catch(() => [])
    for (const name of files.filter((item) => item.endsWith('.jsonl'))) {
      const records = await readTraceLines(path.join(dir, name))
      const begins = new Map()
      for (const record of records) {
        if (record?.type === 'task_begin' && record.taskId) begins.set(record.taskId, record)
        if (record?.type !== 'task_end' || record.ok !== true || !record.taskId) continue
        if (seenTaskIds.has(String(record.taskId))) continue
        const begin = begins.get(record.taskId)
        if (!begin?.prompt) continue
        const prompt = sanitizeTaskText(begin.prompt)
        if (!prompt) continue
        tasks.push({
          taskId: String(record.taskId),
          ts: String(record.ts || begin.ts || ''),
          prompt,
          durationMs: Number(record.durationMs) || 0,
          engine: String(begin.engine || ''),
        })
        seenTaskIds.add(String(record.taskId))
      }
    }
  }
  tasks.sort((a, b) => Date.parse(b.ts || 0) - Date.parse(a.ts || 0))
  return tasks.slice(0, maxTasks)
}

function clusterPatternId(cluster) {
  const members = cluster?.members || []
  const counts = new Map()
  for (const member of members) {
    for (const token of tokenSet(member.prompt)) counts.set(token, (counts.get(token) || 0) + 1)
  }
  const minimum = Math.max(1, Math.ceil(members.length * 0.6))
  let core = [...counts.entries()]
    .filter(([, count]) => count >= minimum)
    .map(([token]) => token)
    .sort()
  if (!core.length) core = [...tokenSet(cluster?.seed?.prompt || '')].sort()
  return sha256(core.slice(0, 48).join('\n')).slice(0, 12)
}

function strongestCluster(tasks, {
  minimum = SKILL_REPEAT_MIN_SUCCESS,
  force = false,
  focusLatest = false,
} = {}) {
  let best = null
  for (const seed of focusLatest ? tasks.slice(0, 1) : tasks) {
    const members = tasks.filter((task) => taskSimilarity(seed.prompt, task.prompt) >= 0.36)
    const score = members.reduce((sum, task) => sum + taskSimilarity(seed.prompt, task.prompt), 0)
    if (!best || members.length > best.members.length || (members.length === best.members.length && score > best.score)) {
      best = { seed, members, score }
    }
  }
  if (!best) return null
  if (!force && best.members.length < minimum) return null
  return best
}

function skillSearchText(skill) {
  return [skill?.name, skill?.description, skill?.summaryZh, String(skill?.content || '').slice(0, 3000)]
    .filter(Boolean)
    .join(' ')
}

function bestSkillMatch(seed, skills) {
  let best = null
  for (const skill of skills || []) {
    const score = taskSimilarity(seed, skillSearchText(skill))
    if (!best || score > best.score) best = { skill, score }
  }
  return best
}

function taskLabel(cluster) {
  const prompt = sanitizeTaskText(cluster.seed.prompt, 120)
  return prompt.length > 90 ? `${prompt.slice(0, 90)}…` : prompt
}

function buildNewSkillContent({ name, label, count, patternId, samples }) {
  return `---
name: ${name}
description: 当用户需要重复执行「${label}」类任务时使用；先确认输入，再执行、回读并交付证据。
---

# ${label}

<!-- h-skill-pattern:${patternId} -->

## 何时使用

- 用户提出与「${label}」相似的重复性任务。
- 近 7 天已有 ${count} 次成功任务样本，适合沉淀为稳定流程。

## 执行方法

1. 先确认本次输入、目标对象、时间范围和交付格式；缺少关键条件时先提问，不猜。
2. 优先复用现有工具和用户已授权的数据源，避免重复创建同类资源。
3. 执行任何写操作后必须回读验证；取不到结果与结果不符合要求要分开说明。
4. 最终回复先给结论，再列真实执行证据、失败项和下一步。

## 任务样本

${samples.map((sample) => `- ${sanitizeTaskText(sample, 160)}`).join('\n')}

## 安全边界

- 不保存或输出 Token、密钥、授权链接和第三方原始错误对象。
- 未经用户确认，不扩大任务范围，不执行额外持久修改。
`
}

function buildUpdatedContent({ current, label, count, patternId, samples }) {
  if (String(current.content || '').includes(`h-skill-pattern:${patternId}`)) return current.content
  const addition = `

## 对话沉淀更新（${new Date().toISOString().slice(0, 10)}）

<!-- h-skill-pattern:${patternId} -->

- 新增适用场景：${label}
- 依据：近 7 天 ${count} 次成功任务。
- 执行要求：先确认输入，写后回读；取不到与值不对分别报告。
- 样本：${samples.map((sample) => sanitizeTaskText(sample, 100)).join('；')}
`
  return `${String(current.content || '').trimEnd()}${addition}`
}

export function analyzeSkillOpportunity({
  tasks = [],
  skills = [],
  uid = '',
  force = false,
  minimum = SKILL_REPEAT_MIN_SUCCESS,
  focusLatest = false,
} = {}) {
  const cluster = strongestCluster(tasks, { minimum, force, focusLatest })
  if (!cluster) {
    return {
      ok: false,
      reason: tasks.length ? `近 7 天还没有达到 ${minimum} 次相似成功任务` : '近 7 天没有可分析的成功任务',
    }
  }
  const label = taskLabel(cluster)
  const patternId = clusterPatternId(cluster)
  const match = bestSkillMatch(cluster.seed.prompt, skills)
  const personalLayer = `user:${uid}`
  let action = 'create'
  let target = null
  if (match?.skill && match.score >= 0.36) {
    target = match.skill
    if (String(target.layer || '') === personalLayer) action = 'update'
    else action = match.score >= 0.62 ? 'use_existing' : 'fork_update'
  }
  const name = target?.name || `workflow-${patternId.slice(0, 8)}`
  const samples = cluster.members.slice(0, 3).map((item) => item.prompt)
  // fork_update 与 update 同路：source 正文 + 追加段（「复制共享 Skill 到个人层
  // 后更新」的字面语义）。2026-08-09 前 fork_update 误走 buildNewSkillContent，
  // 生成不含共享正文的全新模板，带共享原名落 L2 覆盖 L0 = 租户静默降级
  // （lark-schedule-collab / lark-whiteboard-lite 真机两例）。控制面同日起
  // 400 拒收不含 source 正文的 fork content，这里再送空壳会被拒。
  const content = action === 'update' || action === 'fork_update'
    ? buildUpdatedContent({ current: target, label, count: cluster.members.length, patternId, samples })
    : action === 'use_existing'
      ? String(target?.content || '')
      : buildNewSkillContent({ name, label, count: cluster.members.length, patternId, samples })
  return {
    ok: true,
    action,
    patternId,
    label,
    repeatCount: cluster.members.length,
    taskIds: cluster.members.map((item) => item.taskId),
    name,
    // fork_update 的写入目标是本人个人层副本，不是匹配到的共享 skill 本体——
    // 控制面只允许 user:<uid>/<name>，携带共享层 key 会被 403（2026-08-06 真机踩过）。
    targetKey: action === 'fork_update' ? `${personalLayer}/${name}` : target?.key || '',
    sourceKey: action === 'fork_update' ? target?.key || '' : '',
    sourceSha: action === 'fork_update' ? String(target?.sha256 || '') : '',
    expectedSha: action === 'update' ? String(target?.sha256 || '') : '',
    summaryZh: `${label}（近 7 天 ${cluster.members.length} 次成功任务）`.slice(0, 200),
    content,
    matchScore: Number(match?.score || 0),
    changed: action !== 'use_existing' && content !== String(target?.content || ''),
  }
}

export function formatSkillProposalBody(proposal) {
  const actionLabel = {
    create: '创建新的个人 Skill',
    update: '更新已有个人 Skill',
    fork_update: '复制共享 Skill 到个人层后更新',
    use_existing: '直接使用已有共享 Skill',
  }[proposal.action] || proposal.action
  return [
    `发现：近 7 天有 **${proposal.repeatCount} 次**相似成功任务。`,
    '',
    `建议：**${actionLabel}**`,
    `目标：\`${proposal.name}\``,
    (proposal.sourceKey || proposal.targetKey)
      ? `匹配到：\`${proposal.sourceKey || proposal.targetKey}\`（相似度 ${Math.round(proposal.matchScore * 100)}%）`
      : '',
    '',
    `任务模式：${proposal.label}`,
    '',
    proposal.action === 'use_existing'
      ? '这项任务已有可用 Skill，不需要重复创建。确认后只记录以后优先使用，不修改 Skill 正文。'
      : '确认后才会写入。写入前会重新核对版本并走统一安全扫描；建议生成到确认之间发生过修改时会拒绝覆盖。',
  ].filter(Boolean).join('\n')
}
