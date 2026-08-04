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
  evidenceNote,
  formatTenantDecisionCard,
  loadTenantEvolveState,
  saveTenantEvolveState,
  scoreTenantEvolveReadiness,
  supersedeTenantProposal,
} = await import('../lib/tenant-evolve.mjs')
const { appendUserFriction } = await import('../lib/user-friction.mjs')
const { maybeSnapshot, restoreSnapshot } = await import('../lib/config-snapshot.mjs')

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

/**
 * 🔴 这条是 2026-08-04 生产事故的守门人，不要改成 mock。
 *
 * 上面四条测试全都把 `maybeSnapshot`/`restoreSnapshot` mock 掉了，于是
 * 「rolledBack: true」年年绿，而真相是 `workspace/BEHAVIORAL_RULES.md` 根本
 * 不在 `SNAPSHOT_FILES` 白名单里——快照打了、版本号也回了、成功卡还对用户
 * 宣称「快照版本 N」，但那个包里没有被改的文件，restore 是空操作。
 * **mock 掉安全网，等于从来没测过安全网。** 这条用真模块跑完整回路。
 */
test('真快照端到端：apply 建立的快照必须能把 rules 撤回来（回归 2026-08-04 白名单缺口）', async () => {
  const userRoot = path.join(root, 'users', 'u-real-snap')
  const rulesFile = path.join(userRoot, 'workspace', 'BEHAVIORAL_RULES.md')
  const decoyFile = path.join(userRoot, 'workspace', 'NOT_WHITELISTED.md')
  const ORIGINAL = '# 行为规则\n\n## 我自己积累的规则\n\n（还没有。）\n'
  await fs.mkdir(path.join(userRoot, 'workspace'), { recursive: true })
  await fs.writeFile(path.join(userRoot, 'SOUL.md'), '# soul\n')
  await fs.writeFile(rulesFile, ORIGINAL)
  await fs.writeFile(decoyFile, 'decoy-v1\n')

  await createTenantEvolveProposal({ bridgeRoot: root, uid: 'u-real-snap', userRoot, decisionId: 'real-snap-1' })
  // 只替换读写规则的两个 dep；快照那两个**故意用真的**——它们才是被测对象
  const applied = await applyTenantEvolveProposal({
    uid: 'u-real-snap',
    userRoot,
    decisionId: 'real-snap-1',
    deps: {
      readProfiles: async () => [{ key: 'rules', content: await fs.readFile(rulesFile, 'utf8') }],
      writeProfile: async (_uid, _key, next) => { await fs.writeFile(rulesFile, next) },
    },
  })
  assert.equal(applied.ok, true)
  assert.ok(applied.snapshotVersion, 'apply 必须回传真实快照版本号')
  assert.notEqual(await fs.readFile(rulesFile, 'utf8'), ORIGINAL, '前提：apply 确实改了规则文件')

  await fs.writeFile(decoyFile, 'decoy-v2\n')   // 判别器：非白名单文件在快照之后被改
  await restoreSnapshot(userRoot, applied.snapshotVersion)

  assert.equal(
    await fs.readFile(rulesFile, 'utf8'),
    ORIGINAL,
    'restore 必须把 BEHAVIORAL_RULES.md 撤回应用前——撤不回就说明它不在快照白名单里',
  )
  // 判别器反过来证明这条断言有鉴别力：restore 不是「把整棵树还原」，
  // 白名单之外的文件应当原样保留在最新状态，否则上面那条绿也说明不了问题。
  assert.equal(await fs.readFile(decoyFile, 'utf8'), 'decoy-v2\n', 'restore 不应触碰白名单之外的文件')
})

