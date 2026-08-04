import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

function hash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
}

function iso(value, fallback = new Date().toISOString()) {
  const date = new Date(value || '')
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString()
}

function uniqueStrings(values = []) {
  return [...new Set(values.map((value) => String(value || '')).filter(Boolean))].sort()
}

export function summarizeArchitectureSnapshot(snapshot = {}) {
  return {
    revision: String(snapshot.revision || '').slice(0, 64),
    generatedAt: iso(snapshot.generatedAt),
    schemaVersion: Number(snapshot.schemaVersion || 0),
    controlVersion: String(snapshot.controlVersion || '').slice(0, 40),
    summary: {
      activeBots: Number(snapshot.summary?.activeBots || 0),
      activeLeases: Number(snapshot.summary?.activeLeases || 0),
      sitesReporting: Number(snapshot.summary?.sitesReporting || 0),
      sitesExpected: Number(snapshot.summary?.sitesExpected || 0),
      activeTasks: Number(snapshot.summary?.activeTasks || 0),
      waitingTasks: Number(snapshot.summary?.waitingTasks || 0),
      outboxPending: Number(snapshot.summary?.outboxPending || 0),
      orphanTotal: Number(snapshot.summary?.orphanTotal || 0),
    },
    components: (snapshot.components || []).map((item) => ({
      id: String(item.id || '').slice(0, 120),
      label: String(item.label || item.id || '').slice(0, 120),
      status: String(item.status || 'unknown').slice(0, 24),
      protocols: uniqueStrings(item.protocols),
      codeFiles: uniqueStrings(item.codeFiles).filter((file) => !path.isAbsolute(file) && !file.includes('..')),
    })).sort((a, b) => a.id.localeCompare(b.id)),
    protocols: (snapshot.protocols || []).map((item) => ({
      id: String(item.id || '').slice(0, 80),
      label: String(item.label || item.id || '').slice(0, 120),
      description: String(item.description || '').slice(0, 220),
    })).sort((a, b) => a.id.localeCompare(b.id)),
    drift: {
      status: String(snapshot.drift?.status || 'unknown').slice(0, 24),
      items: (snapshot.drift?.items || []).map((item) => ({
        id: String(item.id || '').slice(0, 160),
        severity: String(item.severity || 'attention').slice(0, 24),
        category: String(item.category || 'unknown').slice(0, 40),
        title: String(item.title || '').slice(0, 120),
        detail: String(item.detail || '').slice(0, 280),
      })).sort((a, b) => a.id.localeCompare(b.id)),
    },
  }
}

function diffLists(before = [], after = []) {
  const previous = new Set(before)
  const current = new Set(after)
  return {
    added: [...current].filter((item) => !previous.has(item)).sort(),
    removed: [...previous].filter((item) => !current.has(item)).sort(),
  }
}

export function diffArchitectureSnapshots(before, after) {
  if (!before) {
    return {
      fromRevision: '',
      toRevision: String(after?.revision || ''),
      hasChanges: false,
      componentAdded: [],
      componentRemoved: [],
      statusChanged: [],
      protocolChanged: [],
      codePathChanged: [],
      driftOpened: [],
      driftResolved: [],
    }
  }
  const previousComponents = new Map((before.components || []).map((item) => [item.id, item]))
  const currentComponents = new Map((after.components || []).map((item) => [item.id, item]))
  const componentAdded = [...currentComponents.values()].filter((item) => !previousComponents.has(item.id)).map((item) => ({ id: item.id, label: item.label }))
  const componentRemoved = [...previousComponents.values()].filter((item) => !currentComponents.has(item.id)).map((item) => ({ id: item.id, label: item.label }))
  const statusChanged = []
  const codePathChanged = []
  for (const [id, current] of currentComponents) {
    const previous = previousComponents.get(id)
    if (!previous) continue
    if (previous.status !== current.status) statusChanged.push({ id, label: current.label, from: previous.status, to: current.status })
    const paths = diffLists(previous.codeFiles, current.codeFiles)
    if (paths.added.length || paths.removed.length) codePathChanged.push({ id, label: current.label, ...paths })
  }
  const previousProtocols = new Map((before.protocols || []).map((item) => [item.id, item]))
  const currentProtocols = new Map((after.protocols || []).map((item) => [item.id, item]))
  const protocolChanged = []
  for (const [id, current] of currentProtocols) {
    const previous = previousProtocols.get(id)
    if (!previous) protocolChanged.push({ id, label: current.label, change: 'added' })
    else if (previous.label !== current.label || previous.description !== current.description) protocolChanged.push({ id, label: current.label, change: 'updated' })
  }
  for (const [id, previous] of previousProtocols) {
    if (!currentProtocols.has(id)) protocolChanged.push({ id, label: previous.label, change: 'removed' })
  }
  const previousDrift = new Map((before.drift?.items || []).filter((item) => item.severity !== 'info').map((item) => [item.id, item]))
  const currentDrift = new Map((after.drift?.items || []).filter((item) => item.severity !== 'info').map((item) => [item.id, item]))
  const driftOpened = [...currentDrift.values()].filter((item) => !previousDrift.has(item.id))
  const driftResolved = [...previousDrift.values()].filter((item) => !currentDrift.has(item.id))
  const result = {
    fromRevision: String(before.revision || ''),
    toRevision: String(after.revision || ''),
    componentAdded,
    componentRemoved,
    statusChanged,
    protocolChanged,
    codePathChanged,
    driftOpened,
    driftResolved,
  }
  return {
    ...result,
    hasChanges: Object.entries(result).some(([key, value]) => !key.endsWith('Revision') && Array.isArray(value) && value.length > 0),
  }
}

