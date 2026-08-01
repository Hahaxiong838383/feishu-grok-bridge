#!/usr/bin/env node
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { verifyMiniAbPair } from '../lib/mini-ab-observer.mjs'

const exec = promisify(execFile)

function option(name, fallback) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : fallback
}

const durationMinutes = Math.max(0, Number(option('--duration-min', '30')) || 0)
const intervalSeconds = Math.max(5, Number(option('--interval-sec', '30')) || 30)
const devHost = option('--dev-host', process.env.H_DEV_SSH || 'dev198')
const miniHost = option('--mini-host', process.env.H_MINI_SSH || 'mini-pub')
const outputDir = path.resolve(
  option('--output-dir', process.env.H_ACCEPTANCE_DIR || 'workspace/.acceptance'),
)

async function remoteHealth(host, port) {
  const { stdout } = await exec(
    'ssh',
    [host, `curl -fsS --noproxy '*' http://127.0.0.1:${port}/healthz`],
    { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
  )
  return JSON.parse(stdout)
}

await fs.mkdir(outputDir, { recursive: true, mode: 0o700 })
const startedAt = Date.now()
const report = {
  v: 1,
  startedAt: new Date(startedAt).toISOString(),
  requestedDurationMinutes: durationMinutes,
  intervalSeconds,
  samples: [],
  ok: false,
}
const reportPath = path.join(outputDir, `mini-ab-soak-${startedAt}.json`)

async function persist() {
  const temp = `${reportPath}.tmp`
  await fs.writeFile(temp, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  await fs.rename(temp, reportPath)
}

try {
  do {
    const [dev, mini] = await Promise.all([
      remoteHealth(devHost, 18765),
      remoteHealth(miniHost, 18775),
    ])
    const sample = verifyMiniAbPair(dev, mini)
    report.samples.push(sample)
    await persist()
    if (Date.now() - startedAt >= durationMinutes * 60_000) break
    await new Promise((resolve) => setTimeout(resolve, intervalSeconds * 1000))
  } while (true)
  report.ok = true
  report.finishedAt = new Date().toISOString()
  await persist()
  console.log(JSON.stringify({
    ok: true,
    samples: report.samples.length,
    durationSeconds: Math.round((Date.now() - startedAt) / 1000),
    reportPath,
  }))
} catch (error) {
  report.error = String(error?.message || error).slice(0, 200)
  report.finishedAt = new Date().toISOString()
  await persist()
  console.error(JSON.stringify({ ok: false, error: report.error, reportPath }))
  process.exitCode = 1
}
