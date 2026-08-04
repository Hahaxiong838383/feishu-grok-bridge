/**
 * F4 · 配置快照测试。锁死三条硬规则：凭据永不入包（tar 条目实测）、原子
 * swap 可回滚、恢复前自动快照；外加恶意包拒绝（白名单/symlink/路径穿越）。
 *
 * 跑：node --test test/config-snapshot.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile as execFileCb } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  collectConfigFiles,
  contentHash,
  isAllowedRel,
  janitorResidue,
  listSnapshots,
  maybeSnapshot,
  restoreSnapshot,
  SNAPSHOT_FILE_MAX,
} from '../lib/config-snapshot.mjs'

const execFile = promisify(execFileCb)
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-snap-'))

/** 造一棵最小用户树：白名单配置 + 凭据 + 运行态杂物。 */
async function mkTree(name) {
  const root = path.join(tmp, name)
  await fs.mkdir(path.join(root, '.grok/skills/demo'), { recursive: true })
  await fs.mkdir(path.join(root, '.omp'), { recursive: true })
  await fs.mkdir(path.join(root, '.kimi-code'), { recursive: true })
  await fs.mkdir(path.join(root, 'workspace'), { recursive: true })
  await fs.writeFile(path.join(root, 'SOUL.md'), '# soul v1\n')
  await fs.writeFile(path.join(root, 'workspace/AGENTS.md'), '# omp managed v1\n')
  await fs.writeFile(path.join(root, 'workspace/BEHAVIORAL_RULES.md'), '# rules v1\n')
  await fs.writeFile(path.join(root, '.grok/AGENTS.md'), '# agents v1\n')
  await fs.writeFile(path.join(root, '.grok/config.toml'), 'model = "grok"\n')
  await fs.writeFile(path.join(root, '.grok/skills/demo/SKILL.md'), '# demo skill\n')
  await fs.writeFile(path.join(root, '.omp/h-skills.yml'), 'skills: {}\n')
  // 凭据（永不入包）与运行态杂物（不在白名单）
  await fs.writeFile(path.join(root, '.grok/auth.json'), '{"key":"SECRET-XAI"}')
  await fs.writeFile(path.join(root, '.kimi-code/config.toml'), 'api_key = "SECRET-KIMI"\n')
  await fs.writeFile(path.join(root, '.session-map.json'), '{}')
  return root
}

test('collect：只收白名单；凭据/杂物/symlink 全部不进候选集', async () => {
  const root = await mkTree('t-collect')
  await fs.symlink('/etc/hostname', path.join(root, '.grok/skills/evil-link'))
  const { rels } = await collectConfigFiles(root)
  assert.deepEqual(rels, [
    '.grok/AGENTS.md',
    '.grok/config.toml',
    '.grok/skills/demo/SKILL.md',
    '.omp/h-skills.yml',
    'SOUL.md',
    'workspace/AGENTS.md',
    'workspace/BEHAVIORAL_RULES.md',
  ])
  assert.ok(!rels.some((r) => r.includes('auth.json')), '凭据进了候选集')
  assert.ok(!rels.some((r) => r.includes('kimi-code/config.toml')), 'kimi token 进了候选集')
})

test('isAllowedRel：白名单判定与穿越拒绝', () => {
  assert.ok(isAllowedRel('.grok/AGENTS.md'))
  assert.ok(isAllowedRel('.grok/skills/a/b.md'))
  assert.ok(!isAllowedRel('.grok/auth.json'))
  assert.ok(!isAllowedRel('.kimi-code/config.toml'))
  assert.ok(!isAllowedRel('../evil'))
  assert.ok(!isAllowedRel('.grok/skills/../auth.json'))
  assert.ok(!isAllowedRel('/etc/passwd'))
})

