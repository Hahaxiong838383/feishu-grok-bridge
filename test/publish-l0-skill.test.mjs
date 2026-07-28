import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { publishL0Skill } from '../scripts/publish-l0-skill.mjs'

test('发布脚本等待控制面、manifest 与共享目录三方一致', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'h-publish-script-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const sharedRoot = path.join(dir, 'shared')
  const manifestFile = path.join(dir, '.skills-manifest.json')
  const skillFile = path.join(dir, 'SKILL.md')
  const content = `---\nname: demo-l0\ndescription: demo\n---\n\nhello\n`
  await fs.writeFile(skillFile, content)

  let published = null
  const server = http.createServer(async (request, response) => {
    assert.equal(request.headers.authorization, 'Bearer test-token')
    if (request.method === 'POST' && request.url === '/internal/skills-publish') {
      let raw = ''
      for await (const chunk of request) raw += chunk
      const body = JSON.parse(raw)
      const normalized = body.content.trim()
      const sha256 = crypto.createHash('sha256').update(Buffer.from(normalized, 'utf8')).digest('hex')
      published = { key: body.name, name: body.name, layer: 'platform', sha256 }
      const target = path.join(sharedRoot, 'skills', body.name)
      await fs.mkdir(target, { recursive: true })
      await fs.writeFile(path.join(target, 'SKILL.md'), normalized)
      await fs.writeFile(
        manifestFile,
        `${JSON.stringify({ installed: { [body.name]: { ...published, dir: target } } })}\n`,
      )
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ ok: true, ...published, changed: true }))
      return
    }
    if (request.method === 'GET' && request.url === '/internal/skills') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ ok: true, skills: published ? [published] : [] }))
      return
    }
    response.writeHead(404)
    response.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))

  const result = await publishL0Skill({
    file: skillFile,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    token: 'test-token',
    sharedRoot,
    manifestFile,
    timeoutMs: 2_000,
    pollMs: 10,
  })
  assert.equal(result.name, 'demo-l0')
  assert.equal(result.controlVisible, true)
  assert.equal(result.localVisible, true)
})
