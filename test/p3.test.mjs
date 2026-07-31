#!/usr/bin/env node
/**
 * P3 unit tests: card helpers, message parse, media prompt, health server.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildStatusCard,
  normalizeForFeishuCard,
  preferCard,
  splitText,
} from '../lib/feishu-card.mjs'
import {
  extractText,
  hasTaskPayload,
  mentionsBot,
  parseInboundContent,
} from '../lib/message-parse.mjs'
import {
  downloadInboundMedia,
  formatMediaPrompt,
} from '../lib/media-inbound.mjs'
import {
  buildHealthSnapshot,
  createHealthState,
  startHealthServer,
} from '../lib/health-server.mjs'
import { classifyMode } from '../lib/grok-session.mjs'
import { createSessionQueue } from '../lib/session-queue.mjs'
import { createSessionRuntime } from '../lib/session-runtime.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
let n = 0
function ok(msg) {
  n += 1
  console.log(`  ✓ ${msg}`)
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = ''
        res.on('data', (c) => {
          body += c
        })
        res.on('end', () => {
          resolve({ status: res.statusCode, body: JSON.parse(body || '{}') })
        })
      })
      .on('error', reject)
  })
}

async function testCard() {
  console.log('feishu-card')
  assert.equal(splitText('a'.repeat(10), 5).length >= 2, true)
  const md = normalizeForFeishuCard('# Title\n\n| a | b |\n| - | - |\n| 1 | 2 |')
  assert.ok(md.includes('**Title**'))
  assert.ok(md.includes('```'))
  assert.equal(preferCard('short'), false)
  assert.equal(preferCard('a\nb\nc\n'.repeat(20)), true)
  const card = buildStatusCard({ title: 'T', body: 'hello', template: 'green' })
  assert.equal(card.header.template, 'green')
  ok('normalize + table + preferCard + buildStatusCard')
}

async function testMessageParse() {
  console.log('message-parse')
  assert.equal(
    extractText({ message_type: 'text', content: JSON.stringify({ text: ' hi ' }) }),
    'hi',
  )
  const img = parseInboundContent({
    message_type: 'image',
    content: JSON.stringify({ image_key: 'img_abc' }),
  })
  assert.equal(img.resources.length, 1)
  assert.equal(img.resources[0].type, 'image')
  assert.equal(img.resources[0].fileKey, 'img_abc')
  assert.equal(hasTaskPayload({ message_type: 'image', content: JSON.stringify({ image_key: 'x' }) }), true)
  assert.equal(
    hasTaskPayload({ message_type: 'text', content: JSON.stringify({ text: '' }) }),
    false,
  )
  assert.equal(
    mentionsBot(
      { mentions: [{ id: { open_id: 'ou_bot' } }] },
      'ou_bot',
    ),
    true,
  )
  assert.equal(
    mentionsBot(
      { mentions: [{ id: { open_id: 'ou_other' } }] },
      'ou_bot',
    ),
    false,
  )
  ok('text/image/hasTask/mentionsBot')
}

async function testMediaPrompt() {
  console.log('media-inbound prompt')
  const prompt = formatMediaPrompt(
    {
      files: [{ path: '/tmp/a.png', type: 'image', bytes: 12 }],
      errors: ['b: fail'],
    },
    '看这图',
  )
  assert.ok(prompt.includes('看这图'))
  assert.ok(prompt.includes('/tmp/a.png'))
  assert.ok(prompt.includes('下载失败') || prompt.includes('b: fail'))
  ok('formatMediaPrompt')

  // mock client download → buffer
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fgb-media-'))
  try {
    const client = {
      request: async () => Buffer.from('fake-png-bytes'),
    }
    const r = await downloadInboundMedia({
      client,
      messageId: 'om_test_1',
      resources: [{ type: 'image', fileKey: 'img_1', fileName: 'shot.png' }],
      cwd: dir,
      log: () => {},
    })
    assert.equal(r.files.length, 1)
    assert.ok(r.files[0].bytes > 0)
    const st = await fs.stat(r.files[0].path)
    assert.ok(st.isFile())
    ok('downloadInboundMedia mock buffer')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

async function testHealth() {
  console.log('health-server')
  const health = createHealthState({ connected: true, appId: 'cli_x', botOpenId: 'ou_b' })
  health.startedAt = Date.now() - 5000
  health.lastInboundAt = Date.now()
  const q = createSessionQueue({ maxParallel: 2 })
  const rt = createSessionRuntime()
  rt.markQueued('s1')

  const port = 19000 + Math.floor(Math.random() * 1000)
  const handle = await startHealthServer({
    port,
    host: '127.0.0.1',
    log: () => {},
    getSnapshot: () =>
      buildHealthSnapshot({
        health,
        sessionQueue: q,
        sessionRuntime: rt,
        liveGrokSessions: new Set(['a']),
        maxParallel: 2,
      }),
    isOk: (s) => Boolean(s.connected),
  })
  try {
    const { status, body } = await getJson(`http://127.0.0.1:${port}/health`)
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.equal(body.connected, true)
    assert.equal(body.appId, 'cli_x')
    assert.equal(body.liveGrokSessions, 1)
    assert.equal(body.activeSessions, 1)
    assert.ok(body.uptimeSec >= 0)

    rt.unmarkQueued('s1')
    assert.equal(buildHealthSnapshot({ health, sessionRuntime: rt }).activeSessions, 0)
    rt.bumpGeneration('idle-session')
    assert.equal(buildHealthSnapshot({ health, sessionRuntime: rt }).activeSessions, 0)
    rt.markQueued('busy-session')
    const busy = buildHealthSnapshot({ health, sessionRuntime: rt })
    assert.equal(busy.activeSessions, 1)
    assert.equal(busy.queueDepthTotal, 1)
    rt.unmarkQueued('busy-session')
    assert.equal(buildHealthSnapshot({ health, sessionRuntime: rt }).activeSessions, 0)

    health.connected = false
    const bad = await getJson(`http://127.0.0.1:${port}/health`)
    assert.equal(bad.status, 503)
    assert.equal(bad.body.ok, false)
    ok('health 200/503 + snapshot fields')
  } finally {
    await handle.close()
  }
}

async function testClassifyMediaMode() {
  console.log('classifyMode media')
  const m = classifyMode(
    '请查看\n【用户通过飞书发送的附件（已下载到本地，可用 Read/Bash 打开）】\n- 图片: `/x/.inbound-media/a.png`',
  )
  assert.equal(m.mode, 'full')
  ok('media prompt forces full mode')
}

async function main() {
  console.log('P3 unit tests')
  await testCard()
  await testMessageParse()
  await testMediaPrompt()
  await testHealth()
  await testClassifyMediaMode()
  console.log(`\nAll ${n} P3 checks passed.`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
