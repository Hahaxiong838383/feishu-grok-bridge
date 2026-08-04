/**
 * H-0050 · 租户自进化：只用该租户的无正文摩擦统计，状态与提案落在租户目录。
 *
 * owner 继续使用原有角色 Prompt 进化；租户侧只进化本人可编辑的行为规则文件。
 * 两边共享同一组飞书卡片动作和“建议 → 接受 → 应用 → 回滚”人在回路边界。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { atomicWriteJson, withFileMutationQueue } from '../control-plane/lib/file-mutation-queue.mjs'
import { readUserFriction, summarizeFriction } from './user-friction.mjs'
import { readProfiles, writeProfile } from './profile-files.mjs'
import { maybeSnapshot, restoreSnapshot } from './config-snapshot.mjs'

const STATE_VERSION = 1

export function tenantEvolveRoot(userRoot) {
  return path.join(path.resolve(userRoot), '.h-evolve')
}

function stateFile(userRoot) {
  return path.join(tenantEvolveRoot(userRoot), 'advisor-state.v1.json')
}

function safeDecisionId(decisionId) {
  const id = String(decisionId || '').trim()
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new Error('invalid decision id')
  return id
}

function proposalFile(userRoot, decisionId) {
  return path.join(tenantEvolveRoot(userRoot), 'proposals', `${safeDecisionId(decisionId)}.json`)
}

export async function loadTenantEvolveState(userRoot) {
  try {
    return JSON.parse(await fs.readFile(stateFile(userRoot), 'utf8'))
  } catch {
    return { version: STATE_VERSION, lastNotifyAt: null, lastScore: 0, pending: null, cooldownUntil: null, lastUserDecision: null }
  }
}

export async function saveTenantEvolveState(userRoot, state) {
  const file = stateFile(userRoot)
  return withFileMutationQueue(file, async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await atomicWriteJson(file, { version: STATE_VERSION, ...state }, { mode: 0o600 })
  })
}

function recommendations(summary) {
  const rules = []
  if ((summary.byKind?.timeout || 0) > 0) rules.push('长任务先拆成阶段并主动汇报进度；预计较久时转后台，完成后主动发送结果。')
  if ((summary.byKind?.max_turns || 0) > 0) rules.push('复杂任务开工前先列步骤和验收标准；同一方向连续受阻时缩小范围或换策略。')
  if ((summary.byKind?.task_error || 0) > 0) rules.push('同类失败连续两次就停止机械重试，先核对权限、输入和运行状态，再换路径。')
  if ((summary.byKind?.stopped || 0) > 0) rules.push('长任务必须提供清晰的进度和停止入口，用户停止后立即确认终止状态。')
  if (!rules.length) rules.push('每次交付前回读结果，并用人能判断的证据说明“做了什么、是否成功、下一步是什么”。')
  return rules
}

export async function scoreTenantEvolveReadiness(bridgeRoot, uid, { days = 7 } = {}) {
  const rows = await readUserFriction(bridgeRoot, uid, { days, limit: 800 })
  const summary = summarizeFriction(rows)
  const failures = summary.failed || 0
  const corrections = 0
  let score = 0
  const reasons = []
  if (failures >= 3) { score += 3; reasons.push(`近${days}天有 ${failures} 次任务未顺利完成`) }
  else if (failures >= 1) { score += 1; reasons.push(`近${days}天有 ${failures} 次任务未顺利完成`) }
  if ((summary.byKind?.max_turns || 0) >= 2) { score += 2; reasons.push('复杂任务多次触发步骤上限') }
  if ((summary.byKind?.timeout || 0) >= 2) { score += 2; reasons.push('长任务多次超时') }
  if (summary.total >= 8 && failures > 0) { score += 1; reasons.push('已有足够任务样本可做小步优化') }
  if (!reasons.length) reasons.push('当前摩擦样本较少，可先做保守的交付自检增强')
  return {
    ready: score >= 3,
    score,
    reasons,
    metrics: { ...summary, corrections },
    recommendations: recommendations(summary),
  }
}

export function buildTenantDecisionPackage(score) {
  return {
    title: '🧬 助手自进化建议（请你拍板）',
    score: score.score,
    reasons: score.reasons,
    recommendations: score.recommendations,
    metrics: score.metrics,
  }
}

export function formatTenantDecisionCard(pkg) {
  return [
    `准备度：**${pkg.score} 分**`,
    '',
    '**为什么现在提示**',
    ...pkg.reasons.map((item) => `- ${item}`),
    '',
    '**建议怎样改**',
    ...pkg.recommendations.map((item) => `- ${item}`),
    '',
    '_只使用任务成败、耗时和失败类型，不读取或保存你的对话正文。接受建议只生成提案；应用前仍需你再次点击。_',
  ].join('\n')
}

export async function createTenantEvolveProposal({ bridgeRoot, uid, userRoot, decisionId = randomUUID().slice(0, 12), days = 7 }) {
  const id = safeDecisionId(decisionId)
  const score = await scoreTenantEvolveReadiness(bridgeRoot, uid, { days })
  const proposal = {
    version: STATE_VERSION,
    id,
    uid: String(uid),
    status: 'pending',
    createdAt: new Date().toISOString(),
    target: 'rules',
    evidence: { score: score.score, reasons: score.reasons, metrics: score.metrics },
    additions: score.recommendations,
  }
  const file = proposalFile(userRoot, id)
  await withFileMutationQueue(file, async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await atomicWriteJson(file, proposal, { mode: 0o600 })
  })
  return { proposal, file }
}

export async function readTenantEvolveProposal(userRoot, decisionId) {
  try {
    return JSON.parse(await fs.readFile(proposalFile(userRoot, decisionId), 'utf8'))
  } catch {
    return null
  }
}

export async function applyTenantEvolveProposal({ uid, userRoot, decisionId, log = () => {}, deps = {} }) {
  const file = proposalFile(userRoot, decisionId)
  return withFileMutationQueue(file, async () => {
    const proposal = await readTenantEvolveProposal(userRoot, decisionId)
    if (!proposal || proposal.status !== 'pending') return { ok: false, error: 'proposal_not_pending' }
    if (String(proposal.uid || '') !== String(uid || '')) return { ok: false, error: 'proposal_tenant_mismatch' }
    const snapshot = deps.maybeSnapshot || maybeSnapshot
    const restore = deps.restoreSnapshot || restoreSnapshot
    const read = deps.readProfiles || readProfiles
    const write = deps.writeProfile || writeProfile
    const before = (await read(uid)).find((item) => item.key === 'rules')?.content || ''
    const missing = proposal.additions.filter((line) => !before.includes(line))
    if (!missing.length) {
      proposal.status = 'duplicate'
      proposal.completedAt = new Date().toISOString()
      await atomicWriteJson(file, proposal, { mode: 0o600 })
      return { ok: true, changed: false, status: 'duplicate' }
    }
    const snap = await snapshot(userRoot, { trigger: 'tenant-evolve', log })
    try {
      const stamp = new Date().toISOString().slice(0, 10)
      const addition = `\n\n## 助手自进化（${stamp}）\n${missing.map((line) => `- ${line}`).join('\n')}\n`
      await write(uid, 'rules', `${before.trimEnd()}${addition}`)
      const after = (await read(uid)).find((item) => item.key === 'rules')?.content || ''
      if (!missing.every((line) => after.includes(line))) throw new Error('evolve verify failed')
      proposal.status = 'applied'
      proposal.completedAt = new Date().toISOString()
      proposal.snapshotVersion = snap?.version || null
      await atomicWriteJson(file, proposal, { mode: 0o600 })
      return { ok: true, changed: true, status: 'applied', additions: missing.length, snapshotVersion: snap?.version || null }
    } catch (error) {
      if (snap?.version) await restore(userRoot, snap.version, { log }).catch(() => {})
      return { ok: false, error: String(error?.message || error).slice(0, 160), rolledBack: Boolean(snap?.version) }
    }
  })
}
