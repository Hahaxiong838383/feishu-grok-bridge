#!/usr/bin/env node
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { mcpCall, MEMORY_PROJECT, MEMORY_WORKSPACE } from '../lib/memory-sync.mjs'

const index = process.argv.indexOf('--uid')
const uid = index >= 0 ? process.argv[index + 1] : ''
if (!/^[A-Za-z0-9_.-]{1,64}$/.test(uid)) throw new Error('usage: --uid <uid>')

const memoryRoot = process.env.H_MEMORY_ROOT
const usersRoot = process.env.H_USERS_ROOT
if (!memoryRoot || !usersRoot) throw new Error('H_MEMORY_ROOT and H_USERS_ROOT are required')

const ports = JSON.parse(await fs.readFile(path.join(memoryRoot, 'ports.json'), 'utf8'))
const port = Number(ports[uid])
const tokenFile = path.join(memoryRoot, uid, 'auth.token')
const token = (await fs.readFile(tokenFile, 'utf8')).trim()
if (!Number.isFinite(port) || !token) throw new Error('memory instance metadata missing')

const api = await fetch(`http://127.0.0.1:${port}/api/v1/projects`, {
  headers: { Authorization: `Bearer ${token}` },
  signal: AbortSignal.timeout(5_000),
})
if (!api.ok) throw new Error(`memory service HTTP ${api.status}`)

const grokConfig = await fs.readFile(path.join(usersRoot, uid, '.grok', 'config.toml'), 'utf8')
if (!grokConfig.includes(`http://127.0.0.1:${port}/mcp`)) throw new Error('memory MCP URL missing')
if (!grokConfig.includes(`Authorization = "Bearer ${token}"`)) throw new Error('memory MCP auth missing')

async function walkMarkdown(dir, output = []) {
  let entries = []
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return output
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const target = path.join(dir, entry.name)
    if (entry.isDirectory()) await walkMarkdown(target, output)
    else if (entry.name.endsWith('.md')) output.push(target)
  }
  return output
}

const pages = await walkMarkdown(path.join(memoryRoot, uid, 'wiki'))
const memoryPages = pages.filter((file) => path.basename(file) === 'MEMORY.md')
if (pages.length === 0 || memoryPages.length < 2) throw new Error('migrated memory pages incomplete')

const nonce = `h-memory-probe-${crypto.randomUUID()}`
const probePath = `acceptance/${nonce}.md`
const mem = { port, token }
let queried = false
try {
  await mcpCall(mem, 'memory_write_page', {
    path: probePath,
    body: `# H Platform Memory Probe\n\n${nonce}`,
    tier: 'working',
    workspace: MEMORY_WORKSPACE,
    project: MEMORY_PROJECT,
  })
  const result = await mcpCall(mem, 'memory_query', {
    query: nonce,
    limit: 5,
    workspace: MEMORY_WORKSPACE,
    project: MEMORY_PROJECT,
  })
  queried = JSON.stringify(result).includes(nonce)
  if (!queried) throw new Error('memory query did not return probe')
} finally {
  await mcpCall(mem, 'memory_delete_page', {
    path: probePath,
    workspace: MEMORY_WORKSPACE,
    project: MEMORY_PROJECT,
  }).catch(() => {})
}

console.log(JSON.stringify({
  ok: true,
  serviceReady: true,
  mcpInjected: true,
  pageCount: pages.length,
  memoryPageCount: memoryPages.length,
  writeQueryDelete: queried,
}))