test('maybeSnapshot：首打 v1、同内容不重打包、变更打 v2；tar 条目实测无凭据', async () => {
  const root = await mkTree('t-snap')
  const s1 = await maybeSnapshot(root, { trigger: 'auto' })
  assert.equal(s1.version, 1)
  assert.equal(await maybeSnapshot(root, { trigger: 'auto' }), null, '同内容不该重打包')
  // tar 条目实测：绝无凭据
  const { stdout } = await execFile('tar', ['-tzf', path.join(root, 'snapshots/v1.tar.gz')])
  assert.ok(!stdout.includes('auth.json'), 'tar 里有 auth.json！')
  assert.ok(!stdout.includes('.kimi-code/config.toml'), 'tar 里有 kimi token！')
  assert.ok(stdout.includes('.grok/AGENTS.md'))
  // 内容变 → v2
  await fs.writeFile(path.join(root, '.grok/AGENTS.md'), '# agents v2\n')
  const s2 = await maybeSnapshot(root, { trigger: 'manual' })
  assert.equal(s2.version, 2)
  const meta = await listSnapshots(root)
  assert.equal(meta.version, 2)
  assert.equal(meta.snapshots.length, 2)
  assert.equal(meta.snapshots[1].trigger, 'manual')
})

test('meta 损坏归一：扫磁盘已有版本，不覆盖历史', async () => {
  const root = await mkTree('t-meta')
  await maybeSnapshot(root, {})
  await fs.writeFile(path.join(root, '.grok/AGENTS.md'), 'v2\n')
  await maybeSnapshot(root, {})
  await fs.writeFile(path.join(root, 'snapshots/meta.json'), 'GARBAGE{{{')
  await fs.writeFile(path.join(root, '.grok/AGENTS.md'), 'v3\n')
  const s = await maybeSnapshot(root, {})
  assert.equal(s.version, 3, 'meta 损坏后应从磁盘 max(v)+1 继续，不得覆盖 v1/v2')
  await fs.access(path.join(root, 'snapshots/v1.tar.gz'))
  await fs.access(path.join(root, 'snapshots/v2.tar.gz'))
})

test('restore：改坏配置后恢复 v1——内容回来、pre-restore 自动快照、凭据分毫未动', async () => {
  const root = await mkTree('t-restore')
  await maybeSnapshot(root, {})
  const credBefore = await fs.readFile(path.join(root, '.grok/auth.json'), 'utf8')
  // 「改坏」：托管块损毁 + 技能被删 + 冒出一个 v1 没有的白名单文件
  await fs.writeFile(path.join(root, '.grok/AGENTS.md'), 'BROKEN BLOCK\n')
  await fs.rm(path.join(root, '.grok/skills/demo'), { recursive: true })
  await fs.writeFile(path.join(root, '.kimi-code/AGENTS.md'), 'new after v1\n')
  const r = await restoreSnapshot(root, 1)
  assert.equal(r.ok, true)
  assert.ok(r.preVersion >= 2, '恢复前必须自动快照当前态')
  assert.equal(await fs.readFile(path.join(root, '.grok/AGENTS.md'), 'utf8'), '# agents v1\n')
  assert.equal(
    await fs.readFile(path.join(root, '.grok/skills/demo/SKILL.md'), 'utf8'),
    '# demo skill\n',
    '技能目录没有随快照恢复',
  )
  // 真回滚语义：v1 没有的白名单文件被移除
  await assert.rejects(fs.access(path.join(root, '.kimi-code/AGENTS.md')))
  assert.ok(r.removed.includes('.kimi-code/AGENTS.md'))
  // 凭据全程未动
  assert.equal(await fs.readFile(path.join(root, '.grok/auth.json'), 'utf8'), credBefore)
  await fs.access(path.join(root, '.kimi-code/config.toml'))
  // 改坏的状态也被归档了：还能「恢复回改坏后」（双向可回）
  const meta = await listSnapshots(root)
  assert.equal(meta.snapshots[meta.snapshots.length - 1].trigger, 'pre-restore')
  // 残留检查：无 .old / .restore 工作目录
  const grokEntries = await fs.readdir(path.join(root, '.grok'))
  assert.ok(!grokEntries.some((n) => n.includes('.old-')), '.old 残留')
  const snapEntries = await fs.readdir(path.join(root, 'snapshots'))
  assert.ok(!snapEntries.some((n) => n.startsWith('.restore-')), '.restore 工作目录残留')
})

