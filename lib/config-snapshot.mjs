/**
 * F4 · Agent 配置版本化快照（执行面）。
 *
 * 解「H 改坏 AGENTS.md 托管块 / 技能配置无法回退」：每次 app 装配在 ensure*
 * 写托管块**之前**打自动快照（内容没变不重打包，见 maybeSnapshot），用户随时
 * 发「快照」查看版本、经卡片两跳确认恢复任意一版。
 *
 * 语义移植 penguin-harness snapshot-service（调研报告 §4，源码
 * packages/server/src/services/snapshot-service.ts:53-185），三条硬规则：
 *  1. **凭据永不入包**——白名单式打包（task-trace 同款教训：白名单而非黑名单，
 *     `.grok/auth.json` / `.kimi-code/config.toml`（内嵌 token）根本不在候选集；
 *     omp/minimax key 本就不落盘）。**光有白名单还不够**：白名单目录的**根**
 *     若被换成 symlink，readdir 会跟随过去（沙箱内引擎对用户树有写权限），
 *     `ln -sfn /srv/h-platform ~/.kimi-code/skills` 就能把平台机密卷进包 ——
 *     所以每一层都 lstat 判真目录，且逐个 realpath 断言仍在用户树内
 *     （2026-07-27 对抗 review 的 PoC 实锤，两道都不能省：指向树外的靠
 *     realpath 挡，`.grok/skills -> .grok` 这种树内软链只有 lstat 挡得住）。
 *  2. **原子落盘**：tar/meta 全部 tmp+rename；恢复走两阶段 rename swap
 *     （旧物先移 .old → 新物入位 → 全成才删 .old，任一步失败逆序回滚），
 *     同一文件系统内 rename，绝不出现半新半旧现场。回滚本身若也失败，
 *     **失败项随错误上抛**（err.rollbackFailed）——调用方据此改口径告警，
 *     绝不能一边残留半新半旧一边对用户宣称「配置分毫未动」（吞错红线）。
 *  3. **恢复前自动快照当前版本**（penguin「导入前自动快照」）；恢复=覆盖
 *     现有配置，须用户显式确认（飞书卡片两跳，penguin 409 confirm 的 H 形态）。
 *
 * 并发与崩溃（对抗 review 抓出的两个真洞）：
 *  - 同一用户树上的写操作**进程内互斥**（busy 集合）：两次「确认恢复」并发会
 *    互删对方的 .old 与解包区，产出混合树且原件被物理销毁。恢复遇忙即拒，
 *    归档遇忙即跳过（配置正在换，此刻归档的是中间态）。
 *  - 进程 mid-swap 被 SIGKILL（systemd restart）后没有 catch 兜底，现场会
 *    残留 `<target>.old-*`：入口先跑 janitor 把「目标缺失但 .old 还在」的
 *    回位，再做任何归档——否则残破态会被 auto 快照归档成最新版本。
 *
 * version 为自然数单调递增；meta.json 缺失/损坏时扫磁盘上已有 v<N>.tar.gz
 * 取 max 归一，并为丢失的条目合成占位记录（penguin「缺失/非法单点归一」+
 * 不覆盖已有历史；磁盘上有包却在产品里看不见=等于不可恢复）。
 *
 * 快照只含**配置面**，刻意不含引擎记忆/会话/日志——回滚配置不应吞掉用户
 * 这几天的记忆。owner 无用户树，本模块全程不适用（零影响铁律）。
 */
import { execFile as execFileCb } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const execFile = promisify(execFileCb)

/**
 * 白名单：配置面的普通文件（相对用户树根）。
 * `workspace/AGENTS.md` = omp 引擎的人格/方法论托管块（omp-harness.mjs:74），
 * 与 `.grok/AGENTS.md` 分属两个引擎，两个都是 F4 的头号保护对象。
 */
export const SNAPSHOT_FILES = [
  'SOUL.md',
  'workspace/AGENTS.md',
  '.grok/AGENTS.md',
  '.grok/config.toml',
  '.omp/h-skills.yml',
  '.kimi-code/AGENTS.md',
]

