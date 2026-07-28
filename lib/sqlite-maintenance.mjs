import fs from 'node:fs/promises'
import path from 'node:path'

function safeNumber(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : fallback
}

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

async function statBytes(file) {
  try {
    return (await fs.stat(file)).size
  } catch (error) {
    if (error?.code === 'ENOENT') return 0
    throw error
  }
}

async function atomicWriteJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await fs.chmod(path.dirname(file), 0o700).catch(() => {})
  const temporary = `${file}.${process.pid}.tmp`
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  await fs.chmod(temporary, 0o600)
  await fs.rename(temporary, file)
  await fs.chmod(file, 0o600)
}

function integrityValue(rows = []) {
  return rows.map((row) => String(row.integrity_check || Object.values(row)[0] || '')).join(',') || 'unknown'
}

function compactTimestamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

async function rotateBackups(backupDir, retain) {
  const entries = await fs.readdir(backupDir, { withFileTypes: true })
  const backups = []
  for (const entry of entries) {
    if (!entry.isFile() || !/^h-state-\d{8}T\d{6}Z\.sqlite$/.test(entry.name)) continue
    const file = path.join(backupDir, entry.name)
    backups.push({ file, mtimeMs: (await fs.stat(file)).mtimeMs })
  }
  backups.sort((left, right) => right.mtimeMs - left.mtimeMs)
  for (const backup of backups.slice(Math.max(1, retain))) await fs.unlink(backup.file)
  return backups.slice(0, Math.max(1, retain)).length
}

async function acquireLock(file, nowMs, staleMs) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  try {
    const handle = await fs.open(file, 'wx', 0o600)
    await handle.writeFile(`${process.pid}\n${nowMs}\n`)
    return handle
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    const age = nowMs - (await fs.stat(file)).mtimeMs
    if (age <= staleMs) {
      const busy = new Error('sqlite maintenance already running')
      busy.code = 'MAINTENANCE_LOCKED'
      throw busy
    }
    await fs.unlink(file).catch(() => {})
    const handle = await fs.open(file, 'wx', 0o600)
    await handle.writeFile(`${process.pid}\n${nowMs}\n`)
    return handle
  }
}

export async function readSqliteMaintenanceStatus(file) {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
    return {
      checkedAt: String(parsed.checkedAt || '').slice(0, 40),
      integrity: String(parsed.integrity || 'unknown').slice(0, 32),
      backupAt: String(parsed.backupAt || '').slice(0, 40),
      restoreDrillAt: String(parsed.restoreDrillAt || '').slice(0, 40),
      checkpointAt: String(parsed.checkpointAt || '').slice(0, 40),
      databaseBytes: safeNumber(parsed.databaseBytes),
      walBytes: safeNumber(parsed.walBytes),
      events: safeNumber(parsed.events),
      alert: Boolean(parsed.alert),
      alertReason: String(parsed.alertReason || '').slice(0, 160),
    }
  } catch (error) {
    return {
      checkedAt: '', integrity: error?.code === 'ENOENT' ? 'unknown' : 'status_error',
      backupAt: '', restoreDrillAt: '', checkpointAt: '', databaseBytes: 0, walBytes: 0,
      events: 0, alert: error?.code !== 'ENOENT', alertReason: error?.code === 'ENOENT' ? '' : '状态文件不可读',
    }
  }
}