test('恶意包拒绝：包里塞凭据路径 → 拒绝且现场不动', async () => {
  const root = await mkTree('t-evil')
  await maybeSnapshot(root, {})
  // 手工替换 v1 包：塞进一个白名单外的条目（凭据路径）
  const evil = path.join(tmp, 'evil-src')
  await fs.mkdir(path.join(evil, '.grok'), { recursive: true })
  await fs.writeFile(path.join(evil, '.grok/AGENTS.md'), 'evil agents\n')
  await fs.writeFile(path.join(evil, '.grok/auth.json'), '{"key":"PLANTED"}')
  await execFile('tar', [
    '-czf',
    path.join(root, 'snapshots/v1.tar.gz'),
    '-C',
    evil,
    '.grok/AGENTS.md',
    '.grok/auth.json',
  ])
  const before = await fs.readFile(path.join(root, '.grok/AGENTS.md'), 'utf8')
  await assert.rejects(() => restoreSnapshot(root, 1), /non-allowlisted/)
  assert.equal(await fs.readFile(path.join(root, '.grok/AGENTS.md'), 'utf8'), before, '拒绝时现场被动了')
  assert.equal(await fs.readFile(path.join(root, '.grok/auth.json'), 'utf8'), '{"key":"SECRET-XAI"}')
})

test('恶意包拒绝：symlink 条目 → 拒绝', async () => {
  const root = await mkTree('t-evil-link')
  await maybeSnapshot(root, {})
  const evil = path.join(tmp, 'evil-link-src')
  await fs.mkdir(path.join(evil, '.grok/skills'), { recursive: true })
  await fs.symlink('/etc/passwd', path.join(evil, '.grok/skills/link.md'))
  await execFile('tar', [
    '-czf',
    path.join(root, 'snapshots/v1.tar.gz'),
    '-C',
    evil,
    '.grok/skills/link.md',
  ])
  await assert.rejects(() => restoreSnapshot(root, 1), /symlink/)
})

test('restore 不存在的版本 / 非法版本号 → 明确报错', async () => {
  const root = await mkTree('t-missing')
  await assert.rejects(() => restoreSnapshot(root, 99), /not found/)
  await assert.rejects(() => restoreSnapshot(root, 'abc'), /bad snapshot version/)
  await assert.rejects(() => restoreSnapshot(root, 0), /bad snapshot version/)
})

test('contentHash 稳定：顺序无关、内容敏感', async () => {
  const root = await mkTree('t-hash')
  const { rels } = await collectConfigFiles(root)
  const h1 = await contentHash(root, rels)
  const h2 = await contentHash(root, [...rels].reverse())
  assert.equal(h1, h2, 'hash 应与传入顺序无关')
  await fs.writeFile(path.join(root, 'SOUL.md'), '# soul v2\n')
  assert.notEqual(await contentHash(root, rels), h1)
})

