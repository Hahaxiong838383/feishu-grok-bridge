import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h-tenant-evolve-'))
process.env.EVOLVE_ROOT = path.join(root, 'evolve')
const {
  applyTenantEvolveProposal,
  buildTenantDecisionPackage,
  createTenantEvolveProposal,
  formatTenantDecisionCard,
  loadTenantEvolveState,
  saveTenantEvolveState,
  scoreTenantEvolveReadiness,
} = await import('../lib/tenant-evolve.mjs')
const { appendUserFriction } = await import('../lib/user-friction.mjs')

test.after(async () => fs.rm(root, { recursive: true, force: true }))

test('租户评分只读取无正文摩擦形状，卡片明确隐私边界', async () => {
  for (const kind of ['timeout', 'timeout', 'max_turns', 'task_ok', 'task_ok', 'task_ok', 'task_ok', 'task_ok']) {
    await appendUserFriction(root, 'u-tenant', { kind, ok: kind === 'task_ok', sec: 12, promptChars: 20, replyChars: 30 })
  }
  const score = await scoreTenantEvolveReadiness(root, 'u-tenant')
  assert.equal(score.ready, true)
  assert.ok(score.recommendations.some((line) => line.includes('转后台')))
  const card = formatTenantDecisionCard(buildTenantDecisionPackage(score))
  assert.match(card, /不读取或保存你的对话正文/)
  assert.doesNotMatch(JSON.stringify(score), /用户提问|助手回复/)
})

test('租户状态和提案按 userRoot 隔离并以 0600 落盘', async () => {
  const userRoot = path.join(root, 'users', 'u1')
  const otherRoot = path.join(root, 'users', 'u2')
  await saveTenantEvolveState(userRoot, { pending: { id: 'decision-1' } })
  await saveTenantEvolveState(otherRoot, { pending: { id: 'decision-2' } })
  assert.equal((await loadTenantEvolveState(userRoot)).pending.id, 'decision-1')
  assert.equal((await loadTenantEvolveState(otherRoot)).pending.id, 'decision-2')
  const made = await createTenantEvolveProposal({ bridgeRoot: root, uid: 'u1', userRoot, decisionId: 'decision-1' })
  assert.equal(made.proposal.status, 'pending')
  assert.equal(made.proposal.uid, 'u1')
  assert.equal((await fs.stat(made.file)).mode & 0o777, 0o600)
  assert.ok(made.file.startsWith(userRoot))
  assert.equal(await readMaybe(path.join(otherRoot, '.h-evolve', 'proposals', 'decision-1.json')), null)
  await assert.rejects(
    createTenantEvolveProposal({ bridgeRoot: root, uid: 'u1', userRoot, decisionId: '../../escape' }),
    /invalid decision id/,
  )
})

test('应用提案只改本人 rules，回读验证；重复内容不叠加', async () => {
  const userRoot = path.join(root, 'users', 'u2')
  await createTenantEvolveProposal({ bridgeRoot: root, uid: 'u2', userRoot, decisionId: 'decision-2' })
  let content = '# 行为规则\n'
  let snapshots = 0
  const deps = {
    readProfiles: async () => [{ key: 'rules', content }],
    writeProfile: async (_uid, _key, next) => { content = next },
    maybeSnapshot: async () => { snapshots += 1; return { version: 7 } },
    restoreSnapshot: async () => {},
  }
  const mismatch = await applyTenantEvolveProposal({ uid: 'u-other', userRoot, decisionId: 'decision-2', deps })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.error, 'proposal_tenant_mismatch')
  const applied = await applyTenantEvolveProposal({ uid: 'u2', userRoot, decisionId: 'decision-2', deps })
  assert.equal(applied.ok, true)
  assert.equal(applied.changed, true)
  assert.equal(snapshots, 1)
  assert.match(content, /助手自进化/)
  const again = await applyTenantEvolveProposal({ uid: 'u2', userRoot, decisionId: 'decision-2', deps })
  assert.equal(again.ok, false)
  assert.equal(again.error, 'proposal_not_pending')
})

test('应用后回读失败会调用快照恢复，且提案仍保持待处理', async () => {
  const userRoot = path.join(root, 'users', 'u3')
  await createTenantEvolveProposal({ bridgeRoot: root, uid: 'u3', userRoot, decisionId: 'decision-3' })
  let restored = null
  const result = await applyTenantEvolveProposal({
    uid: 'u3',
    userRoot,
    decisionId: 'decision-3',
    deps: {
      readProfiles: async () => [{ key: 'rules', content: '# 行为规则\n' }],
      writeProfile: async () => {},
      maybeSnapshot: async () => ({ version: 9 }),
      restoreSnapshot: async (_root, version) => { restored = version },
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.rolledBack, true)
  assert.equal(restored, 9)
  const proposal = JSON.parse(await fs.readFile(path.join(userRoot, '.h-evolve', 'proposals', 'decision-3.json'), 'utf8'))
  assert.equal(proposal.status, 'pending')
})

async function readMaybe(file) {
  try {
    return await fs.readFile(file, 'utf8')
  } catch {
    return null
  }
}
