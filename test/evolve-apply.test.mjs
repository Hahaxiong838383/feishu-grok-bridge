/**
 * F6a · evolve apply 快照回滚 + 内容去重测试。
 *
 * 用 EVOLVE_APPLY_ROOT 指向临时编辑面，spawn 真 apply.mjs 跑全链（含真
 * createSnapshotStore 快照/恢复），eval-skills 用假脚本按 eval-exit.txt
 * 决定过/不过。锁四件事：①成功链（快照 v1 + hash 记账 + eval 过）；
 * ②同内容二次 apply 被拒（exit 2，PROMPT 逐字节不变）；③eval 不过自动
 * 回滚（PROMPT 复原 + 提案回 pending + applied 记录标 rolledback）；
 * ④--no-rollback 逃生舱保留旧 fail-soft。
 *
 * 跑：node --test test/evolve-apply.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const APPLY = fileURLToPath(new URL('../scripts/evolve/apply.mjs', import.meta.url))
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-evolve-apply-'))

const md5 = async (p) => createHash('md5').update(await fs.readFile(p)).digest('hex')

/** 搭一棵最小 evolve 编辑面树。 */
async function mkRoot(name) {
  const root = path.join(tmp, name)
  for (const d of [
    'workspace/leader',
    'prompts/leader',
    'prompts/pm',
    'prompts/ai',
    'workspace/evolve/proposals',
    'scripts/evolve',
  ]) {
    await fs.mkdir(path.join(root, d), { recursive: true })
  }
  await fs.writeFile(path.join(root, 'workspace/leader/PROMPT.md'), '# leader 身份\n必须诚实。禁止瞎猜。\n')
  await fs.writeFile(path.join(root, 'prompts/leader/PROMPT.md'), '# leader seed\n')
  await fs.writeFile(path.join(root, 'workspace/PROMPT.md'), '# pm 产品\n')
  await fs.writeFile(path.join(root, 'prompts/ai/PROMPT.md'), '# AI\n')
  // 假 eval：按 <root>/eval-exit.txt 决定 exit code（缺省 0）
  await fs.writeFile(
    path.join(root, 'scripts/evolve/eval-skills.mjs'),
    `import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
let code = 0
try { code = Number(fs.readFileSync(path.join(root, 'eval-exit.txt'), 'utf8').trim()) || 0 } catch {}
console.log(JSON.stringify({ passed: code === 0 ? 8 : 5, total: 8, failedRequired: code === 0 ? 0 : 3 }))
process.exit(code)
`,
  )
  return root
}

function proposal(id, additionLines) {
  return [
    '---',
    `id: ${id}`,
    'role: leader',
    'status: pending',
    'targets: workspace/leader/PROMPT.md',
    '---',
    '',
    '# 进化提案',
    '',
    '证据：…',
    '',
    '## LLM 草案增量',
    '',
    ...additionLines,
    '',
    '## 附注',
    '',
    '不进补丁的内容',
  ].join('\n')
}

function runApply(root, args) {
  return spawnSync(process.execPath, [APPLY, ...args], {
    encoding: 'utf8',
    // 效果闸（F6b）需要真引擎与 benchmark 目录，本套测的是 F6a 的回滚/去重
    // 语义 → 显式关掉，保持单元隔离（效果闸自己的语义在 benchmark.test.mjs）
    env: { ...process.env, EVOLVE_APPLY_ROOT: root, EVOLVE_BENCH: '0' },
  })
}