/** 白名单：配置面目录（递归收普通文件；L2 skills 三引擎共用一份）。 */
export const SNAPSHOT_DIRS = ['.grok/skills', '.kimi-code/skills']

/** 单文件上限：配置文件都应远小于此；超限跳过并记 log（防误把大文件卷进包）。 */
export const SNAPSHOT_FILE_MAX = 1024 * 1024

const SNAP_DIRNAME = 'snapshots'

/** 同一用户树上的写操作互斥（见文件头「并发与崩溃」）。 */
const busy = new Set()

function err(code, message) {
  const e = new Error(message)
  e.code = code
  return e
}

/** rel 是否落在白名单内（文件精确命中，或目录前缀命中）。恢复侧复用。 */
export function isAllowedRel(rel) {
  const r = String(rel || '')
  if (!r || r.startsWith('/') || r.split('/').includes('..')) return false
  if (SNAPSHOT_FILES.includes(r)) return true
  return SNAPSHOT_DIRS.some((d) => r.startsWith(`${d}/`))
}

const exists = (p) =>
  fs
    .lstat(p)
    .then(() => true)
    .catch(() => false)

/** 递归收目录下普通文件；每层 lstat 判真类型，symlink/其它一律跳过并记入 skipped。 */
async function walkFiles(rootAbs, relBase, onSkip = () => {}) {
  const out = []
  const abs = path.join(rootAbs, relBase)
  // 每层都验：扫描中途目录被换成 symlink 也拦得住
  let st
  try {
    st = await fs.lstat(abs)
  } catch {
    return out
  }
  if (!st.isDirectory()) {
    onSkip(relBase, st.isSymbolicLink() ? 'symlink-dir' : 'not-a-dir')
    return out
  }
  let entries
  try {
    entries = await fs.readdir(abs, { withFileTypes: true })
  } catch {
    return out
  }
  for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = `${relBase}/${ent.name}`
    if (ent.isSymbolicLink()) {
      onSkip(rel, 'symlink')
      continue
    }
    if (ent.isDirectory()) {
      out.push(...(await walkFiles(rootAbs, rel, onSkip)))
    } else if (ent.isFile()) {
      out.push(rel)
    } else {
      onSkip(rel, 'special')
    }
  }
  return out
}

/**
 * 收集当前配置面文件。
 * @returns {Promise<{rels:string[], skipped:string[]}>}
 *   rels=进包的普通文件（排序）；skipped=白名单内但被策略排除的现存条目
 *   （symlink / 超限 / 特殊文件）——恢复时必须原样留住，见 restoreSnapshot。
 */
export async function collectConfigFiles(userRootHost, { log = () => {} } = {}) {
  const rels = []
  const skipped = []
  const note = (rel, why) => {
    log('snapshot skip', why, rel)
    skipped.push(rel)
  }
  for (const rel of SNAPSHOT_FILES) {
    let st
    try {
      st = await fs.lstat(path.join(userRootHost, rel))
    } catch {
      continue // 不存在即不收
    }
    if (!st.isFile()) note(rel, st.isSymbolicLink() ? 'symlink' : 'special')
    else if (st.size > SNAPSHOT_FILE_MAX) note(rel, 'oversized')
    else rels.push(rel)
  }
  for (const dir of SNAPSHOT_DIRS) {
    if (!(await exists(path.join(userRootHost, dir)))) continue
    const files = await walkFiles(userRootHost, dir, note)
    for (const rel of files) {
      const st = await fs.lstat(path.join(userRootHost, rel))
      if (st.size > SNAPSHOT_FILE_MAX) note(rel, 'oversized')
      else rels.push(rel)
    }
  }
  // realpath 终检：挡住「路径中间某段是软链，指向用户树外」的情况
  // （lstat 挡不住中间分量；两道互补，见文件头规则 1）
  const realRoot = await fs.realpath(userRootHost).catch(() => userRootHost)
  const inTree = []
  for (const rel of rels) {
    const real = await fs.realpath(path.join(userRootHost, rel)).catch(() => null)
    if (real && (real === realRoot || real.startsWith(realRoot + path.sep))) inTree.push(rel)
    else note(rel, 'outside-tree')
  }
  return { rels: inTree.sort(), skipped: skipped.sort() }
}

