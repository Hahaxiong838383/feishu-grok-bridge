import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createSessions } from '../lib/session.mjs'
import { createSkillsStore } from '../lib/skills-store.mjs'

async function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

async function startControl(t, dataDir) {
  const root = new URL('../..', import.meta.url).pathname
  const dir = await mkdtemp(path.join(os.tmpdir(), 'h-skill-action-route-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stub = path.join(dir, 'stub-qrcode.mjs')
  await writeFile(stub, "export default { toDataURL: async () => 'data:,' }\n")
  const resolveHook = path.join(dir, 'resolve-hook.mjs')
  await writeFile(resolveHook, `
export async function resolve(specifier, context, next) {
  if (specifier === 'qrcode') return { url: ${JSON.stringify(new URL(`file://${stub}`).href)}, shortCircuit: true }
  return next(specifier, context)
}
`)
  const loader = path.join(dir, 'loader.mjs')
  await writeFile(loader, `
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
register(pathToFileURL(${JSON.stringify(resolveHook)}))
`)
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const sessionSecret = 'test-session-secret-0123456789abcdefgh'
  const serviceToken = 'test-service-token-0123456789abcdefgh'
  const child = spawn(process.execPath, ['--import', loader, path.join(root, 'control-plane/server.mjs')], {
    env: {
      ...process.env,
      HOST: '127.0.0.1', PORT: String(port), BASE_URL: base, DATA_DIR: dataDir,
      SESSION_SECRET: sessionSecret, SERVICE_TOKEN: serviceToken,
      VAULT_KEY_FILE: path.join(dataDir, '.vault-key'), ADMIN_PASSWORD: 'test-admin',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk })
  child.stderr.on('data', (chunk) => { logs += chunk })
  t.after(() => child.kill('SIGTERM'))
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/healthz`)
      if (response.ok) return { base, serviceToken, sessionSecret, logs: () => logs }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`control did not start: ${logs}`)
}

const body = (text) => `---
name: meeting-notes
description: 整理会议纪要并生成待办
---

${text}
`

