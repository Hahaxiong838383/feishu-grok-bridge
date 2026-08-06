#!/usr/bin/env node
import fs from 'node:fs/promises'

function arg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] || '' : ''
}

if (!process.argv.includes('--confirm-publish')) {
  console.error('refusing to publish without --confirm-publish')
  process.exit(2)
}

const file = arg('--file')
if (!file) {
  console.error('usage: node ops/publish-release-announcement.mjs --file <announcement.json> --confirm-publish')
  process.exit(2)
}

const base = String(process.env.H_CONTROL_URL || '').replace(/\/$/, '')
const token = String(process.env.H_CONTROL_TOKEN || '')
if (!base || token.length < 32) {
  console.error('H_CONTROL_URL or H_CONTROL_TOKEN missing')
  process.exit(2)
}

let announcement
try {
  announcement = JSON.parse(await fs.readFile(file, 'utf8'))
} catch (error) {
  console.error(`invalid announcement file: ${String(error?.message || error).slice(0, 120)}`)
  process.exit(2)
}

const response = await fetch(`${base}/internal/release-announcements/publish`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(announcement),
  signal: AbortSignal.timeout(15_000),
})
let body = null
try { body = await response.json() } catch { /* non-JSON */ }
if (!response.ok || !body?.ok) {
  console.error(`publish failed: ${body?.error || `HTTP ${response.status}`}`)
  process.exit(1)
}
console.log(JSON.stringify({
  ok: true,
  announcementId: body.announcement?.announcementId || '',
  created: Boolean(body.created),
}))