test('成功链：pre-apply 快照 v1 + PROMPT/seed 追加 + hash 记账 + eval 过', async () => {
  const root = await mkRoot('t-ok')
  const prop = path.join(root, 'workspace/evolve/proposals/p1.md')
  await fs.writeFile(prop, proposal('p1', ['- 新纪律 A：先验证再宣布']))
  const r = runApply(root, ['--file', prop, '--yes'])
  assert.equal(r.status, 0, `apply 失败: ${r.stdout} ${r.stderr}`)
  const out = JSON.parse(r.stdout)
  assert.equal(out.ok, true)
  assert.ok(out.contentHash, '缺 contentHash')
  assert.equal(out.snapshotBaseline, 'v1', 'pre-apply 快照没打')
  await fs.access(path.join(root, 'workspace/evolve/snapshots/v1.tar.gz'))
  const p = await fs.readFile(path.join(root, 'workspace/leader/PROMPT.md'), 'utf8')
  assert.ok(p.includes('新纪律 A'), 'PROMPT 没追加')
  const seed = await fs.readFile(path.join(root, 'prompts/leader/PROMPT.md'), 'utf8')
  assert.ok(seed.includes('新纪律 A'), 'seed 镜像没追加')
  assert.ok((await fs.readFile(prop, 'utf8')).includes('status: applied'))
  const applied = await fs.readdir(path.join(root, 'workspace/evolve/applied'))
  assert.equal(applied.length, 1)
  const rec = await fs.readFile(path.join(root, 'workspace/evolve/applied', applied[0]), 'utf8')
  assert.ok(rec.includes(`- contentHash: ${out.contentHash}`), 'applied 记录缺 hash 行')
})

test('去重：同内容提案二次 apply 被拒（exit 2），编辑面逐字节不变', async () => {
  const root = await mkRoot('t-dupe')
  const prop = path.join(root, 'workspace/evolve/proposals/p1.md')
  await fs.writeFile(prop, proposal('p1', ['- 同一条纪律']))
  assert.equal(runApply(root, ['--file', prop, '--yes']).status, 0)
  // 模拟「同内容提案再次生成」：新文件、不同 id、同补丁正文
  const prop2 = path.join(root, 'workspace/evolve/proposals/p2.md')
  await fs.writeFile(prop2, proposal('p2', ['- 同一条纪律']))
  const before = await md5(path.join(root, 'workspace/leader/PROMPT.md'))
  const r = runApply(root, ['--file', prop2, '--yes'])
  assert.equal(r.status, 2, `应 exit 2: ${r.stdout}`)
  const out = JSON.parse(r.stdout)
  assert.equal(out.error, 'duplicate_content')
  assert.ok(out.appliedAs, '应指出首次 applied 记录')
  assert.equal(await md5(path.join(root, 'workspace/leader/PROMPT.md')), before, 'PROMPT 被重复追加了')
  // 被去重拦下 → 标终态 duplicate（既不冒充 applied，也不留在 pending 占窗口）
  const p2after = await fs.readFile(prop2, 'utf8')
  assert.ok(p2after.includes('status: duplicate'), '被拒提案应标终态 duplicate')
  assert.ok(!p2after.includes('status: applied'), '不能冒充 applied')
})

test('eval 不过自动回滚：编辑面复原 + 提案回 pending + applied 标 rolledback + exit 1', async () => {
  const root = await mkRoot('t-rollback')
  const promptFile = path.join(root, 'workspace/leader/PROMPT.md')
  const beforeMd5 = await md5(promptFile)
  const seedBefore = await md5(path.join(root, 'prompts/leader/PROMPT.md'))
  await fs.writeFile(path.join(root, 'eval-exit.txt'), '1')
  const prop = path.join(root, 'workspace/evolve/proposals/bad.md')
  await fs.writeFile(prop, proposal('bad', ['- 会把 eval 搞挂的补丁']))
  const r = runApply(root, ['--file', prop, '--yes'])
  assert.equal(r.status, 1, `应 exit 1: ${r.stdout} ${r.stderr}`)
  const out = JSON.parse(r.stdout)
  assert.equal(out.error, 'eval_failed_rolled_back')
  assert.equal(out.rolledBackTo, 'v1')
  // 编辑面逐字节复原（主文件 + seed 镜像）
  assert.equal(await md5(promptFile), beforeMd5, 'PROMPT 没回滚干净')
  assert.equal(await md5(path.join(root, 'prompts/leader/PROMPT.md')), seedBefore, 'seed 没回滚')
  // 记账面：提案回 pending、applied 记录改名 .rolledback
  assert.ok((await fs.readFile(prop, 'utf8')).includes('status: pending'), '提案该回 pending')
  const applied = await fs.readdir(path.join(root, 'workspace/evolve/applied'))
  assert.equal(applied.length, 1)
  assert.ok(applied[0].includes('.rolledback'), 'applied 记录该标 rolledback')
  // 回滚后同内容可以重试（rolledback 记录不参与去重）
  await fs.writeFile(path.join(root, 'eval-exit.txt'), '0')
  const r2 = runApply(root, ['--file', prop, '--yes'])
  assert.equal(r2.status, 0, `修好 eval 后重试应成功: ${r2.stdout}`)
})

