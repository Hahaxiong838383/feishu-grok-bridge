#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import { ensureProfileScaffold } from '../lib/profile-files.mjs'

const usersRoot = process.env.H_USERS_ROOT || '/srv/h-platform/users'
const entries = await fs.readdir(usersRoot, { withFileTypes: true })
const users = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
const totals = {
  users: users.length,
  created: 0,
  migrated: 0,
  indexed: 0,
  mirrorsUpdated: 0,
  failed: 0,
}

for (const uid of users) {
  try {
    const result = await ensureProfileScaffold(uid)
    totals.created += result.created.length
    totals.migrated += result.migrated.length
    totals.indexed += result.indexed.length
    totals.mirrorsUpdated += result.mirrored ? 1 : 0
  } catch {
    totals.failed += 1
  }
}

process.stdout.write(`${JSON.stringify(totals)}\n`)
if (totals.failed) process.exitCode = 1