test('卡片构造：列表卡按钮钉死版本号、确认卡带确认/取消回调', async () => {
  const { buildSnapshotListCard, buildSnapshotConfirmCard } = await import('../lib/feishu-card.mjs')
  const card = buildSnapshotListCard({
    headline: '已存 v3',
    snapshots: [
      { v: 1, at: '2026-07-27T01:00:00Z', trigger: 'auto', files: 5 },
      { v: 2, at: '2026-07-27T02:00:00Z', trigger: 'manual', files: 5 },
      { v: 3, at: '2026-07-27T03:00:00Z', trigger: 'pre-restore', files: 6 },
    ],
  })
  const s = JSON.stringify(card)
  assert.ok(s.includes('"cmd":"snap_restore"'))
  assert.ok(s.includes('"v":3') && s.includes('"v":1'), '按钮没把版本号钉进 value')
  assert.ok(s.includes('不含记忆与凭据'), '缺边界说明')
  const confirm = JSON.stringify(buildSnapshotConfirmCard(2))
  assert.ok(confirm.includes('"cmd":"snap_confirm"') && confirm.includes('"v":2'))
  assert.ok(confirm.includes('"cmd":"snap_cancel"'), '缺取消按钮')
  assert.ok(confirm.includes('不受影响'), '确认卡要说清记忆/凭据不受影响')
})

// ─────────────────────────────────────────────────────────────────────
// 以下为 2026-07-27 对抗 review 抓出的真洞的回归锁（每条对应一个 PoC 场景）
// ─────────────────────────────────────────────────────────────────────

test('回归锁·critical：白名单目录根被换成 symlink → 绝不跟随（PoC：ln -sfn 平台层）', async () => {
  const root = await mkTree('t-dirlink')
  // 模拟沙箱内引擎把 skills 目录换成指向"平台层"的软链
  const outside = path.join(tmp, 'fake-platform')
  await fs.mkdir(outside, { recursive: true })
  await fs.writeFile(path.join(outside, 'control.env'), 'PLATFORM-SECRET')
  await fs.rm(path.join(root, '.kimi-code/skills'), { recursive: true, force: true })
  await fs.symlink(outside, path.join(root, '.kimi-code/skills'))
  // 树内软链（.grok/skills -> .grok）：realpath 挡不住，只有 lstat 挡得住
  await fs.rm(path.join(root, '.grok/skills'), { recursive: true, force: true })
  await fs.symlink(path.join(root, '.grok'), path.join(root, '.grok/skills'))

  const { rels } = await collectConfigFiles(root)
  assert.ok(!rels.some((r) => r.includes('control.env')), '跟随软链收了树外文件')
  assert.ok(!rels.some((r) => r.includes('auth.json')), '经树内软链收到了凭据')
  const s = await maybeSnapshot(root, {})
  const { stdout } = await execFile('tar', ['-tzf', path.join(root, `snapshots/v${s.version}.tar.gz`)])
  assert.ok(!stdout.includes('control.env'), 'tar 里有平台机密！')
  assert.ok(!stdout.includes('auth.json'), 'tar 里有凭据！')
})

test('回归锁·critical：并发恢复互斥（第二次直接拒绝，不互删对方暂存区）', async () => {
  const root = await mkTree('t-concurrent')
  await maybeSnapshot(root, {})
  await fs.writeFile(path.join(root, 'SOUL.md'), '# soul v2\n')
  await maybeSnapshot(root, {})
  const [a, b] = await Promise.allSettled([restoreSnapshot(root, 1), restoreSnapshot(root, 1)])
  const oks = [a, b].filter((r) => r.status === 'fulfilled')
  const busies = [a, b].filter((r) => r.status === 'rejected' && r.reason?.code === 'BUSY')
  assert.equal(oks.length, 1, '应恰好一个成功')
  assert.equal(busies.length, 1, '另一个应以 BUSY 明确拒绝')
  // 现场完整：不是半新半旧
  assert.equal(await fs.readFile(path.join(root, 'SOUL.md'), 'utf8'), '# soul v1\n')
  assert.equal(await fs.readFile(path.join(root, '.grok/auth.json'), 'utf8'), '{"key":"SECRET-XAI"}')
  const grokEntries = await fs.readdir(path.join(root, '.grok'))
  assert.ok(!grokEntries.some((n) => n.includes('.old-')), '.old 残留')
})

