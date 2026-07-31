#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import { createControlClient } from '../lib/control-client.mjs'

async function loadEnvFile(file) {
  try {
    const text = await fs.readFile(file, 'utf8')
    for (const line of text.split('\n')) {
      const value = line.trim()
      if (!value || value.startsWith('#')) continue
      const index = value.indexOf('=')
      if (index < 1) continue
      const key = value.slice(0, index).trim()
      let entry = value.slice(index + 1).trim()
      if ((entry.startsWith('"') && entry.endsWith('"')) || (entry.startsWith("'") && entry.endsWith("'"))) {
        entry = entry.slice(1, -1)
      }
      if (process.env[key] === undefined) process.env[key] = entry
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

await loadEnvFile(path.resolve(process.env.H_ENV_FILE || '.env'))

const args = process.argv.slice(2)
const get = (flag) => {
  const index = args.indexOf(flag)
  return index >= 0 ? String(args[index + 1] || '').trim() : ''
}
const uid = get('--uid')
const site = get('--site')
const expectedSite = get('--expected-site')
if (!uid || !site) throw new Error('usage: node scripts/h-app-placement.mjs --uid <uid> --site <site> [--expected-site <site>]')

const client = createControlClient({
  baseUrl: process.env.H_CONTROL_URL,
  token: process.env.H_CONTROL_TOKEN,
})
if (!client.enabled) throw new Error('H_CONTROL_URL/H_CONTROL_TOKEN required')
const result = await client.setAppPlacement(uid, site, expectedSite)
console.log(JSON.stringify(result))

