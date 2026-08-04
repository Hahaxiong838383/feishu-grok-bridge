/**
 * 配置版本化快照（F4 用户树配置面 + F6a 起参数化供任意"编辑面"复用）。
 *
 * 解「H 改坏 AGENTS.md 托管块 / 技能配置无法回退」：每次 app 装配在 ensure*
 * 写托管块**之前**打自动快照（内容没变不重打包，见 maybeSnapshot），用户随时
 * 发「快照」查看版本、经卡片两跳确认恢复任意一版。
 *
 * **两套白名单，一套防线**（F6a，2026-07-27）：`createSnapshotStore` 把
 * root/白名单/存放目录参数化——F4 的用户树配置面与 evolve 管线的 owner PROMPT
 * 编辑面共用同一套原子/安全逻辑。刻意不另起一套的原因：下面三条 critical 的
 * 修复（symlink 双检、per-root 互斥、排除项搬回、janitor、回滚失败上抛）全在
 * 这套逻辑里，复制一份等于把三个已修的坑重新埋一遍。顶层同名导出 = 默认
 * 用户树白名单的绑定版，F4 调用方零改动。
 *
 * 语义移植 penguin-harness snapshot-service（调研报告 §4，源码
 * packages/server/src/services/snapshot-service.ts:53-185），三条硬规则：
 *  1. **凭据永不入包**——白名单式打包（task-trace 同款教训：白名单而非黑名单，
 *     `.grok/auth.json` / `.kimi-code/config.toml`（内嵌 token）根本不在候选集；
 *     omp/minimax key 本就不落盘）。**光有白名单还不够**：白名单目录的**根**
 *     若被换成 symlink，readdir 会跟随过去（沙箱内引擎对用户树有写权限），
 *     `ln -sfn /srv/h-platform ~/.kimi-code/skills` 就能把平台机密卷进包 ——
 *     所以每一层都 lstat 判真目录，且逐个 realpath 断言仍在 root 内
 *     （2026-07-27 对抗 review 的 PoC 实锤，两道都不能省：指向树外的靠
 *     realpath 挡，`.grok/skills -> .grok` 这种树内软链只有 lstat 挡得住）。
 *  2. **原子落盘**：tar/meta 全部 tmp+rename；恢复走两阶段 rename swap
 *     （旧物先移 .old → 新物入位 → 全成才删 .old，任一步失败逆序回滚），
 *     同一文件系统内 rename，绝不出现半新半旧现场。回滚本身若也失败，
 *     **失败项随错误上抛**（err.rollbackFailed）——调用方据此改口径告警，
 *     绝不能一边残留半新半旧一边对用户宣称「配置分毫未动」（吞错红线）。
 *  3. **恢复前自动快照当前版本**（penguin「导入前自动快照」）；恢复=覆盖
 *     现有配置，须显式确认（F4=飞书卡片两跳；evolve=eval 失败才自动回滚）。
 *
 * 并发与崩溃（对抗 review 抓出的两个真洞）：
 *  - 同一 root 上的写操作**进程内互斥**（busy 集合，键=resolve(root)，跨
 *    store 共享）：两次恢复并发会互删对方的 .old 与解包区，产出混合树且
 *    原件被物理销毁。恢复遇忙即拒，归档遇忙即跳过。
 *  - 进程 mid-swap 被 SIGKILL（systemd restart）后没有 catch 兜底，现场会
 *    残留 `<target>.old-*`：入口先跑 janitor 把「目标缺失但 .old 还在」的
 *    回位，再做任何归档——否则残破态会被 auto 快照归档成最新版本。
 *
 * version 为自然数单调递增；meta.json 缺失/损坏时扫磁盘上已有 v<N>.tar.gz
 * 取 max 归一，并为丢失的条目合成占位记录（penguin「缺失/非法单点归一」+
 * 不覆盖已有历史；磁盘上有包却在产品里看不见=等于不可恢复）。
 *
 * 快照只含白名单声明的编辑面——F4 刻意不含引擎记忆/会话/日志（回滚配置
 * 不该吞掉用户这几天的记忆）。owner 无用户树，F4 语义全程不适用（零影响
 * 铁律）；F6a 的 evolve store 才是 owner 侧的编辑面保护。
 *
 * ⚠️ snapDir 与 root 需在同一文件系统（rename 原子性依赖）；生产两处
 * （用户树内 snapshots/、bridge 仓内 workspace/evolve/snapshots/）均满足。
 */