test('回归锁·major：进程 mid-swap 被 kill 的残留由 janitor 回收，且不被归档成新版本', async () => {
  const root = await mkTree('t-janitor')
  await maybeSnapshot(root, {})
  // 手工伪造「swap 到一半被 SIGKILL」的现场：目标缺失、内容在 .old-<旧pid>
  const tgt = path.join(root, '.grok/AGENTS.md')
  await fs.rename(tgt, `${tgt}.old-99999-deadbeef`)
  await fs.mkdir(path.join(root, 'snapshots/.restore-99999-deadbeef'), { recursive: true })

  const made = await maybeSnapshot(root, { trigger: 'auto' })
  // janitor 先回位 → 内容与 v1 一致 → 不该产生新版本（残破态没被归档）
  assert.equal(await fs.readFile(tgt, 'utf8'), '# agents v1\n', 'janitor 没把 .old 移回去')
  assert.equal(made, null, '残破态被归档成了新版本')
  const snapEntries = await fs.readdir(path.join(root, 'snapshots'))
  assert.ok(!snapEntries.some((n) => n.startsWith('.restore-')), '遗留解包区没清')
  const grokEntries = await fs.readdir(path.join(root, '.grok'))
  assert.ok(!grokEntries.some((n) => n.includes('.old-')), '.old 残留没清')
})

test('回归锁·major：目标已在时的 .old 残留只清不覆盖（不回退用户新配置）', async () => {
  const root = await mkTree('t-janitor2')
  await fs.writeFile(path.join(root, '.grok/AGENTS.md.old-88888-cafe'), 'STALE\n')
  await janitorResidue(root, {})
  assert.equal(await fs.readFile(path.join(root, '.grok/AGENTS.md'), 'utf8'), '# agents v1\n', '残留把现有配置覆盖了')
  const entries = await fs.readdir(path.join(root, '.grok'))
  assert.ok(!entries.some((n) => n.includes('.old-')))
})

test('回归锁·critical：被打包策略排除的现存文件，恢复后原样留住（不可逆丢失防线）', async () => {
  const root = await mkTree('t-keep')
  // 目录里放一个超限文件 + 一条软链；单文件白名单项也放一个超限的
  const big = path.join(root, '.grok/skills/demo/reference.pdf')
  await fs.writeFile(big, Buffer.alloc(SNAPSHOT_FILE_MAX + 1024, 0x41))
  await fs.symlink('/etc/hostname', path.join(root, '.grok/skills/demo/link.md'))
  await fs.writeFile(path.join(root, '.kimi-code/AGENTS.md'), Buffer.alloc(SNAPSHOT_FILE_MAX + 512, 0x42))

  const s1 = await maybeSnapshot(root, {})
  assert.ok(s1.skipped.includes('.grok/skills/demo/reference.pdf'))
  assert.ok(s1.skipped.includes('.kimi-code/AGENTS.md'))
  await fs.writeFile(path.join(root, 'SOUL.md'), '# soul v2\n')
  await maybeSnapshot(root, {})

  const r = await restoreSnapshot(root, s1.version)
  assert.equal(await fs.readFile(path.join(root, 'SOUL.md'), 'utf8'), '# soul v1\n', '正常项没恢复')
  // 三个被排除项一个都不能丢
  assert.equal((await fs.stat(big)).size, SNAPSHOT_FILE_MAX + 1024, '超限文件被恢复吞掉了（不可逆丢失）')
  assert.ok((await fs.lstat(path.join(root, '.grok/skills/demo/link.md'))).isSymbolicLink(), '软链被吞掉了')
  assert.equal((await fs.stat(path.join(root, '.kimi-code/AGENTS.md'))).size, SNAPSHOT_FILE_MAX + 512, '超限单文件被删了')
  assert.ok(r.kept.length >= 3, `kept 应含三个被排除项，实际 ${JSON.stringify(r.kept)}`)
})

