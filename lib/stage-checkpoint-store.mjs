import { createHash, randomUUID } from 'node:crypto'
import { openWalDatabase } from './sqlite-event-store.mjs'

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function fail(code) {
  throw Object.assign(new Error(code), { code })
}

function taskKey({ tenantId, scope, taskId }) {
  const parts = [tenantId, scope, taskId]
  if (!parts.every(nonempty)) fail('invalid_identity')
  return digest(parts)
}

function manifest(items) {
  if (!Array.isArray(items) || !items.length) fail('invalid_items')
  const ids = new Set()
  return Array.from(items, item => {
    if (!item || ![item.id, item.source, item.text].every(nonempty) || ids.has(item.id)) fail('invalid_items')
    ids.add(item.id)
    const { id, source, text } = item
    return { id, source, text, fingerprint: digest([id, source, text]) }
  })
}

function plan(items, effectKey = null) {
  if (!(effectKey === null || nonempty(effectKey))) fail('invalid_effect_key')
  const inputs = manifest(items)
  return {
    items: inputs, fingerprint: digest(inputs), hashes: [], effectKey,
    intent: null, receipt: null, phase: 'open', token: null, expires: 0,
  }
}

function batches(items) {
  const count = Math.min(3, items.length)
  return Array.from({ length: count }, (_, index) =>
    items.slice(Math.floor(index * items.length / count), Math.floor((index + 1) * items.length / count)))
}

function validateRows(inputs, rows) {
  if (!Array.isArray(rows) || rows.length !== inputs.length) fail('invalid_coverage')
  const byId = new Map(Array.from(rows, row => [row?.id, row]))
  return inputs.map(({ id, source, text, fingerprint }) => {
    const row = byId.get(id)
    if (!row || (row.source !== undefined && row.source !== source) ||
        (row.fingerprint !== undefined && row.fingerprint !== fingerprint) ||
        !nonempty(row.value) || !nonempty(row.evidence) || !text.includes(row.evidence)) fail('invalid_evidence')
    return { id, source, fingerprint, value: row.value, evidence: row.evidence }
  })
}

