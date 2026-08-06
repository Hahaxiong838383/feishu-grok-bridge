import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  analyzeSkillOpportunity,
  collectRecentSuccessfulTasks,
  sanitizeTaskText,
  taskSimilarity,
} from '../lib/skill-proposal-engine.mjs'
import { createSkillActionGateway } from '../lib/skill-action-gateway.mjs'
import { buildKimiArgs } from '../lib/kimi-runner.mjs'
import { ensureOmpSkillsConfig } from '../lib/omp-harness.mjs'
import { createSkillsSync } from '../lib/skills-sync.mjs'

async function writeTrace(root, prompts, { ok = true } = {}) {
  const dir = path.join(root, 'traces', '2026-08-05')
  await fs.mkdir(dir, { recursive: true })
  const lines = []
  prompts.forEach((prompt, index) => {
    const id = `task-${index}`
    lines.push(JSON.stringify({
      ts: `2026-08-05T0${index}:00:00.000Z`, type: 'task_begin', taskId: id, prompt, engine: 'grok',
    }))
    lines.push(JSON.stringify({
      ts: `2026-08-05T0${index}:01:00.000Z`, type: 'task_end', taskId: id, ok, durationMs: 1000,
    }))
  })
  await fs.writeFile(path.join(dir, 'chat.jsonl'), `${lines.join('\n')}\n`)
}

test('近 7 天只收集成功任务，并对敏感形态做脱敏', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-skill-proposal-trace-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeTrace(root, [
    '整理本周会议纪要并生成待办，来源 https://example.com/x',
    '整理这周会议纪要，然后生成待办清单',
    '根据会议记录整理纪要和待办事项',
  ])
  const tasks = await collectRecentSuccessfulTasks(root, { now: new Date('2026-08-05T12:00:00+08:00') })
  assert.equal(tasks.length, 3)
  assert.ok(tasks.every((item) => !item.prompt.includes('https://')))
  assert.match(sanitizeTaskText('联系 test@example.com 读取 /home/user/a'), /\[邮箱\].*\[路径\]/)
  assert.ok(taskSimilarity(tasks[0].prompt, tasks[1].prompt) >= 0.36)
})

test('重复任务无匹配时创建个人 Skill 草稿', () => {
  const tasks = [
    { taskId: '1', prompt: '整理会议纪要并生成待办', ts: '2026-08-05T03:00:00Z' },
    { taskId: '2', prompt: '整理会议纪要，然后生成待办清单', ts: '2026-08-05T02:00:00Z' },
    { taskId: '3', prompt: '根据会议内容整理纪要和待办', ts: '2026-08-05T01:00:00Z' },
  ]
  const result = analyzeSkillOpportunity({ tasks, uid: 'u1', skills: [], focusLatest: true })
  assert.equal(result.ok, true)
  assert.equal(result.action, 'create')
  assert.match(result.name, /^workflow-[a-f0-9]{8}$/)
  assert.match(result.content, /近 7 天已有 3 次成功任务样本/)
  assert.match(result.content, /写操作后必须回读验证/)
})

test('已有个人 Skill 走更新，共享 Skill 只直接使用或复制到个人层', () => {
  const tasks = [
    { taskId: '1', prompt: '整理会议纪要并生成待办', ts: '2026-08-05T03:00:00Z' },
    { taskId: '2', prompt: '整理会议纪要并生成待办', ts: '2026-08-05T02:00:00Z' },
    { taskId: '3', prompt: '整理会议纪要并生成待办', ts: '2026-08-05T01:00:00Z' },
  ]
  const personal = analyzeSkillOpportunity({
    tasks,
    uid: 'u1',
    focusLatest: true,
    skills: [{
      key: 'user:u1/meeting-notes', name: 'meeting-notes', layer: 'user:u1', sha256: 'a'.repeat(64),
      description: '整理会议纪要并生成待办', content: '---\nname: meeting-notes\ndescription: 整理会议纪要并生成待办\n---\n\n# 旧流程\n',
    }],
  })
  assert.equal(personal.action, 'update')
  assert.equal(personal.expectedSha, 'a'.repeat(64))
  assert.match(personal.content, /对话沉淀更新/)

  const shared = analyzeSkillOpportunity({
    tasks,
    uid: 'u1',
    focusLatest: true,
    skills: [{
      key: 'platform/meeting-notes', name: 'meeting-notes', layer: 'platform', sha256: 'b'.repeat(64),
      description: '整理会议纪要并生成待办', content: '整理会议纪要并生成待办',
    }],
  })
  assert.ok(['use_existing', 'fork_update'].includes(shared.action))
  assert.notEqual(shared.action, 'update')
  if (shared.action === 'fork_update') assert.equal(shared.sourceSha, 'b'.repeat(64))
})

