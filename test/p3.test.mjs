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
import { Readable } from 'node:stream'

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
  prepareInboundAttachments,
} from '../lib/media-inbound.mjs'
import { toSandboxPath } from '../lib/sandbox.mjs'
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

async function testAttachmentBatch() {
  const parse = (type, value) => parseInboundContent({ message_type: type, content: JSON.stringify(value) })
  const file = key => ({ file_key: key, file_name: '同名.md', is_folder: false })
  const content = [[{ tag: 'text', text: '对比两份附件' }]]
  const post = { content, content_v2: content, files: [file('one'), file('two')] }
  const parsed = parse('post', post)
  assert.equal(parsed.text, '对比两份附件')
  assert.deepEqual(parsed.resources.map(item => item.fileKey), ['one', 'two'])
  assert.deepEqual(parse('post', { files: post.files }).resources, parsed.resources)
  assert.equal(parse('post', { content: [], content_v2: [[{ tag: 'md', text: '说明' }]], files: post.files }).text, '说明')
  ok('rich-text files sibling: caption once, both files even without caption')

  const inline = [[{ tag: 'img', image_key: 'picture' }, { tag: 'media', ...file('video') }, { tag: 'file', ...file('one') }]]
  const mixed = parse('post', { en_us: { content: inline, content_v2: inline, files: post.files } })
  assert.deepEqual(mixed.resources.map(item => [item.type, item.fileKey]), [['image','picture'],['file','video'],['file','one'],['file','two']])
  for (const type of ['file', 'audio', 'media']) assert.equal(parse(type, file('sample')).resources[0].type, 'file')
  assert.equal(parse('image', { image_key: 'img' }).resources[0].type, 'image')
  assert.equal(parse('post', { content: [[{ tag: 'a', href: 'https://example.invalid/', text: '链接' }]] }).resources.length, 0)
  ok('inline + files + v2 deduplicate; downloads use correct resource types')

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-attachment-batch-'))
  try {
    const cwd = path.join(root, 'workspace')
    const requests = []
    const options = { cwd, messageId: 'om_batch', pathForRunner: dest => toSandboxPath({ userRootHost: root, home: '/home/agent' }, dest),
      client: { im: { messageResource: { get: async req => {
        requests.push([req.path.message_id, req.path.file_key, req.params.type])
        return { getReadableStream: () => Readable.from([Buffer.from(req.path.file_key)]) }
      } } } } }
    const result = await prepareInboundAttachments(parsed, options)
    assert.equal(result.blockedReason, undefined)
    assert.deepEqual(requests, [['om_batch','one','file'],['om_batch','two','file']])
    assert.deepEqual(await Promise.all(result.files.map(item => fs.readFile(item.path,'utf8'))), ['one','two'])
    const prompt = formatMediaPrompt(result, parsed.text)
    assert.ok(result.files.every(item => prompt.includes(item.runnerPath) && item.runnerPath.startsWith('/home/agent/workspace/')))
    assert.ok(!prompt.includes(root))
    for (const [msgType, part, type] of [['image', { image_key: 'picture' }, 'image'], ['audio', file('audio'), 'file'], ['media', { ...file('video'), image_key: 'poster' }, 'file'], ['file', file('doc'), 'file']]) {
      const before = requests.length
      const single = await prepareInboundAttachments(parse(msgType, part), { ...options, messageId: 'om_' + msgType })
      assert.equal(single.files.length, 1)
      const key = part.file_key || part.image_key
      assert.deepEqual(requests.slice(before), [['om_' + msgType, key, type]])
      assert.equal(await fs.readFile(single.files[0].path, 'utf8'), key)
    }
    ok('official SDK streams → distinct files → both sandbox paths in prompt')

    const fail = await prepareInboundAttachments(parsed, { ...options, messageId: 'om_partial', maxBytes: 3,
      client: { im: { messageResource: { get: async req => ({ getReadableStream: () =>
        Readable.from(req.path.file_key === 'one' ? [Buffer.from('ok')] : [Buffer.from('ab'),Buffer.from('cd')]) }) } } } })
    assert.match(fail.blockedReason,/1\/2.*exceeds MEDIA_MAX_BYTES/)
    assert.deepEqual(fail.files, [])
    const files = await fs.readdir(path.join(path.dirname(path.dirname(result.files[0].path)), 'om_partial'))
    assert.deepEqual(files,['01-同名.md'])
    let attempts = 0
    for (const bad of [parse('post', { ...post, files: [file('ok'), { is_folder: true }] }), parse('file',{}), parse('merge_forward',{}), parse('sticker',{})]) {
      const rejected = await prepareInboundAttachments(bad, { ...options, client: { request: () => attempts++ } })
      assert.match(rejected.blockedReason,/未执行/)
    }
    assert.equal(attempts,0)
    ok('partial download never dispatches; oversized file removed; unsupported attachments never fetched')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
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
  await testAttachmentBatch()
  await testHealth()
  await testClassifyMediaMode()
  console.log(`\nAll ${n} P3 checks passed.`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
