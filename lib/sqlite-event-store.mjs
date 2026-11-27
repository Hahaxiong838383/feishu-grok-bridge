import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const SAFE_NAMESPACE = /^[a-z0-9][a-z0-9_.-]{0,63}$/i

function hashScope(scope) {
  const value = String(scope || '').trim()
  if (!value) throw new Error('sqlite event store requires scope')
  return crypto.createHash('sha256').update(value).digest('hex')
}

function safeNamespace(namespace) {
  const value = String(namespace || '').trim()
  if (!SAFE_NAMESPACE.test(value)) throw new Error('invalid sqlite event namespace')
  return value
}

function safeJson(value) {
  return JSON.stringify(value ?? null)
}

export async function openWalDatabase({ file, log = () => {}, required = false, privateDirectory = false } = {}) {
  const dbFile = file || process.env.H_SQLITE_STATE_FILE || path.join(process.cwd(), 'workspace', '.state', 'h-state.v1.sqlite')
  let DatabaseSync
  try {
    ;({ DatabaseSync } = await import('node:sqlite'))
  } catch (err) {
    if (required) throw err
    log('sqlite event store unavailable', String(err?.message || err).slice(0, 160))
    return null
  }

  await fs.mkdir(path.dirname(dbFile), { recursive: true, mode: 0o700 })
  if (privateDirectory) await fs.chmod(path.dirname(dbFile), 0o700).catch(() => {})
  const db = new DatabaseSync(dbFile)
  await fs.chmod(dbFile, 0o600).catch(() => {})
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
  `)
  return { db, file: dbFile }
}

export async function createSqliteEventStore({ file, log = () => {}, required = false } = {}) {
  const connection = await openWalDatabase({ file, log, required, privateDirectory: true })
  if (!connection) return null
  const { db, file: dbFile } = connection
  db.exec(`
    CREATE TABLE IF NOT EXISTS durable_events (
      namespace TEXT NOT NULL,
      scope_hash TEXT NOT NULL,
      seq INTEGER NOT NULL,
      event_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      created_at TEXT NOT NULL,
      record_json TEXT NOT NULL,
      PRIMARY KEY (namespace, scope_hash, seq),
      UNIQUE (namespace, scope_hash, event_id)
    );
    CREATE INDEX IF NOT EXISTS durable_events_lookup
      ON durable_events(namespace, scope_hash, event_type, seq);
  `)

  const selectLastSeq = db.prepare(
    'SELECT COALESCE(MAX(seq), 0) AS seq FROM durable_events WHERE namespace = ? AND scope_hash = ?',
  )
  const insertEvent = db.prepare(`
    INSERT INTO durable_events(namespace, scope_hash, seq, event_id, event_type, created_at, record_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
  const selectEvents = db.prepare(`
    SELECT seq, record_json FROM durable_events
    WHERE namespace = ? AND scope_hash = ? AND seq > ?
    ORDER BY seq ASC
  `)
  const selectOpenNamespaceEvents = db.prepare(`
    SELECT events.seq, events.record_json
    FROM durable_events events
    JOIN (
      SELECT scope_hash
      FROM durable_events
      WHERE namespace = ?
      GROUP BY scope_hash
      HAVING SUM(CASE WHEN event_type = ? THEN 1 ELSE 0 END) = 0
      ORDER BY MIN(created_at) ASC
      LIMIT ?
    ) open_scopes ON open_scopes.scope_hash = events.scope_hash
    WHERE events.namespace = ?
    ORDER BY events.created_at ASC, events.scope_hash ASC, events.seq ASC
  `)
  const countOpenNamespaceScopes = db.prepare(`
    SELECT COUNT(*) AS count
    FROM (
      SELECT scope_hash
      FROM durable_events
      WHERE namespace = ?
      GROUP BY scope_hash
      HAVING SUM(CASE WHEN event_type = ? THEN 1 ELSE 0 END) = 0
    ) open_scopes
  `)
  const selectEventId = db.prepare(`
    SELECT seq, record_json FROM durable_events
    WHERE namespace = ? AND scope_hash = ? AND event_id = ?
    LIMIT 1
  `)
  const countEvents = db.prepare(
    'SELECT COUNT(*) AS count FROM durable_events WHERE namespace = ? AND scope_hash = ?',
  )
  const deleteThrough = db.prepare(
    'DELETE FROM durable_events WHERE namespace = ? AND scope_hash = ? AND seq <= ?',
  )
  const countAll = db.prepare('SELECT COUNT(*) AS count FROM durable_events')

  function append(namespace, scope, event = {}) {
    const ns = safeNamespace(namespace)
    const scopeHash = hashScope(scope)
    const eventId = String(event.eventId || crypto.randomUUID()).slice(0, 128)
    const existing = selectEventId.get(ns, scopeHash, eventId)
    if (existing) return JSON.parse(existing.record_json)
    const createdAt = String(event.ts || new Date().toISOString())
    db.exec('BEGIN IMMEDIATE')
    try {
      const seq = Number(selectLastSeq.get(ns, scopeHash)?.seq || 0) + 1
      const record = { ...event, seq, eventId, ts: createdAt }
      insertEvent.run(ns, scopeHash, seq, eventId, String(event.type || 'event').slice(0, 96), createdAt, safeJson(record))
      db.exec('COMMIT')
      return record
    } catch (err) {
      db.exec('ROLLBACK')
      const duplicate = selectEventId.get(ns, scopeHash, eventId)
      if (duplicate) return JSON.parse(duplicate.record_json)
      throw err
    }
  }

  function read(namespace, scope, { afterSeq = 0 } = {}) {
    const ns = safeNamespace(namespace)
    const rows = selectEvents.all(ns, hashScope(scope), Math.max(0, Number(afterSeq) || 0))
    const events = []
    for (const row of rows) {
      try {
        events.push(JSON.parse(row.record_json))
      } catch {
        log('sqlite event store bad row', ns, `seq=${row.seq}`)
      }
    }
    return events
  }

  function readOpenScopes(namespace, terminalType, { limit = 10_000 } = {}) {
    const ns = safeNamespace(namespace)
    const terminal = String(terminalType || '').trim().slice(0, 96)
    if (!terminal) throw new Error('terminal event type is required')
    const rows = selectOpenNamespaceEvents.all(ns, terminal, Math.max(1, Math.min(100_000, Number(limit) || 10_000)), ns)
    const events = []
    for (const row of rows) {
      try {
        events.push(JSON.parse(row.record_json))
      } catch {
        log('sqlite event store bad open-scope row', ns, `seq=${row.seq}`)
      }
    }
    return events
  }

  function countOpenScopes(namespace, terminalType) {
    const ns = safeNamespace(namespace)
    const terminal = String(terminalType || '').trim().slice(0, 96)
    if (!terminal) throw new Error('terminal event type is required')
    return Number(countOpenNamespaceScopes.get(ns, terminal)?.count || 0)
  }

  function importEvents(namespace, scope, events = []) {
    let imported = 0
    for (const event of events) {
      if (!event || typeof event !== 'object') continue
      const before = count(namespace, scope)
      append(namespace, scope, event)
      if (count(namespace, scope) > before) imported += 1
    }
    return imported
  }

  function count(namespace, scope) {
    return Number(countEvents.get(safeNamespace(namespace), hashScope(scope))?.count || 0)
  }

  function compact(namespace, scope, { throughSeq = 0, checkpointEvent = null } = {}) {
    const ns = safeNamespace(namespace)
    const scopeHash = hashScope(scope)
    db.exec('BEGIN IMMEDIATE')
    try {
      if (checkpointEvent) {
        const seq = Number(selectLastSeq.get(ns, scopeHash)?.seq || 0) + 1
        const eventId = String(checkpointEvent.eventId || crypto.randomUUID()).slice(0, 128)
        const createdAt = String(checkpointEvent.ts || new Date().toISOString())
        const record = { ...checkpointEvent, seq, eventId, ts: createdAt }
        insertEvent.run(ns, scopeHash, seq, eventId, String(record.type || 'checkpoint').slice(0, 96), createdAt, safeJson(record))
      }
      const result = deleteThrough.run(ns, scopeHash, Math.max(0, Number(throughSeq) || 0))
      db.exec('COMMIT')
      return Number(result?.changes || 0)
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }

  function snapshot() {
    return {
      enabled: true,
      backend: 'node:sqlite',
      events: Number(countAll.get()?.count || 0),
    }
  }

  function close() {
    db.close()
  }

  log('sqlite event store ready', path.basename(dbFile))
  return { file: dbFile, append, read, readOpenScopes, countOpenScopes, importEvents, count, compact, snapshot, close }
}
