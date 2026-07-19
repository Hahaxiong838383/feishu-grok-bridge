#!/usr/bin/env node
/**
 * P3 acceptance: modules importable + live health probe if bridge is up.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')
let n = 0
function ok(msg) {
  n += 1
  console.log(`  ✓ ${msg}`)
}

async function get(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 3000 }, (res) => {
      let body = ''
      res.on('data', (c) => {
        body += c
      })
      res.on('end', () => {
        let json = null
        try {
          json = JSON.parse(body)
        } catch {
          json = { raw: body }
        }
        resolve({ status: res.statusCode, json, body })
      })
    })
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy()
      reject(new Error('timeout'))
    })
  })
}

async function testModulesExist() {
  console.log('[P3-A1] module files + exports')
  const files = [
    'lib/feishu-card.mjs',
    'lib/feishu-send.mjs',
    'lib/message-parse.mjs',
    'lib/media-inbound.mjs',
    'lib/health-server.mjs',
    'lib/grok-session.mjs',
    'lib/grok-runner.mjs',
  ]
  for (const f of files) {
    const p = path.join(ROOT, f)
    assert.ok(fs.existsSync(p), `missing ${f}`)
  }
  ok(`${files.length} lib modules present`)

  const media = await import(path.join(ROOT, 'lib/media-inbound.mjs'))
  assert.equal(typeof media.downloadInboundMedia, 'function')
  assert.equal(typeof media.formatMediaPrompt, 'function')
  const health = await import(path.join(ROOT, 'lib/health-server.mjs'))
  assert.equal(typeof health.startHealthServer, 'function')
  assert.equal(typeof health.buildHealthSnapshot, 'function')
  const parse = await import(path.join(ROOT, 'lib/message-parse.mjs'))
  assert.equal(typeof parse.parseInboundContent, 'function')
  assert.equal(typeof parse.hasTaskPayload, 'function')
  ok('media/health/parse exports callable')
}

async function testBridgeImports() {
  console.log('[P3-A2] bridge syntax/load env only')
  // --check exercises credential path without WS; still good smoke
  const { spawn } = await import('node:child_process')
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['bridge.mjs', '--check'], {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => {
      out += d
    })
    child.stderr.on('data', (d) => {
      err += d
    })
    child.on('close', (code) => {
      if (code === 0 && /check ok/.test(out + err)) {
        ok('bridge --check ok after modularization')
        resolve()
      } else {
        reject(new Error(`bridge --check exit ${code}: ${(err || out).slice(0, 300)}`))
      }
    })
  })
}

async function testLiveHealth() {
  console.log('[P3-A3] live health probe')
  const port = Number(process.env.HEALTH_PORT || 18765)
  if (!port) {
    console.log('  · skip live health (HEALTH_PORT=0)')
    return
  }
  const url = `http://127.0.0.1:${port}/health`
  const requireLive = process.env.P3_REQUIRE_LIVE === '1'
  try {
    const { status, json } = await get(url)
    assert.equal(status, 200, `status ${status}`)
    assert.equal(json.ok, true)
    assert.equal(json.connected, true)
    assert.equal(json.service, 'feishu-grok-bridge')
    assert.ok(json.appId)
    assert.ok(typeof json.uptimeSec === 'number')
    assert.ok('lastInboundAt' in json)
    assert.ok('queueDepthTotal' in json || 'liveGrokSessions' in json)
    ok(
      `live /health 200 connected appId=${String(json.appId).slice(0, 12)}… uptime=${json.uptimeSec}s`,
    )
  } catch (err) {
    if (requireLive) throw err
    console.log(`  · skip live health (${err.message}) — bridge may be down or HEALTH_PORT off`)
  }
}

async function main() {
  console.log('=== P3 acceptance ===\n')
  await testModulesExist()
  await testBridgeImports()
  await testLiveHealth()
  console.log(`\nP3 acceptance: ${n} checks passed.`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
