import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { atomicWriteJson, withFileMutationQueue } from '../control-plane/lib/file-mutation-queue.mjs'
import { taskSimilarity } from './skill-proposal-engine.mjs'

const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000
const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000

function safeId(value) {
  const id = String(value || '')
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) throw new Error('invalid proposal id')
  return id
}

function proposalFile(userRoot, id) {
  return path.join(userRoot, '.h-skill-proposals', `${safeId(id)}.json`)
}

function stateFile(userRoot) {
  return path.join(userRoot, '.h-skill-proposals', 'state.json')
}

export function createSkillActionGateway({ uid, userRoot, controlClient, log = () => {} } = {}) {
  async function create(input = {}) {
    const id = crypto.randomUUID().replaceAll('-', '').slice(0, 16)
    const proposal = {
      version: 1,
      id,
      uid: String(uid || ''),
      status: 'pending',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + PROPOSAL_TTL_MS).toISOString(),
      action: String(input.action || ''),
      patternId: String(input.patternId || ''),
      label: String(input.label || '').slice(0, 180),
      repeatCount: Number(input.repeatCount) || 0,
      taskIds: Array.isArray(input.taskIds) ? input.taskIds.slice(0, 10).map((item) => String(item).slice(0, 128)) : [],
      name: String(input.name || '').slice(0, 40),
      targetKey: String(input.targetKey || '').slice(0, 160),
      sourceKey: String(input.sourceKey || '').slice(0, 160),
      sourceSha: String(input.sourceSha || '').slice(0, 64),
      expectedSha: String(input.expectedSha || '').slice(0, 64),
      requesterOpenId: String(input.requesterOpenId || '').slice(0, 80),
      summaryZh: String(input.summaryZh || '').slice(0, 200),
      content: String(input.content || '').slice(0, 100 * 1024),
      matchScore: Number(input.matchScore) || 0,
    }
    const file = proposalFile(userRoot, id)
    await withFileMutationQueue(file, async () => {
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      await atomicWriteJson(file, proposal, { mode: 0o600 })
    })
    return proposal
  }

  async function read(id) {
    try {
      return JSON.parse(await fs.readFile(proposalFile(userRoot, id), 'utf8'))
    } catch {
      return null
    }
  }

  async function decide(id, decision, { operatorOpenId = '' } = {}) {
    const file = proposalFile(userRoot, id)
    return withFileMutationQueue(file, async () => {
      const proposal = await read(id)
      if (!proposal || proposal.status !== 'pending') {
        // 带回当前 status：调用方要区分「正在应用/已完成/已取消」，
        // 不能把刚成功的重复点击也回成「无法应用」（2026-08-06 真机反馈）。
        return { ok: false, error: 'proposal_not_pending', status: proposal?.status || 'missing' }
      }
      if (proposal.uid !== String(uid || '')) return { ok: false, error: 'proposal_tenant_mismatch' }
      if (!proposal.requesterOpenId || proposal.requesterOpenId !== String(operatorOpenId || '')) {
        return { ok: false, error: 'proposal_actor_mismatch' }
      }
      if (Date.parse(proposal.expiresAt || 0) <= Date.now()) {
        proposal.status = 'expired'
        proposal.completedAt = new Date().toISOString()
        await atomicWriteJson(file, proposal, { mode: 0o600 })
        return { ok: false, error: 'proposal_expired' }
      }
      if (decision === 'cancel') {
        proposal.status = 'cancelled'
        proposal.completedAt = new Date().toISOString()
        proposal.decidedBy = String(operatorOpenId || '').slice(0, 80)
        await atomicWriteJson(file, proposal, { mode: 0o600 })
        return { ok: true, status: 'cancelled', proposal }
      }
      if (decision !== 'apply') return { ok: false, error: 'bad_decision' }
      proposal.status = 'applying'
      proposal.decidedAt = new Date().toISOString()
      proposal.decidedBy = String(operatorOpenId || '').slice(0, 80)
      await atomicWriteJson(file, proposal, { mode: 0o600 })
      try {
        const result = proposal.action === 'use_existing'
          ? { ok: true, changed: false, key: proposal.targetKey, sha256: proposal.expectedSha || '' }
          : await controlClient.skillAction(uid, {
              action: proposal.action,
              proposalId: proposal.id,
              name: proposal.name,
              targetKey: proposal.targetKey,
              sourceKey: proposal.sourceKey,
              sourceSha: proposal.sourceSha,
              expectedSha: proposal.expectedSha,
              summaryZh: proposal.summaryZh,
              content: proposal.content,
            })
        proposal.status = result.changed === false ? 'unchanged' : 'applied'
        proposal.completedAt = new Date().toISOString()
        proposal.appliedKey = String(result.key || proposal.targetKey || '')
        proposal.appliedSha = String(result.sha256 || '')
        await atomicWriteJson(file, proposal, { mode: 0o600 })
        return { ok: true, status: proposal.status, proposal, result }
      } catch (error) {
        proposal.status = error?.status === 409 ? 'stale' : 'failed'
        proposal.completedAt = new Date().toISOString()
        proposal.error = String(error?.message || error).slice(0, 160)
        await atomicWriteJson(file, proposal, { mode: 0o600 })
        log('skill action fail', proposal.id, proposal.status, proposal.error)
        return { ok: false, error: proposal.status, detail: proposal.error, proposal }
      }
    })
  }

  async function canSuggest(patternId, { cooldownMs = COOLDOWN_MS, label = '' } = {}) {
    try {
      const state = JSON.parse(await fs.readFile(stateFile(userRoot), 'utf8'))
      const patterns = state?.patterns && typeof state.patterns === 'object' ? state.patterns : {}
      const related = Object.entries(patterns).filter(([key, item]) =>
        key === String(patternId || '') ||
        (label && item?.label && taskSimilarity(label, item.label) >= 0.55),
      )
      const last = Math.max(
        0,
        ...related.map(([, item]) => Date.parse(item?.suggestedAt || 0)).filter(Number.isFinite),
      )
      return last === 0 || Date.now() - last >= cooldownMs
    } catch {
      return true
    }
  }

  async function markSuggested(patternId, proposalId, { label = '' } = {}) {
    const file = stateFile(userRoot)
    return withFileMutationQueue(file, async () => {
      let state = { version: 1, patterns: {} }
      try {
        state = JSON.parse(await fs.readFile(file, 'utf8'))
      } catch {
        // first write
      }
      if (!state.patterns || typeof state.patterns !== 'object') state.patterns = {}
      state.patterns[String(patternId || '').slice(0, 64)] = {
        suggestedAt: new Date().toISOString(),
        proposalId: String(proposalId || '').slice(0, 80),
        label: String(label || '').slice(0, 180),
      }
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      await atomicWriteJson(file, state, { mode: 0o600 })
      return true
    })
  }

  return { create, read, decide, canSuggest, markSuggested }
}