function emptyState() {
  return { schemaVersion: 1, entries: [], alerts: {}, audit: [] }
}

async function atomicWrite(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  await fs.chmod(tmp, 0o600)
  await fs.rename(tmp, file)
  await fs.chmod(file, 0o600)
}

export function createArchitectureHistoryStore(file, {
  log = () => {},
  maxEntries = 40,
  maxAudit = 120,
  cooldownMs = 15 * 60 * 1000,
  now = () => new Date(),
} = {}) {
  let state = emptyState()
  let loaded = false
  let mutation = Promise.resolve()

  async function load() {
    if (loaded) return view()
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
      state = {
        schemaVersion: 1,
        entries: Array.isArray(parsed.entries) ? parsed.entries.slice(-maxEntries) : [],
        alerts: parsed.alerts && typeof parsed.alerts === 'object' ? parsed.alerts : {},
        audit: Array.isArray(parsed.audit) ? parsed.audit.slice(-maxAudit) : [],
      }
      await fs.chmod(file, 0o600)
    } catch (error) {
      if (error?.code !== 'ENOENT') log('architecture history load error', String(error?.message || error).slice(0, 120))
      state = emptyState()
    }
    loaded = true
    return view()
  }

  function activeAlerts() {
    return Object.values(state.alerts || {}).filter((item) => item.active).sort((a, b) => b.severity.localeCompare(a.severity) || a.title.localeCompare(b.title))
  }

  function view(diff = diffArchitectureSnapshots(state.entries.at(-2), state.entries.at(-1)), events = []) {
    return {
      history: {
        entries: state.entries.slice(-12).reverse().map((item) => ({
          revision: item.revision,
          generatedAt: item.generatedAt,
          controlVersion: item.controlVersion,
          driftStatus: item.drift?.status || 'unknown',
        })),
        retained: state.entries.length,
        maxEntries,
      },
      diff,
      alerts: {
        current: activeAlerts(),
        recent: state.audit.slice(-20).reverse(),
        events,
        cooldownMs,
      },
    }
  }

  async function recordUnlocked(snapshot) {
    if (!loaded) await load()
    const current = summarizeArchitectureSnapshot(snapshot)
    const previous = state.entries.at(-1) || null
    let changed = false
    if (!previous || previous.revision !== current.revision) {
      state.entries.push(current)
      state.entries = state.entries.slice(-maxEntries)
      changed = true
    }
    const nowDate = now()
    const at = iso(nowDate)
    const nowMs = new Date(nowDate).getTime()
    const currentProblems = new Map((current.drift?.items || []).filter((item) => item.severity !== 'info').map((item) => [item.id, item]))
    const events = []
    for (const [id, item] of currentProblems) {
      const prior = state.alerts[id]
      if (prior?.active) continue
      const lastNotifiedAt = prior?.lastNotifiedAt ? new Date(prior.lastNotifiedAt).getTime() : 0
      const withinCooldown = prior && nowMs - lastNotifiedAt < cooldownMs
      const type = prior ? (withinCooldown ? 'reopened_suppressed' : 'reopened') : 'opened'
      const event = {
        id: hash({ id, type, at }),
        driftId: id,
        type,
        at,
        severity: item.severity,
        title: item.title,
        detail: item.detail,
        notify: type !== 'reopened_suppressed',
      }
      state.alerts[id] = {
        id,
        active: true,
        severity: item.severity,
        title: item.title,
        detail: item.detail,
        firstSeenAt: prior?.firstSeenAt || at,
        openedAt: at,
        resolvedAt: '',
        lastNotifiedAt: event.notify ? at : prior?.lastNotifiedAt || '',
      }
      events.push(event)
      state.audit.push(event)
      changed = true
    }
    for (const [id, prior] of Object.entries(state.alerts)) {
      if (!prior.active || currentProblems.has(id)) continue
      const event = {
        id: hash({ id, type: 'resolved', at }),
        driftId: id,
        type: 'resolved',
        at,
        severity: prior.severity,
        title: prior.title,
        detail: prior.detail,
        notify: true,
      }
      state.alerts[id] = { ...prior, active: false, resolvedAt: at }
      events.push(event)
      state.audit.push(event)
      changed = true
    }
    state.audit = state.audit.slice(-maxAudit)
    const currentStored = state.entries.at(-1) || current
    const previousStored = state.entries.length > 1 ? state.entries.at(-2) : null
    const diff = diffArchitectureSnapshots(previousStored, currentStored)
    if (changed) await atomicWrite(file, state)
    return { ...view(diff, events), changed }
  }

  async function record(snapshot) {
    const run = mutation.then(() => recordUnlocked(snapshot))
    mutation = run.catch(() => {})
    return run
  }

  return { load, record, view }
}