/** 配置面内容指纹：rel+content 逐项 hash；skipped 的路径名也掺入（内容不读）。 */
export async function contentHash(userRootHost, rels, skipped = []) {
  const h = createHash('sha1')
  for (const rel of [...rels].sort()) {
    h.update(rel)
    h.update('\0')
    h.update(await fs.readFile(path.join(userRootHost, rel)))
    h.update('\0')
  }
  // 「唯一的变化是多了个超限文件」也该被视为变化——否则连 pre-restore
  // 备份都不打，恢复时它就被无声吞掉了。
  for (const rel of [...skipped].sort()) {
    h.update(`skip:${rel}`)
    h.update('\0')
  }
  return h.digest('hex')
}

function snapDirOf(userRootHost) {
  return path.join(userRootHost, SNAP_DIRNAME)
}

function tarPathOf(userRootHost, version) {
  return path.join(snapDirOf(userRootHost), `v${version}.tar.gz`)
}

/**
 * 读 meta 并与磁盘对账：version 取 max（防覆盖历史），meta 里缺失但磁盘上
 * 有包的版本合成占位条目（hash=null 不影响去重判断，最多多打一版）。
 */
export async function listSnapshots(userRootHost) {
  const snapDir = snapDirOf(userRootHost)
  let meta = { version: 0, snapshots: [] }
  try {
    const raw = JSON.parse(await fs.readFile(path.join(snapDir, 'meta.json'), 'utf8'))
    if (raw && Number.isInteger(raw.version) && Array.isArray(raw.snapshots)) {
      meta = {
        version: Math.max(0, raw.version),
        snapshots: raw.snapshots.filter((s) => s && Number.isInteger(s.v)),
      }
    }
  } catch {
    /* 首次运行或 meta 损坏：全靠下面的磁盘扫描重建 */
  }
  const known = new Set(meta.snapshots.map((s) => s.v))
  try {
    for (const name of await fs.readdir(snapDir)) {
      const m = /^v(\d+)\.tar\.gz$/.exec(name)
      if (!m) continue
      const v = Number(m[1])
      meta.version = Math.max(meta.version, v)
      if (known.has(v)) continue
      // meta 丢了但包还在：合成条目，让它在产品里可见=可恢复
      const st = await fs.stat(path.join(snapDir, name)).catch(() => null)
      meta.snapshots.push({
        v,
        at: st ? new Date(st.mtimeMs).toISOString() : '',
        trigger: 'recovered',
        files: null,
        bytes: st?.size ?? null,
        hash: null,
      })
    }
  } catch {
    /* snapshots 目录还不存在 */
  }
  meta.snapshots.sort((a, b) => a.v - b.v)
  return meta
}

async function writeMeta(userRootHost, meta) {
  const file = path.join(snapDirOf(userRootHost), 'meta.json')
  const tmp = `${file}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`
  await fs.writeFile(tmp, `${JSON.stringify(meta, null, 2)}\n`)
  await fs.rename(tmp, file)
}

/**
 * 崩溃残留回收：进程在 swap 中途被 kill 后，目标可能缺失而内容躺在
 * `<target>.old-*` 里。目标缺失→把 .old 移回位（完成那次未竟的回滚）；
 * 目标已在→旧残留直接删。同时清掉遗留的 .restore-* 解包区。
 * **必须在任何归档之前跑**，否则残破态会被 auto 快照存成最新版本。
 */
