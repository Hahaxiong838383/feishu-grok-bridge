#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptsDir = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(scriptsDir, '..')

async function loadEnvFile(filePath) {
  const text = await fs.readFile(filePath, 'utf8')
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
}

const entryArg = String(process.argv[2] || '').trim()
if (!entryArg) throw new Error('entry module is required')

const envFile = path.resolve(process.env.H_ENV_FILE || path.join(projectRoot, '.env'))
await loadEnvFile(envFile)

const entryPath = path.resolve(projectRoot, entryArg)
if (entryPath !== projectRoot && !entryPath.startsWith(`${projectRoot}${path.sep}`)) {
  throw new Error('entry module must stay inside project root')
}

await import(pathToFileURL(entryPath).href)