test('--no-rollback 逃生舱：eval 不过保留补丁（旧 fail-soft），--strict-eval 才 exit 1', async () => {
  const root = await mkRoot('t-failsoft')
  await fs.writeFile(path.join(root, 'eval-exit.txt'), '1')
  const prop = path.join(root, 'workspace/evolve/proposals/p.md')
  await fs.writeFile(prop, proposal('p', ['- fail-soft 场景']))
  const r = runApply(root, ['--file', prop, '--yes', '--no-rollback'])
  assert.equal(r.status, 0, `no-rollback 应 exit 0: ${r.stderr}`)
  const p = await fs.readFile(path.join(root, 'workspace/leader/PROMPT.md'), 'utf8')
  assert.ok(p.includes('fail-soft 场景'), '逃生舱模式不该回滚')
  // strict-eval 组合仍 exit 1
  const prop2 = path.join(root, 'workspace/evolve/proposals/p2.md')
  await fs.writeFile(prop2, proposal('p2', ['- strict 场景']))
  const r2 = runApply(root, ['--file', prop2, '--yes', '--no-rollback', '--strict-eval'])
  assert.equal(r2.status, 1)
})

test('quickRule：规则追加前也打 pre-apply 快照', async () => {
  const root = await mkRoot('t-rule')
  const r = runApply(root, ['--append-rule', '--role', 'leader', '--text', '测试规则', '--yes'])
  assert.equal(r.status, 0, r.stderr)
  const rules = await fs.readFile(path.join(root, 'workspace/leader/BEHAVIORAL_RULES.md'), 'utf8')
  assert.ok(rules.includes('测试规则'))
  await fs.access(path.join(root, 'workspace/evolve/snapshots/v1.tar.gz'))
})

test('createSnapshotStore 参数化隔离：自定义白名单只收自定义文件，与默认 F4 白名单互不干扰', async () => {
  const { createSnapshotStore } = await import('../lib/config-snapshot.mjs')
  const root = path.join(tmp, 't-store')
  await fs.mkdir(path.join(root, 'a'), { recursive: true })
  await fs.writeFile(path.join(root, 'a/x.md'), 'x\n')
  await fs.writeFile(path.join(root, 'SOUL.md'), 'soul\n') // F4 白名单文件，不在本 store 白名单
  const store = createSnapshotStore({ rootHost: root, files: ['a/x.md'], snapDirName: 'snaps' })
  const s = await store.maybeSnapshot({})
  assert.equal(s.version, 1)
  const stdout = execFileSync('tar', ['-tzf', path.join(root, 'snaps/v1.tar.gz')], {
    encoding: 'utf8',
  })
  assert.ok(stdout.includes('a/x.md'))
  assert.ok(!stdout.includes('SOUL.md'), '自定义 store 不该收 F4 白名单文件')
  assert.ok(!store.isAllowedRel('SOUL.md'))
  assert.ok(store.isAllowedRel('a/x.md'))
})

// ─────────────────────────────────────────────────────────────────────
// 2026-07-27 F6a 对抗 review 确认项的回归锁（每条对应一个真洞）
// ─────────────────────────────────────────────────────────────────────