export async function createStageCheckpointStore({ file } = {}) {
  if (!nonempty(file) || file === ':memory:' || file.startsWith('file:')) fail('explicit_database_path_required')
  const { db } = await openWalDatabase({ file, required: true })
  if (db.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal') {
    db.close()
    fail('wal_required')
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS pilot_tasks_v1 (
      task_key TEXT PRIMARY KEY, revision INTEGER NOT NULL, version INTEGER NOT NULL, state TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pilot_artifacts_v1 (
      task_key TEXT NOT NULL, revision INTEGER NOT NULL, batch INTEGER NOT NULL, artifact TEXT NOT NULL,
      PRIMARY KEY(task_key, revision, batch)
    );
  `)
  const read = db.prepare('SELECT * FROM pilot_tasks_v1 WHERE task_key=?')
  const insert = db.prepare('INSERT INTO pilot_tasks_v1 VALUES (?, ?, 0, ?)')
  const update = db.prepare('UPDATE pilot_tasks_v1 SET revision=?, version=version+1, state=? WHERE task_key=? AND revision=? AND version=?')
  const artifact = db.prepare('SELECT artifact FROM pilot_artifacts_v1 WHERE task_key=? AND revision=? AND batch=?')
  const addArtifact = db.prepare('INSERT INTO pilot_artifacts_v1 VALUES (?, ?, ?, ?)')

  function atomic(body) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = body()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function save(row, state, revision = row.revision) {
    if (!update.run(revision, JSON.stringify(state), row.task_key, row.revision, row.version).changes) fail('stale')
    return { key: row.task_key, revision, version: row.version + 1, token: state.token }
  }

  function validated(row, state) {
    let inputs
    try { inputs = manifest(state.items) } catch { fail('invalid_manifest') }
    if (digest(inputs) !== state.fingerprint || digest(state.items) !== state.fingerprint) fail('invalid_manifest')
    const groups = batches(inputs)
    if (!Array.isArray(state.hashes) || state.hashes.length > groups.length) fail('invalid_artifact')
    const results = state.hashes.flatMap((hash, index) => {
      const data = artifact.get(row.task_key, row.revision, index)
      if (!data) fail('missing_artifact')
      let rows
      try { rows = JSON.parse(data.artifact) } catch { fail('invalid_artifact') }
      if (digest(rows) !== hash || digest(validateRows(groups[index], rows)) !== hash) fail('invalid_artifact')
      return rows
    })
    if ((state.phase === 'completed' || state.intent) && results.length !== inputs.length) fail('invalid_coverage')
    if (state.phase === 'completed' && state.effectKey && (!state.intent || !state.receipt)) fail('missing_receipt')
    return { groups, results }
  }

  function acquire({ tenantId, scope, taskId, revision = 1, items, effectKey, allowlist = [], leaseMs = 180000 }) {
    const key = taskKey({ tenantId, scope, taskId })
    if (!Number.isSafeInteger(revision) || revision < 1) fail('invalid_revision')
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1 || leaseMs > 86400000) fail('invalid_lease')
    const enabled = Array.isArray(allowlist) && allowlist.some(entry => entry?.tenantId === tenantId && entry.scope === scope)
    return atomic(() => {
      let row = read.get(key)
      if (!row) {
        if (!enabled) return { status: 'legacy' }
        if (revision !== 1) return { status: 'revision_conflict' }
        insert.run(key, revision, JSON.stringify(plan(items, effectKey)))
        row = read.get(key)
      }
      if (row.revision !== revision) return { status: 'revision_conflict' }
      const state = JSON.parse(row.state)
      if ((items !== undefined && digest(manifest(items)) !== state.fingerprint) ||
          (effectKey !== undefined && effectKey !== state.effectKey)) return { status: 'input_conflict' }
      if (state.phase === 'cancelled') return { status: 'cancelled' }
      const { groups, results } = validated(row, state)
      if (state.phase === 'completed') return { status: 'completed', results, receipt: state.receipt }
      if (!enabled) return { status: 'frozen' }
      if (state.token && state.expires > Date.now()) return { status: 'busy' }
      state.token = randomUUID()
      state.leaseMs = leaseMs
      state.expires = Date.now() + leaseMs
      return {
        status: 'claimed', lease: save(row, state), groups, next: state.hashes.length,
        effectKey: state.effectKey, intent: state.intent, results,
      }
    })
  }

  function fenced(lease, body) {
    return atomic(() => {
      const row = read.get(lease.key)
      if (!row || row.revision !== lease.revision || row.version !== lease.version) fail('stale')
      const state = JSON.parse(row.state)
      if (!lease.token || state.phase !== 'open' || state.token !== lease.token || state.expires <= Date.now()) fail('stale')
      return body(row, state)
    })
  }

  function saveBatch(lease, index, rows) {
    return fenced(lease, (row, state) => {
      const { groups } = validated(row, state)
      if (index !== state.hashes.length || !groups[index] || state.intent) fail('stale')
      const verified = validateRows(groups[index], rows)
      addArtifact.run(lease.key, lease.revision, index, JSON.stringify(verified))
      state.hashes.push(digest(verified))
      state.expires = Date.now() + state.leaseMs
      return save(row, state)
    })
  }

  function prepareEffect(lease) {
    return fenced(lease, (row, state) => {
      const { results } = validated(row, state)
      if (results.length !== state.items.length || !state.effectKey || state.intent) fail('invalid_intent')
      state.intent = digest([lease.key, lease.revision, state.fingerprint, state.effectKey, state.hashes])
      state.expires = Date.now() + state.leaseMs
      return { lease: save(row, state), operationKey: state.intent, results }
    })
  }

  function finish(lease, ack) {
    return fenced(lease, (row, state) => {
      const { results } = validated(row, state)
      if (results.length !== state.items.length) fail('invalid_coverage')
      if (state.effectKey) {
        if (!state.intent || ack?.status !== 'applied' || ack.operationKey !== state.intent || !nonempty(ack.receipt)) fail('unknown_effect')
        state.receipt = ack.receipt
      }
      state.phase = 'completed'
      state.token = null
      state.expires = 0
      save(row, state)
      return { status: 'completed', results, receipt: state.receipt }
    })
  }

  function release(lease) {
    return fenced(lease, (row, state) => {
      state.token = null
      state.expires = 0
      save(row, state)
    })
  }

  function view(row) {
    if (!row) return null
    const state = JSON.parse(row.state)
    const { results } = validated(row, state)
    return {
      revision: row.revision, version: row.version, phase: state.phase,
      fingerprint: state.fingerprint, verifiedItems: results.length, verifiedBatches: state.hashes.length,
      pendingEffect: !!state.intent && !state.receipt,
    }
  }

  function inspect(identity) {
    return atomic(() => view(read.get(taskKey(identity))))
  }

  function change(request, cancel) {
    return atomic(() => {
      const row = read.get(taskKey(request))
      if (!row || row.version !== request.version || row.revision !== request.revision) fail('stale')
      const state = JSON.parse(row.state)
      if (state.phase !== 'open' || state.intent) fail('change_blocked')
      if (cancel) {
        state.phase = 'cancelled'
        state.token = null
        state.expires = 0
        save(row, state)
      } else {
        save(row, plan(request.items, request.effectKey === undefined ? state.effectKey : request.effectKey), row.revision + 1)
      }
      return view(read.get(row.task_key))
    })
  }

  return {
    acquire, saveBatch, prepareEffect, finish, release, inspect,
    revise: request => change(request, false), cancel: request => change(request, true), close: () => db.close(),
  }
}