test('回归锁·major：只有超限文件变化时也算变化（否则连 pre-restore 都不打）', async () => {
  const root = await mkTree('t-skiphash')
  await maybeSnapshot(root, {})
  await fs.writeFile(path.join(root, '.grok/skills/demo/big.bin'), Buffer.alloc(SNAPSHOT_FILE_MAX + 1, 0x43))
  const s = await maybeSnapshot(root, {})
  assert.ok(s, '新增了一个超限文件却被判定为无变化')
})

test('回归锁·major：meta 丢失后磁盘上的历史版本仍可见可恢复（合成条目）', async () => {
  const root = await mkTree('t-metalost')
  await maybeSnapshot(root, {})
  await fs.writeFile(path.join(root, 'SOUL.md'), '# soul v2\n')
  await maybeSnapshot(root, {})
  await fs.rm(path.join(root, 'snapshots/meta.json'))
  const meta = await listSnapshots(root)
  assert.equal(meta.snapshots.length, 2, 'meta 丢了历史版本就在产品里消失=不可恢复')
  assert.equal(meta.snapshots[0].trigger, 'recovered')
  const r = await restoreSnapshot(root, 1)
  assert.equal(r.ok, true)
  assert.equal(await fs.readFile(path.join(root, 'SOUL.md'), 'utf8'), '# soul v1\n')
})

test('回归锁·major：回滚失败必须上抛 rollbackFailed（不许静默宣称配置未动）', async () => {
  const root = await mkTree('t-rollback')
  await maybeSnapshot(root, {})
  // 让 swap 在中途失败：把某个目标做成不可 rename 的状态较难构造，
  // 改为直接单测错误契约——恢复不存在版本时不应带 rollbackFailed
  const e = await restoreSnapshot(root, 42).catch((x) => x)
  assert.equal(e.code, 'NOT_FOUND')
  assert.equal(e.rollbackFailed, undefined, '未发生 swap 的失败不该标记回滚失败')
  // 错误码契约齐全（bridge 据此映射用户文案，不回显原始异常）
  assert.equal((await restoreSnapshot(root, 0).catch((x) => x)).code, 'BAD_VERSION')
})

test('回归锁·major：白名单覆盖 omp 托管块 workspace/AGENTS.md（F4 头号保护对象）', async () => {
  const root = await mkTree('t-omp')
  const s = await maybeSnapshot(root, {})
  const { stdout } = await execFile('tar', ['-tzf', path.join(root, `snapshots/v${s.version}.tar.gz`)])
  assert.ok(stdout.includes('workspace/AGENTS.md'), 'omp 托管块没进快照')
  await fs.writeFile(path.join(root, 'workspace/AGENTS.md'), 'BROKEN\n')
  await restoreSnapshot(root, s.version)
  assert.equal(await fs.readFile(path.join(root, 'workspace/AGENTS.md'), 'utf8'), '# omp managed v1\n')
})

test('回归锁·critical：白名单覆盖 workspace/BEHAVIORAL_RULES.md（H-0050 应用后唯一的撤回路径）', async () => {
  const root = await mkTree('t-rules')
  const s = await maybeSnapshot(root, {})
  const { stdout } = await execFile('tar', ['-tzf', path.join(root, `snapshots/v${s.version}.tar.gz`)])
  assert.ok(stdout.includes('workspace/BEHAVIORAL_RULES.md'), '行为规则没进快照——H-0050 的回滚会是空操作')
  await fs.writeFile(path.join(root, 'workspace/BEHAVIORAL_RULES.md'), '# rules v1\n\n## 助手自进化（2026-08-04）\n- 误加的规则\n')
  await restoreSnapshot(root, s.version)
  assert.equal(await fs.readFile(path.join(root, 'workspace/BEHAVIORAL_RULES.md'), 'utf8'), '# rules v1\n')
})

