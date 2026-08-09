import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  analyzeSkillOpportunity,
  collectRecentSuccessfulTasks,
  formatSkillProposalBody,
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
  assert.equal(personal.targetKey, 'user:u1/meeting-notes')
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
  // 无论落哪个分支，targetKey 形状都必须被锁死，不留模糊地带。
  if (shared.action === 'use_existing') assert.equal(shared.targetKey, 'platform/meeting-notes')
  else assert.equal(shared.targetKey, 'user:u1/meeting-notes')
})

test('fork_update 提案的 targetKey 必须落个人层，展示行指向共享源', () => {
  const tasks = [
    { taskId: '1', prompt: '把下面三条会议事项整理成待办清单：确认方案、准备测试、记录结果', ts: '2026-08-05T03:00:00Z' },
    { taskId: '2', prompt: '根据这些会议事项整理待办：方案确认、测试准备、结果记录', ts: '2026-08-05T02:00:00Z' },
    { taskId: '3', prompt: '把会议内容整理成结构化待办：确认方案、准备测试、保存结果', ts: '2026-08-05T01:00:00Z' },
  ]
  const result = analyzeSkillOpportunity({
    tasks,
    uid: 'u1',
    focusLatest: true,
    skills: [{
      key: 'platform/meeting-notes', name: 'meeting-notes', layer: 'platform', sha256: 'b'.repeat(64),
      description: '整理会议纪要并生成待办', content: '整理会议纪要并生成待办',
    }],
  })
  // 场景锚：这组样本必须落 fork_update 区间（0.36 ≤ score < 0.62）；
  // 引擎打分逻辑变动导致场景漂移时，这里先红，别让下面的断言变成空转。
  assert.equal(result.action, 'fork_update')
  // 2026-08-06 真机回归：targetKey 曾原样携带共享层 key，被控制面 403
  // 「target skill is outside user layer」。fork 的写入目标必须是本人个人层。
  assert.equal(result.targetKey, 'user:u1/meeting-notes')
  assert.equal(result.sourceKey, 'platform/meeting-notes')
  assert.equal(result.sourceSha, 'b'.repeat(64))
  const body = formatSkillProposalBody(result)
  assert.match(body, /匹配到：`platform\/meeting-notes`/)
})

test('fork_update 的 content = 共享正文 + 追加段，不是全新空壳模板', () => {
  // 2026-08-09 真机劫持根因：fork_update 曾走 buildNewSkillContent 生成 30 行
  // 空壳（无 source 正文），带共享原名落 L2 覆盖 L0 = 租户静默降级
  // （lark-schedule-collab / lark-whiteboard-lite 两例）。提案卡文案承诺的是
  // 「复制共享 Skill 到个人层后更新」——content 必须真的含复制来的正文。
  const sourceContent = '整理会议纪要并生成待办'
  const result = analyzeSkillOpportunity({
    tasks: [
      { taskId: '1', prompt: '把下面三条会议事项整理成待办清单：确认方案、准备测试、记录结果', ts: '2026-08-05T03:00:00Z' },
      { taskId: '2', prompt: '根据这些会议事项整理待办：方案确认、测试准备、结果记录', ts: '2026-08-05T02:00:00Z' },
      { taskId: '3', prompt: '把会议内容整理成结构化待办：确认方案、准备测试、保存结果', ts: '2026-08-05T01:00:00Z' },
    ],
    uid: 'u1',
    focusLatest: true,
    skills: [{
      key: 'platform/meeting-notes', name: 'meeting-notes', layer: 'platform', sha256: 'b'.repeat(64),
      description: '整理会议纪要并生成待办', content: sourceContent,
    }],
  })
  assert.equal(result.action, 'fork_update') // 场景锚：漂出该区间时先在这红
  // 复制：共享正文原样在场
  assert.ok(result.content.includes(sourceContent), 'fork content 必须包含共享正文')
  // 更新：追加段与 pattern 标记在场
  assert.match(result.content, /对话沉淀更新/)
  assert.match(result.content, /h-skill-pattern:/)
  // 不是 buildNewSkillContent 的空壳形状（「## 任务样本」是其专有段）
  assert.ok(!result.content.includes('## 任务样本'), 'fork content 不得是全新模板空壳')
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
  // 2026-08-06 真机反馈回归：not_pending 必须带回当前 status，
  // 调用方才能区分「正在应用/已完成/已取消」，不再对成功场景回「无法应用」。
  assert.equal(duplicate.error, 'proposal_not_pending')
  assert.equal(duplicate.status, 'applied')

  const cancelledProposal = await gateway.create({
    action: 'create', patternId: 'pattern-b', name: 'demo2', content: '# demo2', requesterOpenId: 'ou-owner',
  })
  const cancelled = await gateway.decide(cancelledProposal.id, 'cancel', { operatorOpenId: 'ou-owner' })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(calls.length, 1)
  const afterCancel = await gateway.decide(cancelledProposal.id, 'apply', { operatorOpenId: 'ou-owner' })
  assert.equal(afterCancel.ok, false)
  assert.equal(afterCancel.status, 'cancelled')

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