import { execFile as execFileCb } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const execFile = promisify(execFileCb)

/**
 * F4 白名单：用户树配置面的普通文件（相对用户树根）。
 * `workspace/AGENTS.md` = omp 引擎的人格/方法论托管块（omp-harness.mjs:74），
 * 与 `.grok/AGENTS.md` 分属两个引擎，两个都是 F4 的头号保护对象。
 *
 * ⚠️ `workspace/BEHAVIORAL_RULES.md` 必须留在这里（2026-08-04 生产事故补入）。
 * H-0050 自进化 apply 会改它，并且在成功卡上对用户宣称「快照版本 N」、失败时
 * 走 `restoreSnapshot` 回滚。它此前不在白名单里 ——「打了快照」和「快照里有
 * 你要的文件」是两件事，缺口在成功路径上完全静默，只有真要撤回时才暴露。
 * 改这个数组前先想清楚：谁会拿它做 restore？见 test/config-snapshot.test.mjs
 * 的「白名单必须覆盖所有会被 restore 撤回的文件」断言。
 */
export const SNAPSHOT_FILES = [
  'SOUL.md',
  'workspace/AGENTS.md',
  'workspace/BEHAVIORAL_RULES.md',
  '.grok/AGENTS.md',
  '.grok/config.toml',
  '.omp/h-skills.yml',
  '.kimi-code/AGENTS.md',
]

/** F4 白名单：配置面目录（递归收普通文件；L2 skills 三引擎共用一份）。 */
export const SNAPSHOT_DIRS = ['.grok/skills', '.kimi-code/skills']

/**
 * 白名单条目的**加入时间**。恢复语义是「包里没有 = 那时不存在 = 删掉」，但对
 * 后加入白名单的条目这个推断是错的：比 since 更早的快照里必然没有它，不是因为
 * 用户那时没有，而是因为当时根本没收。照常规语义走会把用户现有的文件删掉。
 *
 * 所以：`快照时间 < since` 时只保留、不删除。等这批老快照轮换完（maxVersions
 * 淘汰），这条特例自然失效，语义回到正常。
 *
 * ⚠️ 往 SNAPSHOT_FILES / SNAPSHOT_DIRS 加条目时**必须同时在这里加一行**，
 * 否则所有存量用户从旧快照恢复都会丢掉这个文件（2026-08-04 加
 * BEHAVIORAL_RULES.md 时发现）。
 */
export const SNAPSHOT_REL_SINCE = Object.freeze({
  'workspace/BEHAVIORAL_RULES.md': '2026-08-04T00:00:00.000Z',
})

/** 该 rel 在这一版快照里的缺席能否被解读成「当时不存在」。 */
export function absenceMeansDeleted(rel, snapshotAt) {
  const since = SNAPSHOT_REL_SINCE[String(rel || '')]
  if (!since) return true
  const at = Date.parse(snapshotAt || '')
  if (!Number.isFinite(at)) return false      // 时间读不出来 → 保守：不删
  return at >= Date.parse(since)
}

/** 单文件上限：配置文件都应远小于此；超限跳过并记 log（防误把大文件卷进包）。 */
export const SNAPSHOT_FILE_MAX = 1024 * 1024

/** 默认配置 = F4 用户树配置面（顶层同名导出全部绑定它）。 */
const DEFAULT_CFG = { files: SNAPSHOT_FILES, dirs: SNAPSHOT_DIRS, snapDirName: 'snapshots' }