export async function runSqliteMaintenance({
  dbFile,
  backupDir,
  statusFile,
  retain = 7,
  databaseWarnBytes = 512 * 1024 * 1024,
  walWarnBytes = 128 * 1024 * 1024,
  eventWarnCount = 1_000_000,
  staleLockMs = 2 * 60 * 60 * 1000,
  now = () => new Date(),
  log = () => {},
} = {}) {
  if (!dbFile || !backupDir || !statusFile) throw new Error('sqlite maintenance requires dbFile, backupDir, and statusFile')
  const checked = now()
  const checkedAt = checked.toISOString()
  const lockFile = `${statusFile}.lock`
  let lock = null
  let database = null
  let backupFile = ''
  let drillFile = ''
  let writeStatus = true
  const status = {
    checkedAt,
    integrity: 'unknown',
    backupAt: '',
    restoreDrillAt: '',
    checkpointAt: '',
    databaseBytes: 0,
    walBytes: 0,
    events: 0,
    backupBytes: 0,
    restoreIntegrity: 'unknown',
    checkpointBusy: 0,
    alert: false,
    alertReason: '',
    lastErrorCode: '',
  }
  try {
    lock = await acquireLock(lockFile, checked.getTime(), staleLockMs)
    const { DatabaseSync } = await import('node:sqlite')
    await fs.stat(dbFile).catch((error) => {
      if (error?.code === 'ENOENT') throw Object.assign(new Error('sqlite state file missing'), { code: 'SQLITE_STATE_MISSING' })
      throw error
    })
    await fs.mkdir(backupDir, { recursive: true, mode: 0o700 })
    await fs.chmod(backupDir, 0o700)
    database = new DatabaseSync(dbFile, { readOnly: false })
    database.exec('PRAGMA busy_timeout = 10000;')
    status.integrity = integrityValue(database.prepare('PRAGMA integrity_check').all())
    status.events = Number(database.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='durable_events'").get()?.count || 0)
      ? Number(database.prepare('SELECT COUNT(*) AS count FROM durable_events').get()?.count || 0)
      : 0
    if (status.integrity !== 'ok') throw Object.assign(new Error('sqlite integrity check failed'), { code: 'SQLITE_INTEGRITY_FAILED' })

    const checkpoint = database.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() || {}
    status.checkpointAt = checkedAt
    status.checkpointBusy = safeNumber(checkpoint.busy ?? checkpoint[0])
    database.exec('PRAGMA optimize;')

    const stamp = compactTimestamp(checked)
    backupFile = path.join(backupDir, `h-state-${stamp}.sqlite`)
    const temporaryBackup = `${backupFile}.${process.pid}.tmp`
    await fs.unlink(temporaryBackup).catch(() => {})
    database.exec(`VACUUM INTO ${sqlString(temporaryBackup)}`)
    await fs.chmod(temporaryBackup, 0o600)
    await fs.rename(temporaryBackup, backupFile)
    await fs.chmod(backupFile, 0o600)
    status.backupAt = checkedAt
    status.backupBytes = await statBytes(backupFile)

    drillFile = path.join(backupDir, `.restore-drill-${process.pid}.sqlite`)
    await fs.copyFile(backupFile, drillFile)
    await fs.chmod(drillFile, 0o600)
    const drill = new DatabaseSync(drillFile, { readOnly: true })
    try {
      status.restoreIntegrity = integrityValue(drill.prepare('PRAGMA integrity_check').all())
      const drillEvents = Number(drill.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='durable_events'").get()?.count || 0)
        ? Number(drill.prepare('SELECT COUNT(*) AS count FROM durable_events').get()?.count || 0)
        : 0
      if (status.restoreIntegrity !== 'ok' || drillEvents !== status.events) {
        throw Object.assign(new Error('sqlite restore drill mismatch'), { code: 'SQLITE_RESTORE_DRILL_FAILED' })
      }
    } finally {
      drill.close()
    }
    status.restoreDrillAt = checkedAt
    await fs.unlink(drillFile)
    drillFile = ''
    await rotateBackups(backupDir, Math.max(1, Number(retain) || 7))

    status.databaseBytes = await statBytes(dbFile)
    status.walBytes = await statBytes(`${dbFile}-wal`)
    const reasons = []
    if (status.checkpointBusy > 0) reasons.push('WAL checkpoint busy')
    if (status.databaseBytes >= safeNumber(databaseWarnBytes, Infinity)) reasons.push('数据库容量超过阈值')
    if (status.walBytes >= safeNumber(walWarnBytes, Infinity)) reasons.push('WAL 容量超过阈值')
    if (status.events >= safeNumber(eventWarnCount, Infinity)) reasons.push('事件数量超过阈值')
    status.alert = reasons.length > 0
    status.alertReason = reasons.join('；')
  } catch (error) {
    if (error?.code === 'MAINTENANCE_LOCKED') {
      writeStatus = false
      Object.assign(status, await readSqliteMaintenanceStatus(statusFile))
      return status
    }
    status.databaseBytes = await statBytes(dbFile).catch(() => 0)
    status.walBytes = await statBytes(`${dbFile}-wal`).catch(() => 0)
    status.alert = true
    status.lastErrorCode = String(error?.code || 'SQLITE_MAINTENANCE_FAILED').slice(0, 64)
    status.alertReason = status.integrity !== 'ok' && status.integrity !== 'unknown'
      ? 'SQLite 完整性检查失败'
      : String(error?.code === 'MAINTENANCE_LOCKED' ? '维护任务仍在运行' : 'SQLite 维护失败').slice(0, 160)
    log('sqlite maintenance fail', status.lastErrorCode)
  } finally {
    database?.close?.()
    if (drillFile) await fs.unlink(drillFile).catch(() => {})
    if (writeStatus) await atomicWriteJson(statusFile, status)
    if (lock) await lock.close().catch(() => {})
    if (lock) await fs.unlink(lockFile).catch(() => {})
  }
  return status
}