test('回归锁·critical：回滚失败绝不撤记账——去重继续拦住二次 apply（防补丁双叠）', async () => {
  const root = await mkRoot('t-rbfail')
  const prop = path.join(root, 'workspace/evolve/proposals/p.md')
  await fs.writeFile(prop, proposal('p', ['- 会触发回滚失败的补丁']))
  // 先跑一次成功的 apply（建 v1 并改动编辑面）
  const warm = path.join(root, 'workspace/evolve/proposals/warm.md')
  await fs.writeFile(warm, proposal('warm', ['- 预热']))
  assert.equal(runApply(root, [' --file'.trim(), warm, '--yes']).status, 0)
  // 用同款 store 把「当前编辑面」再打一版（v2），随后破坏 v2 的包：
  // 下次 apply 的 pre-apply 因同内容不重打包 → baseline 正好落在这个坏包上，
  // restore 时 tar 解包必失败（EXTRACT）——这才是「回滚失败」的真实形状。
  const { createSnapshotStore } = await import('../lib/config-snapshot.mjs')
  const store = createSnapshotStore({
    rootHost: root,
    files: [
      'workspace/leader/PROMPT.md',
      'workspace/PROMPT.md',
      'prompts/ai/PROMPT.md',
      'prompts/leader/PROMPT.md',
      'prompts/pm/PROMPT.md',
      'workspace/leader/BEHAVIORAL_RULES.md',
      'workspace/BEHAVIORAL_RULES.md',
    ],
    snapDirName: path.join(root, 'workspace/evolve/snapshots'),
  })
  const v2 = await store.maybeSnapshot({ trigger: 'manual' })
  assert.ok(v2, '应打出 v2')
  await fs.writeFile(path.join(root, `workspace/evolve/snapshots/v${v2.version}.tar.gz`), 'CORRUPTED')
  await fs.writeFile(path.join(root, 'eval-exit.txt'), '1')

  const r = runApply(root, ['--file', prop, '--yes'])
  assert.equal(r.status, 1)
  const out = JSON.parse(r.stdout)
  assert.equal(out.error, 'eval_failed_rollback_failed')
  assert.equal(out.patchStillApplied, true, '必须如实说补丁还在')
  assert.equal(out.dedupStillActive, true)
  // 磁盘态必须诚实：提案仍 applied、记录未改名 .rolledback
  assert.ok((await fs.readFile(prop, 'utf8')).includes('status: applied'), '回滚失败时提案不该回 pending')
  const applied = await fs.readdir(path.join(root, 'workspace/evolve/applied'))
  assert.ok(!applied.some((n) => n.includes('.rolledback')), '回滚失败却标了 .rolledback（等于宣称已回滚）')
  assert.ok(applied.some((n) => n.endsWith('.rollback-failed.txt')), '缺人工处置标记')
  // 二次 apply 必须被去重拦住（补丁还在编辑面，放行就是双叠）
  await fs.writeFile(path.join(root, 'eval-exit.txt'), '0')
  const r2 = runApply(root, ['--file', prop, '--yes'])
  assert.equal(r2.status, 2, '回滚失败后重试应被 duplicate_content 拦住')
  assert.equal(JSON.parse(r2.stdout).error, 'duplicate_content')
})

test('回归锁·major：无可信 baseline 时在动编辑面之前就停（不做无安全网的 apply）', async () => {
  const root = await mkRoot('t-nobaseline')
  // 先建 v1，再手改编辑面制造「当前内容 != 最新快照」
  const warm = path.join(root, 'workspace/evolve/proposals/warm.md')
  await fs.writeFile(warm, proposal('warm', ['- 预热']))
  assert.equal(runApply(root, ['--file', warm, '--yes']).status, 0)
  const promptFile = path.join(root, 'workspace/leader/PROMPT.md')
  await fs.appendFile(promptFile, '\n运维手改的一行\n')
  const before = await md5(promptFile)
  // 让 pre-apply 快照抛错：把下一版包路径占成非空目录（rename 必失败），
  // 但快照目录本身仍可写 —— 锁能正常获取，走的才是 baseline 对账那条路
  const snapDir = path.join(root, 'workspace/evolve/snapshots')
  const nextV = (await fs.readdir(snapDir)).filter((n) => /^v\d+\.tar\.gz$/.test(n)).length + 1
  await fs.mkdir(path.join(snapDir, `v${nextV}.tar.gz`), { recursive: true })
  await fs.writeFile(path.join(snapDir, `v${nextV}.tar.gz`, 'blocker'), 'x')
  const prop = path.join(root, 'workspace/evolve/proposals/p.md')
  await fs.writeFile(prop, proposal('p', ['- 新补丁']))
  const r = runApply(root, ['--file', prop, '--yes'])
  assert.equal(r.status, 1, `应中止: ${r.stdout}`)
  assert.equal(JSON.parse(r.stdout).error, 'no_trusted_baseline')
  assert.equal(await md5(promptFile), before, '中止时编辑面必须分毫未动')
  assert.ok((await fs.readFile(prop, 'utf8')).includes('status: pending'))
})

