#!/usr/bin/env node
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { runSqliteMaintenance } from '../lib/sqlite-maintenance.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dbFile = path.resolve(process.env.H_SQLITE_STATE_FILE || path.join(root, 'workspace', '.state', 'h-state.v1.sqlite'))
const backupDir = path.resolve(process.env.H_SQLITE_BACKUP_DIR || path.join(root, 'workspace', '.state', 'backups'))
const statusFile = path.resolve(process.env.H_SQLITE_MAINT_STATUS_FILE || path.join(root, 'workspace', '.state', 'maintenance-status.v1.json'))

const status = await runSqliteMaintenance({
  dbFile,
  backupDir,
  statusFile,
  retain: Number(process.env.H_SQLITE_BACKUP_RETAIN || 7),
  databaseWarnBytes: Number(process.env.H_SQLITE_DATABASE_WARN_BYTES || 512 * 1024 * 1024),
  walWarnBytes: Number(process.env.H_SQLITE_WAL_WARN_BYTES || 128 * 1024 * 1024),
  eventWarnCount: Number(process.env.H_SQLITE_EVENT_WARN_COUNT || 1_000_000),
  log: (...args) => console.error('[sqlite-maintenance]', ...args),
})

console.log(JSON.stringify(status))
if (status.integrity !== 'ok' || status.restoreIntegrity !== 'ok') process.exitCode = 1
