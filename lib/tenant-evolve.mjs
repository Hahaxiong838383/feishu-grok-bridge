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

/**
 * 证据强度标注。2026-08-04 起必带：`recommendations()` 在零摩擦样本时会走兜底
 * 分支给一条通用套话，它和「近 7 天 4 次任务未完成」推出来的建议在卡片上**长得
 * 一模一样**，用户无从判断该不该采纳。把样本量和准备度摆到台面上，让人自己判。
 */
export function evidenceNote(score) {
  const total = Number(score?.metrics?.total || 0)
  const failed = Number(score?.metrics?.failed || 0)
  if (!total) {
    return '⚠️ 证据：**0 条任务样本**。这条是通用建议，不是从你的使用数据里长出来的——可以先不采纳，等积累了真实摩擦再评估。'
  }
  if (!score?.ready) {
    return `⚠️ 证据偏弱：近 7 天 ${total} 条任务、${failed} 次未顺利完成，准备度 ${score?.score ?? 0} 分（达到 3 分才算有明确改进方向）。这条偏通用，采纳与否你定。`
  }
  return `证据：近 7 天 ${total} 条任务、${failed} 次未顺利完成，准备度 ${score.score} 分——建议由这些真实摩擦推出。`
}

export function buildTenantDecisionPackage(score, { supersededAt = '' } = {}) {
  return {
    title: '🧬 助手自进化建议（请你拍板）',
    score: score.score,
    ready: Boolean(score.ready),
    reasons: score.reasons,
    recommendations: score.recommendations,
    metrics: score.metrics,
    evidence: evidenceNote(score),
    supersededAt: String(supersededAt || ''),
  }
}

export function formatTenantDecisionCard(pkg) {
  return [
    `准备度：**${pkg.score} 分**`,
    '',
    pkg.evidence || '',
    ...(pkg.supersededAt
      ? ['', `📌 你上一条**已接受但没点应用**的提案（${pkg.supersededAt.slice(0, 10)}）已被本次评估取代，那张旧卡的按钮不再生效；需要的话在这里重新走一遍。`]
      : []),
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
    evidence: {
      score: score.score,
      ready: Boolean(score.ready),
      // 证据弱不弱要跟着提案走：应用卡上还要再说一次，别只在建议卡上标过就算数
      weak: !score.ready,
      note: evidenceNote(score),
      reasons: score.reasons,
      metrics: score.metrics,
    },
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

/**
 * 新一轮评估会覆盖 `state.pending`，旧提案对应的卡片按钮从此 decisionId 不匹配、
 * 永远点不动（`resolveEvolveCardAction` 直接判「已过期」）。此前旧提案文件会一直
 * 停在 `pending`，看起来像还能用——用户那次「接受」被静默作废。这里把账记平：
 * 标 `superseded` 并回传时间，由新建议卡明确告诉用户旧的那条不作数了。
 * 只处理仍是 pending 的；已 applied/duplicate 的终态不动。
 * @returns {Promise<string>} 被作废提案的创建时间；没有可作废的返回空串。
 */
export async function supersedeTenantProposal(userRoot, decisionId, { by = '' } = {}) {
  let file
  try {
    file = proposalFile(userRoot, decisionId)
  } catch {
    return ''                       // decisionId 不合法：没有对应文件，无账可记
  }
  return withFileMutationQueue(file, async () => {
    const proposal = await readTenantEvolveProposal(userRoot, decisionId)
    if (!proposal || proposal.status !== 'pending') return ''
    proposal.status = 'superseded'
    proposal.completedAt = new Date().toISOString()
    proposal.supersededBy = String(by || '')
    await atomicWriteJson(file, proposal, { mode: 0o600 })
    return String(proposal.createdAt || '')
  })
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