test('证据强度必须随样本量变化，并写进提案跟着到应用那一步', async () => {
  // 零样本 → 明说是通用建议
  const empty = await scoreTenantEvolveReadiness(root, 'u-no-friction')
  assert.equal(empty.ready, false)
  assert.match(evidenceNote(empty), /0 条任务样本/)
  assert.match(evidenceNote(empty), /通用建议/)
  assert.match(formatTenantDecisionCard(buildTenantDecisionPackage(empty)), /0 条任务样本/)

  // 有样本但没到门槛 → 标「证据偏弱」，且不能谎称 0 条
  for (const kind of ['task_ok', 'task_ok', 'task_error']) {
    await appendUserFriction(root, 'u-weak', { kind, ok: kind === 'task_ok', sec: 3, promptChars: 10, replyChars: 10 })
  }
  const weak = await scoreTenantEvolveReadiness(root, 'u-weak')
  assert.equal(weak.ready, false)
  assert.match(evidenceNote(weak), /证据偏弱/)
  assert.doesNotMatch(evidenceNote(weak), /0 条任务样本/)

  // 达标 → 不再挂警告
  const strong = await scoreTenantEvolveReadiness(root, 'u-tenant')   // 第一条测试已喂过摩擦
  assert.equal(strong.ready, true)
  assert.match(evidenceNote(strong), /真实摩擦/)
  assert.doesNotMatch(evidenceNote(strong), /⚠️/)

  // 提案必须带上，供提案卡二次告知
  const userRoot = path.join(root, 'users', 'u-evidence')
  const made = await createTenantEvolveProposal({ bridgeRoot: root, uid: 'u-no-friction', userRoot, decisionId: 'ev-1' })
  assert.equal(made.proposal.evidence.weak, true)
  assert.equal(made.proposal.evidence.ready, false)
  assert.match(made.proposal.evidence.note, /0 条任务样本/)
  const strongMade = await createTenantEvolveProposal({ bridgeRoot: root, uid: 'u-tenant', userRoot, decisionId: 'ev-2' })
  assert.equal(strongMade.proposal.evidence.weak, false)
})

test('新一轮评估作废旧 pending 提案，终态提案不动，非法 id 不抛错', async () => {
  const userRoot = path.join(root, 'users', 'u-supersede')
  const made = await createTenantEvolveProposal({ bridgeRoot: root, uid: 'u-supersede', userRoot, decisionId: 'old-1' })
  const at = await supersedeTenantProposal(userRoot, 'old-1', { by: 'new-1' })
  assert.equal(at, made.proposal.createdAt, '返回被作废提案的创建时间，供新卡片告知用户')
  const after = JSON.parse(await fs.readFile(path.join(userRoot, '.h-evolve', 'proposals', 'old-1.json'), 'utf8'))
  assert.equal(after.status, 'superseded')
  assert.equal(after.supersededBy, 'new-1')
  assert.ok(after.completedAt)

  // 幂等：已是终态就不再作废，也不再回时间（否则新卡会重复告知）
  assert.equal(await supersedeTenantProposal(userRoot, 'old-1', { by: 'new-2' }), '')

  // 已应用的提案是终态，绝不能被后来的评估改写成 superseded
  await createTenantEvolveProposal({ bridgeRoot: root, uid: 'u-supersede', userRoot, decisionId: 'applied-1' })
  let content = '# 行为规则\n'
  await applyTenantEvolveProposal({
    uid: 'u-supersede',
    userRoot,
    decisionId: 'applied-1',
    deps: {
      readProfiles: async () => [{ key: 'rules', content }],
      writeProfile: async (_u, _k, next) => { content = next },
      maybeSnapshot: async () => ({ version: 1 }),
      restoreSnapshot: async () => {},
    },
  })
  assert.equal(await supersedeTenantProposal(userRoot, 'applied-1', { by: 'new-3' }), '')
  const kept = JSON.parse(await fs.readFile(path.join(userRoot, '.h-evolve', 'proposals', 'applied-1.json'), 'utf8'))
  assert.equal(kept.status, 'applied')

  // 不存在 / 非法 decisionId：返回空串，不抛错（调用点在发卡路径上，不能因此炸掉）
  assert.equal(await supersedeTenantProposal(userRoot, 'never-existed'), '')
  assert.equal(await supersedeTenantProposal(userRoot, '../../etc/passwd'), '')

  // 卡片要把「旧的那条不作数了」说出来
  const score = await scoreTenantEvolveReadiness(root, 'u-tenant')
  const card = formatTenantDecisionCard(buildTenantDecisionPackage(score, { supersededAt: at }))
  assert.match(card, /已接受但没点应用/)
  assert.match(card, /旧卡的按钮不再生效/)
  assert.doesNotMatch(formatTenantDecisionCard(buildTenantDecisionPackage(score)), /已接受但没点应用/)
})

async function readMaybe(file) {
  try {
    return await fs.readFile(file, 'utf8')
  } catch {
    return null
  }
}