test('Skill Action 真路由：确认写入、后台同步、陈旧版本拒绝与版本回滚', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'h-skill-action-data-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'users.json'), JSON.stringify({
    users: {
      u1: { uid: 'u1', name: '测试用户', engine: 'xai', status: 'active', active: true, appId: 'cli_test', org: 'red' },
      u2: { uid: 'u2', name: '其他用户', engine: 'xai', status: 'active', active: true, appId: 'cli_other', org: 'blue' },
    },
    persons: {},
  }))
  const seededStore = createSkillsStore(path.join(dir, 'skills.json'))
  await seededStore.load()
  const restricted = await seededStore.addContent({
    name: 'restricted-flow', content: body('仅 red 部门可见'), layer: 'org:red', summaryZh: '部门私有流程',
  })
  assert.equal(restricted.ok, true)
  const shared = await seededStore.addContent({
    name: 'shared-flow', content: body('平台共享流程'), layer: 'platform', summaryZh: '平台共享流程',
  })
  assert.equal(shared.ok, true)
  const control = await startControl(t, dir)
  const auth = { Authorization: `Bearer ${control.serviceToken}`, 'Content-Type': 'application/json' }

  const createdResponse = await fetch(`${control.base}/internal/skill-action`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      uid: 'u1', action: 'create', proposalId: 'proposal-create', name: 'meeting-notes',
      expectedSha: '', summaryZh: '会议纪要', content: body('旧正文'),
    }),
  })
  const createdText = await createdResponse.text()
  assert.equal(createdResponse.status, 200, createdText)
  const created = JSON.parse(createdText)
  assert.match(created.sha256, /^[a-f0-9]{64}$/)

  const sessions = createSessions({ secret: control.sessionSecret, baseUrl: control.base })
  const cookie = sessions.issueCookie('u1')
  const otherCookie = sessions.issueCookie('u2')
  const dashboard = await fetch(`${control.base}/dashboard`, { headers: { Cookie: cookie } })
  assert.equal(dashboard.status, 200)
  assert.match(await dashboard.text(), /meeting-notes/)

  const staleResponse = await fetch(`${control.base}/internal/skill-action`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      uid: 'u1', action: 'update', proposalId: 'proposal-stale', name: 'meeting-notes',
      targetKey: 'user:u1/meeting-notes', expectedSha: '0'.repeat(64), content: body('不应覆盖'),
    }),
  })
  assert.equal(staleResponse.status, 409)

  const crossTargetResponse = await fetch(`${control.base}/internal/skill-action`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      uid: 'u2', action: 'update', proposalId: 'proposal-cross', name: 'meeting-notes',
      targetKey: 'user:u1/meeting-notes', expectedSha: created.sha256, content: body('不应覆盖'),
    }),
  })
  assert.equal(crossTargetResponse.status, 403)

  const invisibleForkResponse = await fetch(`${control.base}/internal/skill-action`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      uid: 'u2', action: 'fork_update', proposalId: 'proposal-invisible', name: 'restricted-flow',
      sourceKey: 'restricted-flow', sourceSha: restricted.skill.sha256, content: body('不应复制'),
    }),
  })
  assert.equal(invisibleForkResponse.status, 403)

  const staleSourceResponse = await fetch(`${control.base}/internal/skill-action`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      uid: 'u2', action: 'fork_update', proposalId: 'proposal-source-stale', name: 'shared-flow',
      sourceKey: 'shared-flow', sourceSha: '0'.repeat(64), content: body('不应复制旧版'),
    }),
  })
  assert.equal(staleSourceResponse.status, 409)
  // 2026-08-09 劫持防线：fork content 不含共享正文（空壳模板）必须 400 拒收。
  // 引擎缺陷曾把全新空壳当 fork 送来，落成 L2 覆盖 L0 = 租户静默降级（真机 2 例）。
  const hollowForkResponse = await fetch(`${control.base}/internal/skill-action`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      uid: 'u2', action: 'fork_update', proposalId: 'proposal-hollow', name: 'shared-flow',
      sourceKey: 'shared-flow', sourceSha: shared.skill.sha256, summaryZh: '空壳不配叫 fork',
      content: body('复制后按个人需要优化'), // 不含 shared-flow 正文 → 空壳
    }),
  })
  assert.equal(hollowForkResponse.status, 400, await hollowForkResponse.text())

  // 合法 fork：共享正文（**存储版**——store 入库会改写 frontmatter name，
  // 真实链路 engine 拿到的就是存储版）原样在场 + 尾部追加个人更新段
  const validForkResponse = await fetch(`${control.base}/internal/skill-action`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      uid: 'u2', action: 'fork_update', proposalId: 'proposal-source-current', name: 'shared-flow',
      sourceKey: 'shared-flow', sourceSha: shared.skill.sha256, summaryZh: '个人优化共享流程',
      content: `${String(shared.skill.content).trimEnd()}\n\n## 对话沉淀更新\n\n复制后按个人需要优化\n`,
    }),
  })
  assert.equal(validForkResponse.status, 200, await validForkResponse.text())

  const updatedResponse = await fetch(`${control.base}/internal/skill-action`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({
      uid: 'u1', action: 'update', proposalId: 'proposal-update', name: 'meeting-notes',
      targetKey: 'user:u1/meeting-notes', expectedSha: created.sha256, summaryZh: '会议纪要新版',
      content: body('新正文'),
    }),
  })
  const updatedText = await updatedResponse.text()
  assert.equal(updatedResponse.status, 200, updatedText)
  const updated = JSON.parse(updatedText)
  assert.notEqual(updated.sha256, created.sha256)

  const revisionsResponse = await fetch(
    `${control.base}/api/skill-revisions?key=${encodeURIComponent('user:u1/meeting-notes')}`,
    { headers: { Cookie: cookie } },
  )
  assert.equal(revisionsResponse.status, 200)
  const revisions = await revisionsResponse.json()
  assert.equal(revisions.revisions.length, 1)
  assert.equal(revisions.revisions[0].sha256, created.sha256)

  const otherContentResponse = await fetch(
    `${control.base}/api/skill-content?key=${encodeURIComponent('user:u1/meeting-notes')}`,
    { headers: { Cookie: otherCookie } },
  )
  assert.equal(otherContentResponse.status, 403)
  const otherRevisionsResponse = await fetch(
    `${control.base}/api/skill-revisions?key=${encodeURIComponent('user:u1/meeting-notes')}`,
    { headers: { Cookie: otherCookie } },
  )
  assert.equal(otherRevisionsResponse.status, 403)
  const otherRollbackResponse = await fetch(`${control.base}/api/skill`, {
    method: 'POST', headers: { Cookie: otherCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'rollback', key: 'user:u1/meeting-notes', expectedSha: updated.sha256,
      revisionId: revisions.revisions[0].id,
    }),
  })
  assert.equal(otherRollbackResponse.status, 403)

  const rollbackResponse = await fetch(`${control.base}/api/skill`, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'rollback', key: 'user:u1/meeting-notes', expectedSha: updated.sha256,
      revisionId: revisions.revisions[0].id,
    }),
  })
  assert.equal(rollbackResponse.status, 200, await rollbackResponse.text())
  const contentResponse = await fetch(
    `${control.base}/api/skill-content?key=${encodeURIComponent('user:u1/meeting-notes')}`,
    { headers: { Cookie: cookie } },
  )
  assert.equal(contentResponse.status, 200)
  assert.match((await contentResponse.json()).content, /旧正文/)

  const persisted = JSON.parse(await readFile(path.join(dir, 'skills.json'), 'utf8'))
  assert.match(persisted.skills['user:u1/meeting-notes'].content, /旧正文/)
  assert.equal(persisted.skills['user:u1/meeting-notes'].summaryZh, '会议纪要')
})