test('回归锁·major：role=ai 时 seed 与主 PROMPT 同文件，补丁只追加一次', async () => {
  const root = await mkRoot('t-ai-role')
  const prop = path.join(root, 'workspace/evolve/proposals/ai.md')
  await fs.writeFile(prop, proposal('ai', ['- AI 专属纪律 XYZ']).replace('role: leader', 'role: ai'))
  assert.equal(runApply(root, ['--file', prop, '--yes']).status, 0)
  const body = await fs.readFile(path.join(root, 'prompts/ai/PROMPT.md'), 'utf8')
  const hits = body.split('AI 专属纪律 XYZ').length - 1
  assert.equal(hits, 1, `同一文件被追加了 ${hits} 遍`)
})

test('回归锁·minor：非白名单 role 直接拒绝（不静默折叠到 ai 落错载体）', async () => {
  const root = await mkRoot('t-badrole')
  const prop = path.join(root, 'workspace/evolve/proposals/x.md')
  await fs.writeFile(prop, proposal('x', ['- 补丁']).replace('role: leader', 'role: reviewer'))
  const before = await md5(path.join(root, 'prompts/ai/PROMPT.md'))
  const r = runApply(root, ['--file', prop, '--yes'])
  assert.equal(r.status, 2)
  assert.equal(JSON.parse(r.stdout).error, 'unknown_role')
  assert.equal(await md5(path.join(root, 'prompts/ai/PROMPT.md')), before, '被拒的 role 不该写任何文件')
})

test('回归锁·major：跨进程锁——持锁期间第二个 apply 被 busy 拒绝，陈旧锁可抢占', async () => {
  const root = await mkRoot('t-lock')
  const snapDir = path.join(root, 'workspace/evolve/snapshots')
  await fs.mkdir(snapDir, { recursive: true })
  // 伪造一个「活进程持锁」（用本测试进程的 pid，kill(pid,0) 必然存活）
  await fs.writeFile(
    path.join(snapDir, '.apply-lock'),
    `${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`,
  )
  const prop = path.join(root, 'workspace/evolve/proposals/p.md')
  await fs.writeFile(prop, proposal('p', ['- 补丁']))
  const r = runApply(root, ['--file', prop, '--yes'])
  assert.equal(r.status, 2, `应被锁拒绝: ${r.stdout}`)
  assert.equal(JSON.parse(r.stdout).error, 'busy')
  // 陈旧锁（pid 不存在）应被抢占
  await fs.writeFile(
    path.join(snapDir, '.apply-lock'),
    `${JSON.stringify({ pid: 999999, at: Date.now() })}\n`,
  )
  const r2 = runApply(root, ['--file', prop, '--yes'])
  assert.equal(r2.status, 0, `陈旧锁应被抢占: ${r2.stdout} ${r2.stderr}`)
  // 正常结束后锁必须释放（exit hook）
  assert.equal(
    await fs
      .access(path.join(snapDir, '.apply-lock'))
      .then(() => true)
      .catch(() => false),
    false,
    '退出后锁文件残留',
  )
})

test('回归锁·major：编辑面白名单由写入面推导——覆盖 promptPath/rulesPath/seed 全集', async () => {
  const root = await mkRoot('t-surface')
  // 三个角色各写一笔（用 quickRule 覆盖 rulesPath，用 apply 覆盖 promptPath+seed）
  assert.equal(runApply(root, ['--append-rule', '--role', 'leader', '--text', 'R1', '--yes']).status, 0)
  assert.equal(runApply(root, ['--append-rule', '--role', 'pm', '--text', 'R2', '--yes']).status, 0)
  // 快照打在写入**之前**，所以要再触发一次才能看到前两次写出的规则文件
  assert.equal(runApply(root, ['--append-rule', '--role', 'leader', '--text', 'R3', '--yes']).status, 0)
  const snaps = await fs.readdir(path.join(root, 'workspace/evolve/snapshots'))
  const latest = snaps.filter((n) => /^v\d+\.tar\.gz$/.test(n)).sort().pop()
  const listing = execFileSync('tar', ['-tzf', path.join(root, 'workspace/evolve/snapshots', latest)], {
    encoding: 'utf8',
  })
  // 写入面的每个载体都必须在快照覆盖面内
  for (const rel of [
    'workspace/leader/PROMPT.md',
    'workspace/PROMPT.md',
    'prompts/ai/PROMPT.md',
    'prompts/leader/PROMPT.md',
    'workspace/leader/BEHAVIORAL_RULES.md',
    'workspace/BEHAVIORAL_RULES.md',
  ]) {
    assert.ok(listing.includes(rel), `编辑面 ${rel} 不在快照覆盖内`)
  }
})