export async function janitorResidue(userRootHost, { log = () => {} } = {}) {
  let restored = 0
  let cleaned = 0
  for (const rel of [...SNAPSHOT_FILES, ...SNAPSHOT_DIRS]) {
    const tgt = path.join(userRootHost, rel)
    const dir = path.dirname(tgt)
    const base = path.basename(tgt)
    let entries
    try {
      entries = await fs.readdir(dir)
    } catch {
      continue
    }
    for (const name of entries) {
      if (!name.startsWith(`${base}.old-`)) continue
      const old = path.join(dir, name)
      try {
        if (await exists(tgt)) {
          await fs.rm(old, { recursive: true, force: true })
          cleaned += 1
        } else {
          await fs.rename(old, tgt)
          restored += 1
          log('snapshot janitor restored', rel)
        }
      } catch (e) {
        log('snapshot janitor fail', rel, String(e?.message || e).slice(0, 100))
      }
    }
  }
  try {
    for (const name of await fs.readdir(snapDirOf(userRootHost))) {
      if (!name.startsWith('.restore-')) continue
      await fs.rm(path.join(snapDirOf(userRootHost), name), { recursive: true, force: true })
      cleaned += 1
    }
  } catch {
    /* 无 snapshots 目录 */
  }
  if (restored || cleaned) log('snapshot janitor', `restored=${restored}`, `cleaned=${cleaned}`)
  return { restored, cleaned }
}

/**
 * 内容有变才打新快照（同内容不重打包——penguin「同版本不重打包」的内容版）。
 * 同一用户树正在恢复时直接跳过（此刻磁盘上是中间态，归档它没有意义）。
 * @returns {Promise<{version:number, files:number, bytes:number, skipped:string[]}|null>}
 */
export async function maybeSnapshot(userRootHost, { trigger = 'auto', log = () => {} } = {}) {
  const key = path.resolve(userRootHost)
  if (busy.has(key)) {
    log('snapshot skip: user tree busy', trigger)
    return null
  }
  busy.add(key)
  try {
    await janitorResidue(userRootHost, { log })
    return await snapshotUnlocked(userRootHost, { trigger, log })
  } finally {
    busy.delete(key)
  }
}

/** 打包本体（调用方需已持有 busy 锁并跑过 janitor）。 */
async function snapshotUnlocked(userRootHost, { trigger, log }) {
  const { rels, skipped } = await collectConfigFiles(userRootHost, { log })
  if (!rels.length && !skipped.length) return null
  const hash = await contentHash(userRootHost, rels, skipped)
  const meta = await listSnapshots(userRootHost)
  const last = meta.snapshots[meta.snapshots.length - 1]
  if (last && last.hash === hash) return null
  if (!rels.length) {
    // 只剩被排除项（全是软链/超限）：没有可打包内容，别造空包
    log('snapshot skip: nothing packable', `skipped=${skipped.length}`)
    return null
  }

  const snapDir = snapDirOf(userRootHost)
  await fs.mkdir(snapDir, { recursive: true })
  const version = meta.version + 1
  const tarFile = tarPathOf(userRootHost, version)
  const tmpTar = `${tarFile}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`
  // 文件列表逐条传给 tar，`--` 终止选项解析（文件名以 - 开头也不会被当参数）；
  // 包里只有已过白名单的普通文件条目，恢复侧因此可以「非普通文件即拒绝」。
  await execFile('tar', ['-czf', tmpTar, '-C', userRootHost, '--', ...rels])
  const bytes = (await fs.stat(tmpTar)).size
  await fs.rename(tmpTar, tarFile)
  meta.version = version
  meta.snapshots.push({
    v: version,
    at: new Date().toISOString(),
    trigger,
    files: rels.length,
    bytes,
    hash,
  })
  await writeMeta(userRootHost, meta)
  log('snapshot made', `v${version}`, trigger, `${rels.length} files`, `${bytes}B`)
  return { version, files: rels.length, bytes, skipped }
}

/** 解包目录全量校验：只允许目录与白名单内普通文件；任何越轨即 throw。 */
async function verifyExtracted(workDir, relBase = '') {
  const abs = path.join(workDir, relBase)
  const entries = await fs.readdir(abs, { withFileTypes: true })
  for (const ent of entries) {
    const rel = relBase ? `${relBase}/${ent.name}` : ent.name
    if (ent.isSymbolicLink()) throw err('VERIFY', `snapshot rejected: symlink entry ${rel}`)
    if (ent.isDirectory()) {
      await verifyExtracted(workDir, rel)
    } else if (ent.isFile()) {
      if (!isAllowedRel(rel)) throw err('VERIFY', `snapshot rejected: non-allowlisted entry ${rel}`)
    } else {
      throw err('VERIFY', `snapshot rejected: special entry ${rel}`)
    }
  }
}

