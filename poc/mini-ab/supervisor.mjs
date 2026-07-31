#!/usr/bin/env node
import fs from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildConfig, ensureRuntime } from './lib/config.mjs'
import { getJson } from './lib/http.mjs'

const config = await ensureRuntime(buildConfig())
const entry = fileURLToPath(new URL('./service-entry.mjs', import.meta.url))
const services = ['audit', 'tools', 'policy', 'gateway', 'router', 'metrics']
const children = new Map()
let stopping = false

await fs.writeFile(config.files.supervisorPid, `${process.pid}\n`, { mode: 0o600 })

function start(name) {
  const child = spawn(process.execPath, [...process.execArgv, entry, name], {
    env: { ...process.env, H_AB_SERVICE: name, H_AB_RUNTIME_ROOT: config.runtimeRoot },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  children.set(name, child)
  child.on('exit', (code, signal) => {
    children.delete(name)
    if (stopping) return
    process.stderr.write(`${new Date().toISOString()} service=${name} exited code=${code} signal=${signal}\n`)
    shutdown('child_exit', 1)
  })
}

async function waitHealthy(name, url, attempts = 60) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const result = await getJson(`${url}/healthz`, { timeoutMs: 500 })
      if (result.ok) return result
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`${name} did not become healthy`)
}

for (const name of services) {
  start(name)
  await waitHealthy(name, config.urls[name])
}

process.stdout.write(`${JSON.stringify({ ok: true, service: 'h-ab-supervisor', pid: process.pid, urls: config.urls })}\n`)

async function shutdown(reason, exitCode = 0) {
  if (stopping) return
  stopping = true
  process.stderr.write(`${new Date().toISOString()} supervisor shutdown reason=${reason}\n`)
  for (const child of children.values()) child.kill('SIGTERM')
  await Promise.all([...children.values()].map((child) => new Promise((resolve) => child.once('exit', resolve))))
  await fs.rm(config.files.supervisorPid, { force: true })
  process.exit(exitCode)
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