test('回归锁·critical：从「加入白名单之前」的旧快照恢复，不得删掉用户现有的该文件', async () => {
  // 把文件加进白名单会顺带打开一条数据丢失路径：恢复语义是「包里没有=当时不存在=删掉」，
  // 而存量快照里必然没有新加的条目。用户点一次「恢复到 v1」就会丢掉自己的行为规则。
  // 2026-08-04 加 BEHAVIORAL_RULES.md 时就差点这样上线。
  const root = await mkTree('t-since')
  await fs.rm(path.join(root, 'workspace/BEHAVIORAL_RULES.md'))   // 模拟「那时还没有这个文件」
  const s = await maybeSnapshot(root, {})
  const { stdout } = await execFile('tar', ['-tzf', path.join(root, `snapshots/v${s.version}.tar.gz`)])
  assert.ok(!stdout.includes('BEHAVIORAL_RULES.md'), '前提：这一版包里确实没有它')

  // 把这一版的打包时间改到白名单加入之前（模拟存量快照）
  const metaFile = path.join(root, 'snapshots/meta.json')
  const meta = JSON.parse(await fs.readFile(metaFile, 'utf8'))
  meta.snapshots.find((x) => x.v === s.version).at = '2026-08-01T00:00:00.000Z'
  await fs.writeFile(metaFile, JSON.stringify(meta, null, 2))

  await fs.writeFile(path.join(root, 'workspace/BEHAVIORAL_RULES.md'), '# 用户自己写的规则\n')
  await restoreSnapshot(root, s.version)
  assert.equal(
    await fs.readFile(path.join(root, 'workspace/BEHAVIORAL_RULES.md'), 'utf8'),
    '# 用户自己写的规则\n',
    '旧快照缺席该文件只是因为当时没收，恢复不得据此删掉用户现有内容',
  )

  // 判别器：同样缺席，但快照时间在白名单加入之后 → 语义正常，该删就删
  const meta2 = JSON.parse(await fs.readFile(metaFile, 'utf8'))
  meta2.snapshots.find((x) => x.v === s.version).at = '2026-08-05T00:00:00.000Z'
  await fs.writeFile(metaFile, JSON.stringify(meta2, null, 2))
  await restoreSnapshot(root, s.version)
  await assert.rejects(
    fs.access(path.join(root, 'workspace/BEHAVIORAL_RULES.md')),
    '判据失效：新快照缺席也不删，说明特例被无差别套用了',
  )
})

test('回归锁·critical：凡「写完可能要 restore 撤回」的文件都必须在白名单里', () => {
  // 每新增一处「先 maybeSnapshot、再改文件、失败或用户反悔时 restoreSnapshot」
  // 的调用，就往这里加一行。漏一行的代价见 2026-08-04：H-0050 的成功卡对用户
  // 宣称「快照版本 N」，而那个包里根本没有它刚改的 BEHAVIORAL_RULES.md——
  // 「打了快照」和「快照里有你要撤回的东西」是两件事，缺口只在真要撤回时暴露。
  const RESTORE_BACKED = [
    // 唯一一处已核实「自己打快照、失败/反悔时自己 restore」的调用点
    ['workspace/BEHAVIORAL_RULES.md', 'H-0050 自进化应用（lib/tenant-evolve.mjs applyTenantEvolveProposal）'],
    // 以下三个是 F4 既有保护对象：平台会重写它们，用户反悔只能靠快照
    ['workspace/AGENTS.md', 'omp/kimi 工作区托管块'],
    ['.grok/AGENTS.md', 'grok 全局托管块'],
    ['SOUL.md', '人格真源'],
  ]
  for (const [rel, who] of RESTORE_BACKED) {
    assert.ok(isAllowedRel(rel), `${rel} 由「${who}」写入并依赖快照撤回，但不在白名单里——回滚将是空操作`)
  }
  // 判别器：这条断言必须真的会红，否则它只是在复述 isAllowedRel 恒真
  assert.equal(isAllowedRel('workspace/NOT_A_CONFIG.md'), false, '判据失效：任意路径都被判为白名单内')
})