test('回归锁·critical：活体去重——补丁已在目标 PROMPT 里就拒绝（覆盖旧版无 hash 的历史记录）', async () => {
  const root = await mkRoot('t-live-dedup')
  // 复现生产实况：编辑面里已有旧版叠进去的同款补丁，但 applied/ 里没有 hash 记录
  const promptFile = path.join(root, 'workspace/leader/PROMPT.md')
  await fs.appendFile(
    promptFile,
    '\n## 进化补丁 2026-07-21\n\n- 交付前列出证据路径/id\n- 同一失败连续 2 次必须换策略或熔断\n- 来源提案：`workspace/evolve/proposals/old.md`\n',
  )
  const before = await md5(promptFile)
  // 新提案走「固定 checklist」路径（LLM 段留空即触发），内容与历史那条相同
  const prop = path.join(root, 'workspace/evolve/proposals/again.md')
  await fs.writeFile(
    prop,
    proposal('again', ['_跳过（LLM 未生成）_']),
  )
  const r = runApply(root, ['--file', prop, '--yes'])
  assert.equal(r.status, 2, `应被活体闸拦住: ${r.stdout}`)
  const out = JSON.parse(r.stdout)
  assert.equal(out.error, 'duplicate_content')
  assert.equal(out.detectedBy, 'target-file', '应由活体校验命中而非 applied 记录')
  assert.equal(await md5(promptFile), before, '被拒时 PROMPT 不得改动')
  // 逃生舱：确需重复时可强推
  const r2 = runApply(root, ['--file', prop, '--yes', '--allow-duplicate'])
  assert.equal(r2.status, 0, `--allow-duplicate 应放行: ${r2.stdout}`)
  assert.notEqual(await md5(promptFile), before, '强推后应真的追加')
})

test('回归锁·major：被去重拦下的提案标终态 duplicate（不再占住 bridge 待应用窗口）', async () => {
  const root = await mkRoot('t-dupe-terminal')
  const prop = path.join(root, 'workspace/evolve/proposals/p1.md')
  await fs.writeFile(prop, proposal('p1', ['- 只此一条']))
  assert.equal(runApply(root, ['--file', prop, '--yes']).status, 0)
  const prop2 = path.join(root, 'workspace/evolve/proposals/p2.md')
  await fs.writeFile(prop2, proposal('p2', ['- 只此一条']))
  const r = runApply(root, ['--file', prop2, '--yes'])
  assert.equal(r.status, 2)
  assert.equal(JSON.parse(r.stdout).markedAs, 'duplicate')
  const after = await fs.readFile(prop2, 'utf8')
  assert.ok(after.includes('status: duplicate'), '被拒提案应标终态')
  assert.ok(!after.includes('status: pending'), '不能还留在 pending')
  assert.ok(!after.includes('status: applied'), '也不能冒充 applied')
})


test('回归锁：效果闸脚本无法启动时（node exit 1 但无 gate 结论）不得判退步', async () => {
  const root = await mkRoot('t-bench-crash')
  // 造一个必然启动失败的 eval-bench（import 不存在的模块 → node exit 1）
  await fs.writeFile(
    path.join(root, 'scripts/evolve/eval-bench.mjs'),
    "import './definitely-not-here.mjs'\n",
  )
  const prop = path.join(root, 'workspace/evolve/proposals/p.md')
  await fs.writeFile(prop, proposal('p', ['- 正常补丁']))
  const promptFile = path.join(root, 'workspace/leader/PROMPT.md')
  // 打开效果闸（默认 runApply 会关掉）
  const r = spawnSync(process.execPath, [APPLY, '--file', prop, '--yes'], {
    encoding: 'utf8',
    env: { ...process.env, EVOLVE_APPLY_ROOT: root, EVOLVE_BENCH: '1' },
  })
  assert.equal(r.status, 0, `脚本崩溃不该被当成效果退步而回滚: ${r.stdout}`)
  assert.ok(
    (await fs.readFile(promptFile, 'utf8')).includes('正常补丁'),
    '补丁应正常保留（基础设施故障不回滚）',
  )
})
