import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { runSqliteMaintenance, readSqliteMaintenanceStatus } from '../lib/sqlite-maintenance.mjs'
import { createSqliteEventStore } from '../lib/sqlite-event-store.mjs'

test('SQLite 维护执行完整性、在线备份、恢复演练、轮换与 0600 状态', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-sqlite-maint-'))
  const dbFile = path.join(root, 'state', 'h-state.sqlite')
  const backupDir = path.join(root, 'backups')
  const statusFile = path.join(root, 'state', 'maintenance.json')
  const store = await createSqliteEventStore({ file: dbFile, required: true })
  store.append('tasks', 'scope', { eventId: 'one', type: 'accepted' })
  store.close()
  const status = await runSqliteMaintenance({
    dbFile,
    backupDir,
    statusFile,
    databaseWarnBytes: 1,
    walWarnBytes: Number.MAX_SAFE_INTEGER,
    eventWarnCount: Number.MAX_SAFE_INTEGER,
    now: () => new Date('2026-07-28T12:00:00.000Z'),
  })
  assert.equal(status.integrity, 'ok')
  assert.equal(status.restoreIntegrity, 'ok')
  assert.equal(status.events, 1)
  assert.equal(status.alert, true)
  assert.match(status.alertReason, /数据库容量/)
  assert.equal((await fs.stat(statusFile)).mode & 0o777, 0o600)
  const backups = await fs.readdir(backupDir)
  assert.deepEqual(backups.filter((name) => name.endsWith('.sqlite')), ['h-state-20260728T120000Z.sqlite'])
  assert.equal((await fs.stat(path.join(backupDir, backups[0]))).mode & 0o777, 0o600)
  assert.deepEqual(await readSqliteMaintenanceStatus(statusFile), {
    checkedAt: '2026-07-28T12:00:00.000Z', integrity: 'ok', backupAt: '2026-07-28T12:00:00.000Z',
    restoreDrillAt: '2026-07-28T12:00:00.000Z', checkpointAt: '2026-07-28T12:00:00.000Z',
    databaseBytes: status.databaseBytes, walBytes: status.walBytes, events: 1, alert: true,
    alertReason: '数据库容量超过阈值',
  })
})

test('SQLite 文件损坏时生成可读告警状态而不伪造成功备份', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-sqlite-corrupt-'))
  const dbFile = path.join(root, 'bad.sqlite')
  const statusFile = path.join(root, 'maintenance.json')
  await fs.writeFile(dbFile, 'not a database', { mode: 0o600 })
  const status = await runSqliteMaintenance({
    dbFile,
    backupDir: path.join(root, 'backups'),
    statusFile,
    now: () => new Date('2026-07-28T12:01:00.000Z'),
  })
  assert.equal(status.alert, true)
  assert.equal(status.backupAt, '')
  assert.notEqual(status.lastErrorCode, '')
  assert.equal((await readSqliteMaintenanceStatus(statusFile)).alert, true)
})

test('SQLite 路径配错时不得静默创建空库并伪报健康', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-sqlite-missing-'))
  const dbFile = path.join(root, 'missing.sqlite')
  const statusFile = path.join(root, 'maintenance.json')
  const status = await runSqliteMaintenance({
    dbFile,
    backupDir: path.join(root, 'backups'),
    statusFile,
    now: () => new Date('2026-07-28T12:02:00.000Z'),
  })
  assert.equal(status.alert, true)
  assert.equal(status.lastErrorCode, 'SQLITE_STATE_MISSING')
  await assert.rejects(fs.stat(dbFile), { code: 'ENOENT' })
})