/**
 * 恢复到版本 v。步骤：
 *  1. janitor 回收崩溃残留 → 给当前配置打 pre-restore 快照（打不了就中止）；
 *  2. 解包到用户树内工作目录（同 FS，保证 rename 原子）+ 白名单全量再验；
 *  3. 两阶段 swap：所有现存目标先 rename 到 .old → 包内容 rename 入位；
 *     任一步失败逆序回滚（.old 移回、已入位的移出），全成才删 .old。
 *
 * 「当前有、包里无」的白名单项会被移除（真回滚语义）——**但被打包策略排除
 * 的现存条目除外**（软链/超限文件从来没进过任何一版包，连 pre-restore 都救
 * 不回它们，删了就是不可逆丢失）：单文件项直接跳过该单元，目录内的条目在
 * swap 成功后从 .old 里搬回原位。凭据不在白名单，全程不被触碰。
 *
 * @returns {Promise<{ok:true, version:number, restored:string[], removed:string[],
 *   kept:string[], preVersion:number|null, undoVersion:number|null}>}
 *   undoVersion=「恢复前状态存在哪一版」，用户据此一键撤销本次恢复。
 * @throws {Error & {code:string, rollbackFailed?:Array}} code ∈
 *   BUSY/BAD_VERSION/NOT_FOUND/EXTRACT/VERIFY/SWAP；rollbackFailed 非空 =
 *   现场可能半新半旧，调用方必须改口径告警（绝不能宣称「配置未动」）。
 */
export async function restoreSnapshot(userRootHost, version, { log = () => {} } = {}) {
  const v = Number(version)
  if (!Number.isInteger(v) || v < 1) throw err('BAD_VERSION', `bad snapshot version: ${version}`)
  const key = path.resolve(userRootHost)
  if (busy.has(key)) throw err('BUSY', 'another snapshot operation is in progress')
  busy.add(key)
  try {
    return await restoreUnlocked(userRootHost, v, { log })
  } finally {
    busy.delete(key)
  }
}

async function restoreUnlocked(userRootHost, v, { log }) {
  const tarFile = tarPathOf(userRootHost, v)
  if (!(await exists(tarFile))) throw err('NOT_FOUND', `snapshot v${v} not found`)

  await janitorResidue(userRootHost, { log })
  const pre = await snapshotUnlocked(userRootHost, { trigger: 'pre-restore', log })
  try {
    return await swapToVersion(userRootHost, v, pre, { log })
  } catch (e) {
    // pre 版本号随错误上抛：swap 失败（尤其回滚也失败）时，调用方要能告诉
    // 用户「原配置备份在 vN」——这是半新半旧现场唯一的自救入口。
    if (pre?.version) e.preVersion = pre.version
    throw e
  }
}