/** 同一 root 上的写操作互斥（键=resolve(root)，所有 store 共享一个集合）。 */
const busy = new Set()

function err(code, message) {
  const e = new Error(message)
  e.code = code
  return e
}

/** rel 是否落在白名单内（文件精确命中，或目录前缀命中）。恢复侧复用。 */
export function isAllowedRel(rel, cfg = DEFAULT_CFG) {
  const r = String(rel || '')
  if (!r || r.startsWith('/') || r.split('/').includes('..')) return false
  if (cfg.files.includes(r)) return true
  return cfg.dirs.some((d) => r.startsWith(`${d}/`))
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
 * 收集当前编辑面文件。
 * @returns {Promise<{rels:string[], skipped:string[]}>}
 *   rels=进包的普通文件（排序）；skipped=白名单内但被策略排除的现存条目
 *   （symlink / 超限 / 特殊文件）——恢复时必须原样留住，见 restore。
 */
async function collectWith(root, cfg, { log = () => {} } = {}) {
  const rels = []
  const skipped = []
  const note = (rel, why) => {
    log('snapshot skip', why, rel)
    skipped.push(rel)
  }
  for (const rel of cfg.files) {
    let st
    try {
      st = await fs.lstat(path.join(root, rel))
    } catch {
      continue // 不存在即不收
    }
    if (!st.isFile()) note(rel, st.isSymbolicLink() ? 'symlink' : 'special')
    else if (st.size > SNAPSHOT_FILE_MAX) note(rel, 'oversized')
    else rels.push(rel)
  }
  for (const dir of cfg.dirs) {
    if (!(await exists(path.join(root, dir)))) continue
    const files = await walkFiles(root, dir, note)
    for (const rel of files) {
      const st = await fs.lstat(path.join(root, rel))
      if (st.size > SNAPSHOT_FILE_MAX) note(rel, 'oversized')
      else rels.push(rel)
    }
  }
  // realpath 终检：挡住「路径中间某段是软链，指向 root 外」的情况
  // （lstat 挡不住中间分量；两道互补，见文件头规则 1）
  const realRoot = await fs.realpath(root).catch(() => root)
  const inTree = []
  for (const rel of rels) {
    const real = await fs.realpath(path.join(root, rel)).catch(() => null)
    if (real && (real === realRoot || real.startsWith(realRoot + path.sep))) inTree.push(rel)
    else note(rel, 'outside-tree')
  }
  return { rels: inTree.sort(), skipped: skipped.sort() }
}

export function collectConfigFiles(userRootHost, opts = {}) {
  return collectWith(userRootHost, DEFAULT_CFG, opts)
}

/** 编辑面内容指纹：rel+content 逐项 hash；skipped 的路径名也掺入（内容不读）。 */
export async function contentHash(root, rels, skipped = []) {
  const h = createHash('sha1')
  for (const rel of [...rels].sort()) {
    h.update(rel)
    h.update('\0')
    h.update(await fs.readFile(path.join(root, rel)))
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

/** 快照存放目录：相对 root，或绝对路径（如 evolve 的 EVOLVE_ROOT 场景）。 */
function snapDirOf(root, cfg) {
  return path.isAbsolute(cfg.snapDirName) ? cfg.snapDirName : path.join(root, cfg.snapDirName)
}

function tarPathOf(root, cfg, version) {
  return path.join(snapDirOf(root, cfg), `v${version}.tar.gz`)
}

/**
 * 读 meta 并与磁盘对账：version 取 max（防覆盖历史），meta 里缺失但磁盘上
 * 有包的版本合成占位条目（hash=null 不影响去重判断，最多多打一版）。
 */
async function listWith(root, cfg) {
  const snapDir = snapDirOf(root, cfg)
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
      // 只有**普通文件**才算一版：叫 v2.tar.gz 的目录/软链不是快照，
      // 认了它会让列表出现打不开的"版本"，还会顶掉真实版本号
      // （F6a 补测试时实测：目录占名使版本号平白跳号）。
      const st = await fs.lstat(path.join(snapDir, name)).catch(() => null)
      if (!st?.isFile()) continue
      const v = Number(m[1])
      meta.version = Math.max(meta.version, v)
      if (known.has(v)) continue
      // meta 丢了但包还在：合成条目，让它在产品里可见=可恢复
      meta.snapshots.push({
        v,
        at: new Date(st.mtimeMs).toISOString(),
        trigger: 'recovered',
        files: null,
        bytes: st.size,
        hash: null,
      })
    }
  } catch {
    /* snapshots 目录还不存在 */
  }
  meta.snapshots.sort((a, b) => a.v - b.v)
  return meta
}

export function listSnapshots(userRootHost) {
  return listWith(userRootHost, DEFAULT_CFG)
}

async function writeMeta(root, cfg, meta) {
  const file = path.join(snapDirOf(root, cfg), 'meta.json')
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
async function janitorWith(root, cfg, { log = () => {} } = {}) {
  let restored = 0
  let cleaned = 0
  for (const rel of [...cfg.files, ...cfg.dirs]) {
    const tgt = path.join(root, rel)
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
    for (const name of await fs.readdir(snapDirOf(root, cfg))) {
      if (!name.startsWith('.restore-')) continue
      await fs.rm(path.join(snapDirOf(root, cfg), name), { recursive: true, force: true })
      cleaned += 1
    }
  } catch {
    /* 无 snapshots 目录 */
  }
  if (restored || cleaned) log('snapshot janitor', `restored=${restored}`, `cleaned=${cleaned}`)
  return { restored, cleaned }
}

export function janitorResidue(userRootHost, opts = {}) {
  return janitorWith(userRootHost, DEFAULT_CFG, opts)
}

/**
 * 内容有变才打新快照（同内容不重打包——penguin「同版本不重打包」的内容版）。
 * 同一 root 正在恢复时直接跳过（此刻磁盘上是中间态，归档它没有意义）。
 * @returns {Promise<{version:number, files:number, bytes:number, skipped:string[]}|null>}
 */
async function maybeSnapshotWith(root, cfg, { trigger = 'auto', log = () => {} } = {}) {
  const key = path.resolve(root)
  if (busy.has(key)) {
    log('snapshot skip: root busy', trigger)
    return null
  }
  busy.add(key)
  try {
    await janitorWith(root, cfg, { log })
    return await snapshotUnlocked(root, cfg, { trigger, log })
  } finally {
    busy.delete(key)
  }
}

export function maybeSnapshot(userRootHost, opts = {}) {
  return maybeSnapshotWith(userRootHost, DEFAULT_CFG, opts)
}

/** 打包本体（调用方需已持有 busy 锁并跑过 janitor）。 */
async function snapshotUnlocked(root, cfg, { trigger, log }) {
  const { rels, skipped } = await collectWith(root, cfg, { log })
  if (!rels.length && !skipped.length) return null
  const hash = await contentHash(root, rels, skipped)
  const meta = await listWith(root, cfg)
  const last = meta.snapshots[meta.snapshots.length - 1]
  if (last && last.hash === hash) return null
  if (!rels.length) {
    // 只剩被排除项（全是软链/超限）：没有可打包内容，别造空包
    log('snapshot skip: nothing packable', `skipped=${skipped.length}`)
    return null
  }

  const snapDir = snapDirOf(root, cfg)
  await fs.mkdir(snapDir, { recursive: true })
  const version = meta.version + 1
  const tarFile = tarPathOf(root, cfg, version)
  const tmpTar = `${tarFile}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`
  // 文件列表逐条传给 tar，`--` 终止选项解析（文件名以 - 开头也不会被当参数）；
  // 包里只有已过白名单的普通文件条目，恢复侧因此可以「非普通文件即拒绝」。
  await execFile('tar', ['-czf', tmpTar, '-C', root, '--', ...rels])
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
  await writeMeta(root, cfg, meta)
  log('snapshot made', `v${version}`, trigger, `${rels.length} files`, `${bytes}B`)
  return { version, files: rels.length, bytes, skipped }
}

/** 解包目录全量校验：只允许目录与白名单内普通文件；任何越轨即 throw。 */
async function verifyExtracted(workDir, cfg, relBase = '') {
  const abs = path.join(workDir, relBase)
  const entries = await fs.readdir(abs, { withFileTypes: true })
  for (const ent of entries) {
    const rel = relBase ? `${relBase}/${ent.name}` : ent.name
    if (ent.isSymbolicLink()) throw err('VERIFY', `snapshot rejected: symlink entry ${rel}`)
    if (ent.isDirectory()) {
      await verifyExtracted(workDir, cfg, rel)
    } else if (ent.isFile()) {
      if (!isAllowedRel(rel, cfg))
        throw err('VERIFY', `snapshot rejected: non-allowlisted entry ${rel}`)
    } else {
      throw err('VERIFY', `snapshot rejected: special entry ${rel}`)
    }
  }
}

/**
 * 恢复到版本 v。步骤：
 *  1. janitor 回收崩溃残留 → 给当前编辑面打 pre-restore 快照（打不了就中止）；
 *  2. 解包到 snapDir 内工作目录（与 root 同 FS，保证 rename 原子）+ 白名单全量再验；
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
 *   undoVersion=「恢复前状态存在哪一版」，调用方据此一键撤销本次恢复。
 * @throws {Error & {code:string, rollbackFailed?:Array, preVersion?:number}} code ∈
 *   BUSY/BAD_VERSION/NOT_FOUND/EXTRACT/VERIFY/SWAP；rollbackFailed 非空 =
 *   现场可能半新半旧，调用方必须改口径告警（绝不能宣称「配置未动」）。
 */
async function restoreSnapshotWith(root, cfg, version, { log = () => {} } = {}) {
  const v = Number(version)
  if (!Number.isInteger(v) || v < 1) throw err('BAD_VERSION', `bad snapshot version: ${version}`)
  const key = path.resolve(root)
  if (busy.has(key)) throw err('BUSY', 'another snapshot operation is in progress')
  busy.add(key)
  try {
    return await restoreUnlocked(root, cfg, v, { log })
  } finally {
    busy.delete(key)
  }
}

export function restoreSnapshot(userRootHost, version, opts = {}) {
  return restoreSnapshotWith(userRootHost, DEFAULT_CFG, version, opts)
}

async function restoreUnlocked(root, cfg, v, { log }) {
  const tarFile = tarPathOf(root, cfg, v)
  const tarStat = await fs.lstat(tarFile).catch(() => null)
  if (!tarStat?.isFile()) throw err('NOT_FOUND', `snapshot v${v} not found`)

  await janitorWith(root, cfg, { log })
  const pre = await snapshotUnlocked(root, cfg, { trigger: 'pre-restore', log })
  try {
    return await swapToVersion(root, cfg, v, pre, { log })
  } catch (e) {
    // pre 版本号随错误上抛：swap 失败（尤其回滚也失败）时，调用方要能告诉
    // 用户「原配置备份在 vN」——这是半新半旧现场唯一的自救入口。
    if (pre?.version) e.preVersion = pre.version
    throw e
  }
}

async function swapToVersion(root, cfg, v, pre, { log }) {
  const tarFile = tarPathOf(root, cfg, v)
  // 「撤销点」：恢复前的状态落在哪一版。pre 打了新版就是它；没打说明当前内容
  // 与最新快照一致（同内容不重打包），那一版就是撤销点。少了这个号，用户看到
  // 「未新建备份版本」会以为没得回退（真机 E2E 暴露）。
  const metaNow = await listWith(root, cfg)
  const undoVersion = pre?.version ?? (metaNow.snapshots[metaNow.snapshots.length - 1]?.v ?? null)
  // 目标版本的打包时间：用来判断「包里没有某个 rel」是不是真的等于「当时没有」
  const snapshotAt = metaNow.snapshots.find((s) => Number(s.v) === Number(v))?.at || ''
  // 当前被排除的条目（恢复后要原样留住的那些）
  const { skipped } = await collectWith(root, cfg, { log: () => {} })
  const skipSet = new Set(skipped)

  const stamp = `${process.pid}-${randomUUID().slice(0, 8)}`
  const workDir = path.join(snapDirOf(root, cfg), `.restore-${stamp}`)
  await fs.mkdir(workDir, { recursive: true })
  try {
    try {
      await execFile('tar', ['-xzf', tarFile, '-C', workDir])
    } catch (e) {
      throw err('EXTRACT', `extract failed: ${String(e?.message || e).slice(0, 200)}`)
    }
    await verifyExtracted(workDir, cfg)

    // swap 单元：白名单文件逐个 + 白名单目录整个
    const units = [...cfg.files, ...cfg.dirs]
    const undo = [] // 逆序回滚记录
    const oldByRel = new Map()
    const restored = []
    const removed = []
    const kept = []
    try {
      for (const rel of units) {
        const src = path.join(workDir, rel)
        const tgt = path.join(root, rel)
        const srcHas = await exists(src)
        const tgtHas = await exists(tgt)
        if (!srcHas && !tgtHas) continue
        // 单文件被打包策略排除（软链/超限）：包里必然没有它，别删——原样留着
        if (!srcHas && skipSet.has(rel)) {
          kept.push(rel)
          continue
        }
        // 这一版快照打包时该 rel 还没进白名单：缺席不代表「当时不存在」，
        // 删了就是拿旧快照抹掉用户的现有配置。同样只保留。
        if (!srcHas && !absenceMeansDeleted(rel, snapshotAt)) {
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
    for (const dir of cfg.dirs) {
      const old = oldByRel.get(dir)
      if (!old) continue
      for (const rel of skipSet) {
        if (!rel.startsWith(`${dir}/`)) continue
        const fromAbs = path.join(old, rel.slice(dir.length + 1))
        const to = path.join(root, rel)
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
    // 白名单目录保底存在（引擎期望目录在）
    for (const dir of cfg.dirs) {
      await fs.mkdir(path.join(root, dir), { recursive: true })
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

/**
 * F6a：把 root/白名单/存放目录参数化的快照仓工厂。
 *
 * @param {object} spec
 * @param {string} spec.rootHost 编辑面根（白名单相对它解析；须与 snapDir 同 FS）
 * @param {string[]} spec.files 白名单普通文件（相对 rootHost）
 * @param {string[]} [spec.dirs] 白名单目录（递归收普通文件）
 * @param {string} [spec.snapDirName] 快照存放目录：相对 rootHost 或绝对路径
 *   （默认 'snapshots'；evolve 用 `<evolveRoot>/snapshots` 绝对路径）
 */
export function createSnapshotStore({ rootHost, files, dirs = [], snapDirName = 'snapshots' }) {
  if (!rootHost || !Array.isArray(files) || !files.length) {
    throw new Error('createSnapshotStore: rootHost and non-empty files are required')
  }
  const root = path.resolve(rootHost)
  const cfg = { files: [...new Set(files)], dirs: [...new Set(dirs)], snapDirName }
  return {
    collectConfigFiles: (opts = {}) => collectWith(root, cfg, opts),
    contentHash: (rels, skipped) => contentHash(root, rels, skipped),
    listSnapshots: () => listWith(root, cfg),
    maybeSnapshot: (opts = {}) => maybeSnapshotWith(root, cfg, opts),
    restoreSnapshot: (version, opts = {}) => restoreSnapshotWith(root, cfg, version, opts),
    janitorResidue: (opts = {}) => janitorWith(root, cfg, opts),
    isAllowedRel: (rel) => isAllowedRel(rel, cfg),
  }
}