test('Skill Action Gateway 未确认不写；确认幂等、取消和 7 天冷却均落盘', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-skill-action-gateway-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const calls = []
  const gateway = createSkillActionGateway({
    uid: 'u1',
    userRoot: root,
    controlClient: {
      async skillAction(uid, input) {
        calls.push({ uid, input })
        return { ok: true, changed: true, key: 'user:u1/demo', sha256: 'c'.repeat(64) }
      },
    },
  })
  const proposal = await gateway.create({
    action: 'create', patternId: 'pattern-a', name: 'demo', content: '# demo', repeatCount: 3,
    requesterOpenId: 'ou-owner',
  })
  assert.equal(calls.length, 0, '生成建议不得产生持久 Skill 写入')
  const denied = await gateway.decide(proposal.id, 'apply', { operatorOpenId: 'ou-other' })
  assert.equal(denied.error, 'proposal_actor_mismatch')
  assert.equal(calls.length, 0, '非建议发起人不得触发写入')
  const applied = await gateway.decide(proposal.id, 'apply', { operatorOpenId: 'ou-owner' })
  assert.equal(applied.ok, true)
  assert.equal(calls.length, 1)
  const duplicate = await gateway.decide(proposal.id, 'apply', { operatorOpenId: 'ou-owner' })
  assert.equal(duplicate.ok, false)
  assert.equal(calls.length, 1, '重复点击不得重复写入')

  const cancelledProposal = await gateway.create({
    action: 'create', patternId: 'pattern-b', name: 'demo2', content: '# demo2', requesterOpenId: 'ou-owner',
  })
  const cancelled = await gateway.decide(cancelledProposal.id, 'cancel', { operatorOpenId: 'ou-owner' })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(calls.length, 1)

  assert.equal(await gateway.canSuggest('pattern-c'), true)
  await gateway.markSuggested('pattern-c', proposal.id, { label: '整理会议纪要并生成待办' })
  assert.equal(await gateway.canSuggest('pattern-c'), false)
  assert.equal(
    await gateway.canSuggest('pattern-new', { label: '把会议内容整理成纪要和待办清单' }),
    false,
  )
})

test('同一份 L2 Skill 落盘同时供 Grok、Kimi 与 OMP 消费', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-skill-runtime-contract-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const usersRoot = path.join(root, 'users')
  const userRoot = path.join(usersRoot, 'u1')
  const content = '---\nname: demo\ndescription: demo\n---\n\n# demo\n'
  const sha256 = createHash('sha256').update(content).digest('hex')
  const installed = []
  const sync = createSkillsSync({
    client: {
      enabled: true,
      async fetchSkills() {
        return { skills: [{ key: 'user:u1/demo', name: 'demo', layer: 'user:u1', sha256 }] }
      },
      async fetchSkillContent() {
        return { skill: { content } }
      },
      async reportSkillInstalled(key, sha) {
        installed.push({ key, sha })
      },
    },
    sharedRoot: path.join(root, 'shared'),
    orgsRoot: path.join(root, 'orgs'),
    usersRoot,
    manifestFile: path.join(root, 'manifest.json'),
    allowedUserUids: new Set(['u1']),
  })
  await sync.runOnce()
  assert.equal(
    await fs.readFile(path.join(userRoot, '.grok', 'skills', 'demo', 'SKILL.md'), 'utf8'),
    content,
  )
  assert.deepEqual(installed, [{ key: 'user:u1/demo', sha: sha256 }])

  const kimiArgs = buildKimiArgs('test')
  assert.ok(kimiArgs.includes('/home/agent/.grok/skills'))
  await ensureOmpSkillsConfig({ userRootHost: userRoot })
  assert.match(await fs.readFile(path.join(userRoot, '.omp', 'h-skills.yml'), 'utf8'), /\/home\/agent\/\.grok\/skills/)
})