async function swapToVersion(userRootHost, v, pre, { log }) {
  const tarFile = tarPathOf(userRootHost, v)
  // 「撤销点」：恢复前的状态落在哪一版。pre 打了新版就是它；没打说明当前内容
  // 与最新快照一致（同内容不重打包），那一版就是撤销点。少了这个号，用户看到
  // 「未新建备份版本」会以为没得回退（真机 E2E 暴露）。
  const metaNow = await listSnapshots(userRootHost)
  const undoVersion = pre?.version ?? (metaNow.snapshots[metaNow.snapshots.length - 1]?.v ?? null)
  // 当前被排除的条目（恢复后要原样留住的那些）
  const { skipped } = await collectConfigFiles(userRootHost, { log: () => {} })
  const skipSet = new Set(skipped)

  const stamp = `${process.pid}-${randomUUID().slice(0, 8)}`
  const workDir = path.join(snapDirOf(userRootHost), `.restore-${stamp}`)
  await fs.mkdir(workDir, { recursive: true })
  try {
    try {
      await execFile('tar', ['-xzf', tarFile, '-C', workDir])
    } catch (e) {
      throw err('EXTRACT', `extract failed: ${String(e?.message || e).slice(0, 200)}`)
    }
    await verifyExtracted(workDir)

    // swap 单元：白名单文件逐个 + 白名单目录整个
    const units = [...SNAPSHOT_FILES, ...SNAPSHOT_DIRS]
    const undo = [] // 逆序回滚记录
    const oldByRel = new Map()
    const restored = []
    const removed = []
    const kept = []
    try {
      for (const rel of units) {
        const src = path.join(workDir, rel)
        const tgt = path.join(userRootHost, rel)
        const srcHas = await exists(src)
        const tgtHas = await exists(tgt)
        if (!srcHas && !tgtHas) continue
        // 单文件被打包策略排除（软链/超限）：包里必然没有它，别删——原样留着
        if (!srcHas && skipSet.has(rel)) {
          kept.push(rel)
          continue
        }
        if (tgtHas) {
          const old = `${tgt}.old-${stamp}`
          await fs.rm(old, { recursive: true, force: true })
          await fs.rename(tgt, old)
          undo.push({ type: 'old-away', old, tgt })
          oldByRel.set(rel, old)
        }
        if (srcHas) {
          await fs.mkdir(path.dirname(tgt), { recursive: true })
          await fs.rename(src, tgt)
          undo.push({ type: 'moved-in', src, tgt })
          restored.push(rel)
        } else {
          removed.push(rel)
        }
      }
    } catch (e) {
      // 逆序回滚：已入位的移出、.old 移回——恢复失败绝不留半新半旧现场。
      // 回滚本身失败的项必须上抛，让调用方改口径（不能宣称「配置未动」）。
      const rollbackFailed = []
      for (const step of undo.reverse()) {
        try {
          if (step.type === 'moved-in') await fs.rename(step.tgt, step.src)
          else await fs.rename(step.old, step.tgt)
        } catch (re) {
          rollbackFailed.push({ target: step.tgt, residue: step.old || null })
          log('snapshot restore rollback fail', step.tgt, String(re?.message || re).slice(0, 120))
        }
      }
      const wrapped = err(e?.code || 'SWAP', String(e?.message || e))
      if (rollbackFailed.length) wrapped.rollbackFailed = rollbackFailed
      throw wrapped
    }

    // 全部入位成功：把目录里「打包策略排除的现存条目」从 .old 搬回新目录，
    // 再删 .old。这些路径与包内条目必不冲突（包里本来就没有它们）。
    for (const dir of SNAPSHOT_DIRS) {
      const old = oldByRel.get(dir)
      if (!old) continue
      for (const rel of skipSet) {
        if (!rel.startsWith(`${dir}/`)) continue
        const fromAbs = path.join(old, rel.slice(dir.length + 1))
        const to = path.join(userRootHost, rel)
        try {
          if (!(await exists(fromAbs))) continue
          await fs.mkdir(path.dirname(to), { recursive: true })
          if (await exists(to)) continue // 包里居然有同名项：以包为准，不覆盖
          await fs.rename(fromAbs, to)
          kept.push(rel)
        } catch (e) {
          log('snapshot keep-excluded fail', rel, String(e?.message || e).slice(0, 100))
        }
      }
    }
    for (const old of oldByRel.values()) await fs.rm(old, { recursive: true, force: true })
    // skills 目录保底存在（引擎期望目录在）
    for (const dir of SNAPSHOT_DIRS) {
      await fs.mkdir(path.join(userRootHost, dir), { recursive: true })
    }
    log(
      'snapshot restored',
      `v${v}`,
      `${restored.length} restored`,
      `${removed.length} removed`,
      `${kept.length} kept`,
    )
    return {
      ok: true,
      version: v,
      restored,
      removed,
      kept,
      preVersion: pre?.version ?? null,
      undoVersion,
    }
  } finally {
    await fs.rm(workDir, { recursive: true, force: true })
  }
}
