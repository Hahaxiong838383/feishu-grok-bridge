import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

function run(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [new URL('../ops/publish-release-announcement.mjs', import.meta.url).pathname, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

test('公告发布工具必须显式确认，真 HTTP 发布且不输出控制面 Token', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-release-publish-'))
  const file = path.join(root, 'announcement.json')
  await fs.writeFile(file, JSON.stringify({
    announcementId: 'release-publisher-test',
    title: '我要吐槽',
    purpose: '完成卡增加反馈入口',
    expectedEffect: '点击后直接打开反馈表单',
  }))
  const token = 'publisher-test-token-0123456789-should-not-leak'
  let requests = 0
  const server = http.createServer(async (request, response) => {
    requests += 1
    assert.equal(request.method, 'POST')
    assert.equal(request.url, '/internal/release-announcements/publish')
    assert.equal(request.headers.authorization, `Bearer ${token}`)
    let body = ''
    for await (const chunk of request) body += chunk
    assert.equal(JSON.parse(body).announcementId, 'release-publisher-test')
    response.writeHead(201, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ ok: true, created: true, announcement: { announcementId: 'release-publisher-test' } }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const refused = await run(['--file', file], {
      H_CONTROL_URL: `http://127.0.0.1:${port}`,
      H_CONTROL_TOKEN: token,
    })
    assert.equal(refused.code, 2)
    assert.match(refused.stderr, /refusing to publish without --confirm-publish/)
    assert.equal(requests, 0, '未确认时不得触发任何网络写入')

    const published = await run(['--file', file, '--confirm-publish'], {
      H_CONTROL_URL: `http://127.0.0.1:${port}`,
      H_CONTROL_TOKEN: token,
    })
    assert.equal(published.code, 0, published.stderr)
    assert.equal(requests, 1)
    assert.deepEqual(JSON.parse(published.stdout), {
      ok: true,
      announcementId: 'release-publisher-test',
      created: true,
    })
    assert.ok(!`${published.stdout}\n${published.stderr}`.includes(token))
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
