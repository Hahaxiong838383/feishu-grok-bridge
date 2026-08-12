import fs from 'node:fs/promises'

import { atomicWriteJson, withFileMutationQueue } from './file-mutation-queue.mjs'

const SOURCE_RECOMMENDATIONS = Object.freeze({
  'arxiv-official-rss-api': 'approve_for_shadow',
  'federal-register-api': 'approve_for_shadow',
  'github-approved-repository-releases': 'approve_for_shadow',
  'openalex-official-api': 'keep_paused',
  'world-bank-indicators-api': 'keep_paused',
  'unicef-data-sdmx-api': 'keep_paused',
  'sec-edgar-data-api': 'keep_paused',
  'nvd-cve-api': 'keep_paused',
})

const SOURCE_LABELS = Object.freeze({
  'arxiv-official-rss-api': 'arXiv 官方 RSS / API',
  'federal-register-api': 'Federal Register 官方 API',
  'github-approved-repository-releases': 'GitHub 白名单仓库 Releases',
  'openalex-official-api': 'OpenAlex 官方 API',
  'world-bank-indicators-api': 'World Bank Indicators API',
  'unicef-data-sdmx-api': 'UNICEF Data SDMX API',
  'sec-edgar-data-api': 'SEC EDGAR Data API',
  'nvd-cve-api': 'NVD CVE API',
})

const P003_APPROVE = new Set(['005', '007', '013', '026'])
const P003_REJECT = new Set(['019', '020', '021', '022', '023', '024', '031', '032', '034', '035', '036'])
const SOURCE_DECISIONS = new Set(['pending', 'approve_for_shadow', 'keep_paused'])
const P003_DECISIONS = new Set(['pending', 'approve_for_activation_proposal', 'keep_inactive', 'reject'])

function sourceItems() {
  return Object.entries(SOURCE_RECOMMENDATIONS).map(([key, recommendation]) => ({
    key,
    label: SOURCE_LABELS[key],
    recommendation,
    decision: 'pending',
    note: '',
    updatedAt: null,
  }))
}

function p003Recommendation(index) {
  if (P003_APPROVE.has(index)) return 'approve_for_activation_proposal'
  if (P003_REJECT.has(index)) return 'reject'
  return 'keep_inactive'
}

function p003Items() {
  return Array.from({ length: 36 }, (_, offset) => {
    const index = String(offset + 1).padStart(3, '0')
    return {
      key: `p003-impact-${index}`,
      label: `P003 传导关系 ${index}`,
      recommendation: p003Recommendation(index),
      decision: 'pending',
      activationStatus: 'inactive',
      note: '',
      updatedAt: null,
    }
  })
}

function initialState() {
  return {
    schemaVersion: 1,
    mode: 'engineering_simulation',
    sourceItems: sourceItems(),
    p003Items: p003Items(),
    updatedAt: null,
  }
}

function text(value, max = 500) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max)
}

function normalizeItem(candidate, baseline, decisions) {
  const decision = decisions.has(candidate?.decision) ? candidate.decision : 'pending'
  return {
    ...baseline,
    decision,
    note: text(candidate?.note),
    updatedAt: Number.isFinite(Date.parse(candidate?.updatedAt || '')) ? new Date(candidate.updatedAt).toISOString() : null,
  }
}

function normalizeState(raw) {
  const baseline = initialState()
  const sourceMap = new Map((Array.isArray(raw?.sourceItems) ? raw.sourceItems : []).map((item) => [item?.key, item]))
  const p003Map = new Map((Array.isArray(raw?.p003Items) ? raw.p003Items : []).map((item) => [item?.key, item]))
  return {
    ...baseline,
    sourceItems: baseline.sourceItems.map((item) => normalizeItem(sourceMap.get(item.key), item, SOURCE_DECISIONS)),
    p003Items: baseline.p003Items.map((item) => ({
      ...normalizeItem(p003Map.get(item.key), item, P003_DECISIONS),
      activationStatus: 'inactive',
    })),
    updatedAt: Number.isFinite(Date.parse(raw?.updatedAt || '')) ? new Date(raw.updatedAt).toISOString() : null,
  }
}

function summarize(state) {
  const sourceCompleted = state.sourceItems.filter((item) => item.decision !== 'pending').length
  const p003Completed = state.p003Items.filter((item) => item.decision !== 'pending').length
  return {
    sourceCompleted,
    sourceTotal: state.sourceItems.length,
    p003Completed,
    p003Total: state.p003Items.length,
    engineeringSimulationComplete: sourceCompleted === state.sourceItems.length && p003Completed === state.p003Items.length,
    productionApprovalEligible: false,
    productionGateSatisfied: false,
    productionGateReason: 'real_identity_review_and_system_uat_required',
  }
}

export function createCompanyOntologyApprovalStore(file, { now = () => new Date(), log = () => {} } = {}) {
  let state = initialState()

  async function saveUnlocked() {
    await atomicWriteJson(file, state, { mode: 0o600 })
    await fs.chmod(file, 0o600)
  }

  async function load() {
    return withFileMutationQueue(file, async () => {
      try {
        state = normalizeState(JSON.parse(await fs.readFile(file, 'utf8')))
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          log('company ontology approval load error', String(error?.message || error).slice(0, 120))
          throw error
        }
      }
      return snapshot()
    })
  }

  function snapshot() {
    return {
      schemaVersion: 1,
      mode: 'engineering_simulation',
      simulated: true,
      sourceItems: state.sourceItems.map((item) => ({ ...item })),
      p003Items: state.p003Items.map((item) => ({ ...item })),
      summary: summarize(state),
      updatedAt: state.updatedAt,
    }
  }

  async function mutate(fn) {
    return withFileMutationQueue(file, async () => {
      await fn()
      state.updatedAt = now().toISOString()
      await saveUnlocked()
      return snapshot()
    })
  }

  async function update({ kind, key, decision, note = '' } = {}) {
    const targetKind = text(kind, 20)
    const targetKey = text(key, 80)
    const targetDecision = text(decision, 80)
    const allowed = targetKind === 'source' ? SOURCE_DECISIONS : targetKind === 'p003' ? P003_DECISIONS : null
    if (!allowed) throw new Error('invalid approval kind')
    if (!allowed.has(targetDecision)) throw new Error('invalid simulated decision')
    return mutate(async () => {
      const list = targetKind === 'source' ? state.sourceItems : state.p003Items
      const item = list.find((entry) => entry.key === targetKey)
      if (!item) throw new Error('unknown approval item')
      item.decision = targetDecision
      item.note = text(note)
      item.updatedAt = now().toISOString()
      if (targetKind === 'p003') item.activationStatus = 'inactive'
    })
  }

  async function applyRecommendations() {
    return mutate(async () => {
      const at = now().toISOString()
      for (const item of [...state.sourceItems, ...state.p003Items]) {
        item.decision = item.recommendation
        item.updatedAt = at
        if ('activationStatus' in item) item.activationStatus = 'inactive'
      }
    })
  }

  async function reset() {
    return withFileMutationQueue(file, async () => {
      state = initialState()
      state.updatedAt = now().toISOString()
      await saveUnlocked()
      return snapshot()
    })
  }

  return { load, snapshot, update, applyRecommendations, reset }
}
