#!/usr/bin/env node
/**
 * Apply a pending proposal with lineage backup (Hermes: never silent overwrite).
 *
 * F6a（2026-07-27，penguin 三角色模型落地第一步）在原有 lineage/.bak 单文件
 * 备份之上加三件：
 *  1. **pre-apply 快照**：改动前对整个 evolve 编辑面（3 角色 PROMPT + seed
 *     镜像 + BEHAVIORAL_RULES）打版本化快照（复用 F4 config-snapshot 的
 *     createSnapshotStore——同一套原子/安全逻辑，两套白名单）。
 *  2. **两道闸不过自动回滚**：结构闸 `eval-skills`（静态 lint）+ 效果闸
 *     `eval-bench`（F6b，真跑引擎按 rubric 打分，低于基线即退步）。原来
 *     eval 失败只打一行"consider lineage rollback"然后照常 exit 0
 *     （fail-soft）——补丁留在 PROMPT 里没人管。
 *     ⚠️ 效果闸 exit 2（评估无效/基础设施故障）**不触发回滚**。
 *     现在默认恢复到 pre-apply 快照、提案改回 pending、applied 记录标
 *     .rolledback，exit 1。`--no-rollback` 保留旧 fail-soft 行为（逃生舱：
 *     eval-skills 因环境问题误报时不至于阻塞一切 apply）。
 *  3. **内容去重双闸**：①applied 记录里的 contentHash；②活体校验——补丁
 *     正文是否已在目标 PROMPT 中。只有 ① 不够：生产上 07-21~27 的历史记录
 *     都是旧版写的、没有 hash 行，实测 leader 已叠 4 遍、pm 3 遍、ai 6 遍
 *     同款 checklist（ai 双份是因 seed 与主文件同路径、旧版无守卫）。
 *     `--allow-duplicate` 可强推。
 *
 * Modes:
 *   --file proposals/xxx.md --yes [--no-rollback] [--strict-eval]
 *   --append-rule --role leader --text "..."   quick rule append
 */
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { evolveRoot } from '../../lib/evolve-log.mjs'
import { createSnapshotStore } from '../../lib/config-snapshot.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// EVOLVE_APPLY_ROOT 仅供测试搭临时编辑面；生产恒为仓根
const ROOT = process.env.EVOLVE_APPLY_ROOT
  ? path.resolve(process.env.EVOLVE_APPLY_ROOT)
  : path.resolve(__dirname, '../..')

/** 合法角色集合：role 来自 LLM 生成提案的 frontmatter（可控输入），必须白名单。 */
const ROLES = ['leader', 'pm', 'ai']

/**
 * evolve 编辑面白名单**由写入面逻辑推导**（对 ROLES 枚举 promptPath/rulesPath/
 * seed 去重）——「编辑面全集=白名单全集」由构造保证，不靠人工同步（F4 漏
 * workspace/AGENTS.md、首版 F6a 白名单没跟住 seed 的教训）。
 */
function editSurfaceFiles() {
  const set = new Set()
  for (const role of ROLES) {
    set.add(path.relative(ROOT, promptPath(role)))
    set.add(path.relative(ROOT, rulesPath(role)))
    set.add(path.join('prompts', role, 'PROMPT.md'))
  }
  return [...set]
}

/**
 * 快照钉死在编辑面同根（不走 evolveRoot：EVOLVE_ROOT 可指向别的挂载点，
 * 跨 FS 会让恢复的 rename 原子性 EXDEV 破裂——快照是编辑面的保护设施，
 * 必须与编辑面同盘）。
 */
const SNAP_DIR = path.join(ROOT, 'workspace', 'evolve', 'snapshots')
const snapStore = createSnapshotStore({
  rootHost: ROOT,
  files: editSurfaceFiles(),
  snapDirName: SNAP_DIR,
})

/**
 * 跨进程互斥（对抗 review 抓出：busy Set 只护单进程，而本脚本每次 spawn
 * 都是新进程）。锁覆盖 apply **全程**（去重→快照→append→eval→回滚→记账），
 * 不能只包快照操作——否则 quickRule 能插进 apply 的两个受锁操作之间，规则
 * 会被随后的回滚抹掉。陈旧锁：持锁 pid 已死或超 10 分钟即抢占。
 */
const LOCK_FILE = path.join(SNAP_DIR, '.apply-lock')
let lockHeld = false
let lockHeartbeat = null
/** 心跳周期；陈旧判据 = 超过 3 个周期没续期（进程卡死） */
const LOCK_BEAT_MS = 60_000
const LOCK_STALE_MS = LOCK_BEAT_MS * 3
// 本脚本有十余处 process.exit（各失败分支），它们会跳过 main 的 finally；
// 逐个改调用点必然漏一个 → 统一挂 exit hook 同步释放（只删自己持有的锁）。
process.on('exit', () => {
  if (lockHeartbeat) clearInterval(lockHeartbeat)
  if (!lockHeld) return
  try {
    const raw = JSON.parse(fsSync.readFileSync(LOCK_FILE, 'utf8'))
    if (raw.pid !== process.pid) return // 已被抢占：不是我的锁，别删
    fsSync.rmSync(LOCK_FILE, { force: true })
  } catch {
    /* 退出路径上尽力而为 */
  }
})

async function acquireLock() {
  await fs.mkdir(SNAP_DIR, { recursive: true })
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fh = await fs.open(LOCK_FILE, 'wx')
      await fh.writeFile(`${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`)
      await fh.close()
      lockHeld = true
      // F6b 起 apply 全程含引擎调用（分钟级），必须续期——否则自己还在跑
      // 就被后来者按「陈旧」抢走锁，两个 apply 并发改编辑面
      lockHeartbeat = setInterval(() => {
        const tmp = `${LOCK_FILE}.beat.${process.pid}`
        try {
          fsSync.writeFileSync(tmp, `${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`)
          fsSync.renameSync(tmp, LOCK_FILE)
        } catch {
          /* 续期失败下轮再试 */
        }
      }, LOCK_BEAT_MS)
      lockHeartbeat.unref?.()
      return true
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      try {
        const raw = JSON.parse(await fs.readFile(LOCK_FILE, 'utf8'))
        const alive = (() => {
          try {
            process.kill(raw.pid, 0)
            return true
          } catch {
            return false
          }
        })()
        // 只有「进程已死」或「心跳陈旧（卡死）」才允许抢占。
        // 原判据 `alive && age < 600s` 会把一个还在跑长任务的活进程踢掉。
        if (alive && Date.now() - raw.at < LOCK_STALE_MS) return false
        console.error(
          `抢占锁：pid=${raw.pid} alive=${alive} age=${Math.round((Date.now() - raw.at) / 1000)}s`,
        )
      } catch {
        /* 锁文件损坏：按陈旧处理 */
      }
      await fs.rm(LOCK_FILE, { force: true })
    }
  }
  return false
}
/** 锁文件当前是否仍属于本进程（破坏性动作前的归属复核）。 */
async function stillHoldLock() {
  if (!lockHeld) return false
  try {
    const raw = JSON.parse(await fs.readFile(LOCK_FILE, 'utf8'))
    return raw.pid === process.pid
  } catch {
    return false
  }
}

async function releaseLock() {
  if (lockHeartbeat) {
    clearInterval(lockHeartbeat)
    lockHeartbeat = null
  }
  if (!lockHeld) return
  lockHeld = false
  // 只删自己的锁：被抢占后锁文件已属于别人，删了会放两个进程同时进来
  try {
    const raw = JSON.parse(await fs.readFile(LOCK_FILE, 'utf8'))
    if (raw.pid !== process.pid) return
  } catch {
    return
  }
  await fs.rm(LOCK_FILE, { force: true }).catch(() => {})
}


function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`)
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]
  return def
}
function has(flag) {
  return process.argv.includes(`--${flag}`)
}

function promptPath(role) {
  if (role === 'leader') return path.join(ROOT, 'workspace', 'leader', 'PROMPT.md')
  if (role === 'pm') return path.join(ROOT, 'workspace', 'PROMPT.md')
  return path.join(ROOT, 'prompts', 'ai', 'PROMPT.md')
}

function rulesPath(role) {
  if (role === 'leader') {
    return path.join(ROOT, 'workspace', 'leader', 'BEHAVIORAL_RULES.md')
  }
  return path.join(ROOT, 'workspace', 'BEHAVIORAL_RULES.md')
}

async function backup(filePath) {
  const lineage = path.join(evolveRoot(ROOT), 'lineage')
  await fs.mkdir(lineage, { recursive: true })
  let text = ''
  try {
    text = await fs.readFile(filePath, 'utf8')
  } catch {
    text = ''
  }
  const base = path.basename(filePath).replace(/[^\w.-]+/g, '_')
  const dest = path.join(lineage, `${base}.${Date.now()}.bak`)
  await fs.writeFile(dest, text, 'utf8')
  return dest
}

async function appendFile(filePath, block) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  let prev = ''
  try {
    prev = await fs.readFile(filePath, 'utf8')
  } catch {
    prev = ''
  }
  const bak = await backup(filePath)
  const next = `${prev.trimEnd()}\n\n${block.trim()}\n`
  await fs.writeFile(filePath, next, 'utf8')
  return { bak, filePath }
}

/** 提取提案要追加的补丁正文（LLM 草案增量段优先，否则固定 checklist）。 */
function extractAddition(text, file) {
  let addition = ''
  const llm = text.split('## LLM 草案增量')[1]
  if (llm) {
    addition = llm.split('## ')[0].trim()
  }
  if (!addition || addition.includes('_跳过')) {
    addition = [
      `## 进化补丁 ${new Date().toISOString().slice(0, 10)}`,
      '',
      '- 交付前列出证据路径/id',
      '- 同一失败连续 2 次必须换策略或熔断',
      `- 来源提案：\`${path.relative(ROOT, file)}\``,
    ].join('\n')
  }
  return addition
}

/**
 * 去重指纹：role + 补丁正文中「非日期依赖」的部分。固定 checklist 每天日期
 * 不同但内容相同——把日期行与来源提案行归一掉，否则同款补丁换天就绕过去重。
 */
function normalizeAddition(addition) {
  return addition
    .replace(/^## 进化补丁 \d{4}-\d{2}-\d{2}$/m, '## 进化补丁')
    .replace(/^- 来源提案：.*$/m, '')
    .trim()
}

function additionFingerprint(key, addition) {
  return createHash('sha1').update(`${key}\n${normalizeAddition(addition)}`).digest('hex')
}

/**
 * 活体校验：补丁的实质内容行是否**已经在目标文件里**。
 *
 * 为什么 hash 记账不够：hash 只认 applied/ 里带 contentHash 的记录，而生产
 * 上 2026-07-21~27 的历史记录都是旧版写的（没有该行）——单靠 hash，同一条
 * 补丁下次还会叠进去。实测 2026-07-27 川哥点「应用提案」后：leader 已叠 4
 * 遍、pm 3 遍、ai 6 遍同款 checklist。
 *
 * 判据：归一化后的**每一条实质行**都能在目标文件中找到 = 已存在。宁可偶尔
 * 误判重复（后果：提案没应用，可 --allow-duplicate 强推）也不再放行叠加
 * （后果：PROMPT 单调膨胀且不可逆）。
 */
async function additionAlreadyPresent(targetFile, addition) {
  let body
  try {
    body = await fs.readFile(targetFile, 'utf8')
  } catch {
    return false
  }
  const lines = normalizeAddition(addition)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('## '))
  if (!lines.length) return false
  return lines.every((l) => body.includes(l))
}

/** 扫 applied/ 记录里的 contentHash 行（历史记录没有该行=不参与判定）。 */
async function findAppliedByHash(hash) {
  const appliedDir = path.join(evolveRoot(ROOT), 'applied')
  let names = []
  try {
    names = await fs.readdir(appliedDir)
  } catch {
    return null
  }
  for (const name of names) {
    // 只有**确认回滚成功**的记录（.rolledback.md）才退出去重判定；
    // 回滚失败的记录保持原名继续拦截（补丁还在编辑面里，不能放行二次 apply）
    if (!name.endsWith('.md') || name.includes('.rolledback')) continue
    const text = await fs.readFile(path.join(appliedDir, name), 'utf8').catch(() => '')
    if (text.includes(`- contentHash: ${hash}`)) return name
  }
  return null
}

async function applyProposalFile(file, yes) {
  if (!yes) {
    console.log(JSON.stringify({ ok: false, error: 'need --yes to apply', file }))
    process.exit(2)
  }
  const text = await fs.readFile(file, 'utf8')
  const roleM = text.match(/^role:\s*(\w+)/m)
  const role = roleM?.[1] || arg('role', 'leader')
  // role 是 LLM 生成的 frontmatter（可控输入）：非白名单一律拒绝，不静默
  // 归一到 ai——归一会让笔误提案落错载体且绕过按 role 算的去重键。
  if (!ROLES.includes(role)) {
    console.log(JSON.stringify({ ok: false, error: 'unknown_role', role, allowed: ROLES }, null, 2))
    process.exit(2)
  }
  const addition = extractAddition(text, file)

  // F6a-3：内容去重双闸。键按**目标文件**而非 role 算——两个 role 若写同一个
  // 文件（历史上未知 role 会折叠到 prompts/ai），按 role 算就绕过去重了。
  const contentHash = additionFingerprint(path.relative(ROOT, promptPath(role)), addition)
  const dupeByHash = await findAppliedByHash(contentHash)
  // 活体闸：直接看目标文件里在不在（覆盖旧版写的、没有 hash 行的历史记录）
  const dupeLive = dupeByHash
    ? null
    : (await additionAlreadyPresent(promptPath(role), addition))
      ? 'target-file'
      : null
  const dupe = dupeByHash || dupeLive
  if (dupe && has('allow-duplicate')) {
    console.error('duplicate detected but --allow-duplicate given, proceeding:', dupe)
  } else if (dupe) {
    // 标终态 duplicate（不冒充 applied）：否则这份提案 status 还是 pending，
    // 会永远占住 bridge「最近 3 份待应用」的窗口，把真正待办的挤出去。
    const markErr = await fs
      .writeFile(file, text.replace(/status:\s*pending/, 'status: duplicate'), 'utf8')
      .then(() => null)
      .catch((e) => String(e?.message || e).slice(0, 120))
    console.log(
      JSON.stringify(
        {
          ok: false,
          error: 'duplicate_content',
          markedAs: markErr ? null : 'duplicate',
          markError: markErr,
          role,
          contentHash,
          detectedBy: dupeByHash ? 'applied-record' : 'target-file',
          appliedAs: dupeByHash || null,
          target: path.relative(ROOT, promptPath(role)),
          hint: dupeByHash
            ? '同内容补丁已应用过'
            : '补丁正文已在目标 PROMPT 中（含旧版应用的历史补丁）；确需重复请加 --allow-duplicate',
          file: path.relative(ROOT, file),
        },
        null,
        2,
      ),
    )
    process.exit(2)
  }

  // F6a-1：pre-apply 快照（整个编辑面）。baseline=eval 失败时的回滚目标。
  //
  // maybeSnapshot 返回 null 有三种来源，只有「同内容不重复打包」那种能安全
  // 复用上一版号；抛错/root busy/无可打包内容时若也拿最新版当 baseline，
  // 回滚会把运维手改的内容或上一轮 --no-rollback 留下的补丁一并抹掉，却宣称
  // 「已回滚到 apply 前状态」（吞错红线变体）。所以 null 时必须 hash 对账。
  let snapFailed = false
  const pre = await snapStore.maybeSnapshot({ trigger: 'pre-apply' }).catch((e) => {
    console.error('pre-apply snapshot fail', String(e?.message || e).slice(0, 160))
    snapFailed = true
    return null
  })
  let baseline = pre?.version ?? 0
  if (!pre && !snapFailed) {
    // 对账：当前编辑面 hash 必须与最新快照记录的 hash 相等，才敢拿它当回滚点
    const meta = await snapStore.listSnapshots()
    const last = meta.snapshots[meta.snapshots.length - 1]
    const { rels, skipped } = await snapStore.collectConfigFiles()
    const nowHash = await snapStore.contentHash(rels, skipped)
    if (last?.hash && last.hash === nowHash) baseline = last.v
    else snapFailed = true // hash 不符 / 只有 recovered 占位条目 → 无可信 baseline
  }
  const canRollback = !snapFailed && baseline >= 1
  if (!canRollback && !has('no-rollback')) {
    // 动编辑面之前就停：没有可信回滚点时 apply 等于无安全网操作
    console.log(
      JSON.stringify(
        {
          ok: false,
          error: 'no_trusted_baseline',
          hint: '快照失败或编辑面与最新快照不一致；先跑一次快照或用 --no-rollback 明确放弃回滚',
          snapFailed,
          baseline,
        },
        null,
        2,
      ),
    )
    process.exit(1)
  }

  const pPath = promptPath(role)
  const r1 = await appendFile(pPath, addition)
  // mirror seed prompts/（role='ai' 时 seed 与主 PROMPT 是同一文件，
  // 不加守卫会把同一补丁在同一文件里追加两遍）
  const seed = path.join(ROOT, 'prompts', role, 'PROMPT.md')
  if (path.resolve(seed) !== path.resolve(r1.filePath)) {
    try {
      await fs.access(seed)
      await appendFile(seed, addition)
    } catch {
      /* optional */
    }
  }
  const appliedDir = path.join(evolveRoot(ROOT), 'applied')
  await fs.mkdir(appliedDir, { recursive: true })
  const stamp = `${path.basename(file)}.applied.${Date.now()}.md`
  const appliedPath = path.join(appliedDir, stamp)
  await fs.writeFile(
    appliedPath,
    `# Applied\n\n- at: ${new Date().toISOString()}\n- role: ${role}\n- contentHash: ${contentHash}\n- prompt: ${r1.filePath}\n- bak: ${r1.bak}\n- snapshotBaseline: v${baseline}\n\n---\n\n${text}`,
    'utf8',
  )
  // mark proposal
  await fs.writeFile(
    file,
    text.replace(/status:\s*pending/, 'status: applied'),
    'utf8',
  )
  // P0: regression eval after apply（结构闸：文件在不在、含不含关键词）
  const ev = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts/evolve/eval-skills.mjs')],
    { cwd: ROOT, encoding: 'utf8' },
  )
  let evalReport = null
  try {
    evalReport = JSON.parse(ev.stdout || '{}')
  } catch {
    evalReport = { raw: (ev.stdout || '').slice(0, 500), status: ev.status }
  }

  // F6b 效果闸（结构闸过了才跑——结构都坏了没必要花钱跑引擎）。
  // 三态：pass / regressed / invalid。**invalid 绝不触发回滚**——那是基础
  // 设施故障（引擎超时、网络抖动），把它当"效果变差"会回滚掉好补丁。
  let benchReport = null
  let benchRegressed = false
  const benchEnabled = process.env.EVOLVE_BENCH !== '0' && !has('no-bench')
  if (ev.status === 0 && benchEnabled) {
    // 必须给上限：效果闸含引擎调用，卡住会把 apply（连同锁）拖到天荒地老
    const benchTimeoutMs = Math.max(
      300_000,
      Math.min(1_800_000, Number(process.env.EVOLVE_BENCH_TIMEOUT_MS) || 900_000),
    )
    const bench = spawnSync(
      process.execPath,
      [path.join(ROOT, 'scripts/evolve/eval-bench.mjs'), '--gate', '--record', '--quiet'],
      { cwd: ROOT, encoding: 'utf8', env: process.env, timeout: benchTimeoutMs },
    )
    try {
      benchReport = JSON.parse(bench.stdout || '{}')
    } catch {
      benchReport = { raw: (bench.stdout || '').slice(0, 300), status: bench.status }
    }
    // exit 1 = 分数低于基线（真效果退步）；exit 2 = 评估无效（不判退步）。
    // ⚠️ 光看 exit code 不够：脚本本身起不来（模块缺失/语法错）时 node 也退
    // 1，会把基础设施故障误判成效果退步而触发回滚——必须同时确认输出里带
    // 了 gate:'regressed' 这个**评估器自己下的结论**（自测实锤，见测试
    // 「脚本无法启动时不得判退步」）。
    // 被 timeout 杀掉 = 基础设施故障（spawnSync 会给 signal/error），
    // 绝不能落进 benchRegressed
    const killedByTimeout = Boolean(bench.error) || bench.signal === 'SIGTERM'
    benchRegressed = !killedByTimeout && bench.status === 1 && benchReport?.gate === 'regressed'
    if (killedByTimeout) {
      console.error('bench 超时被杀，按无效处理不回滚:', String(bench.error?.code || bench.signal))
      benchReport = { ...(benchReport || {}), invalid: true, error: 'bench_timeout' }
    }
    if (!killedByTimeout && bench.status === 1 && !benchRegressed) {
      console.error(
        'bench exit 1 但没给出 regressed 结论（多半是脚本没起来），按无效处理不回滚:',
        String(bench.stderr || bench.stdout || '').slice(0, 200),
      )
    }
    if (bench.status === 2) {
      console.error('bench invalid（基础设施故障，不作为回滚依据）:', JSON.stringify(benchReport?.failures || benchReport).slice(0, 200))
    }
  }

  // 效果闸的最终标签（disabled/pass/noisy/regressed/invalid…）——放进回执顶层，
  // 否则 bench 静默停跑时卡片上只看到 ok:true，没人知道这次没过闸
  const effectGate = !benchEnabled ? 'disabled' : benchReport?.gate || (benchReport?.invalid ? 'invalid' : 'invalid')

  if (ev.status !== 0 || benchRegressed) {
    // F6a-2：eval 不过 → 自动回滚到 pre-apply 快照（--no-rollback 走旧 fail-soft）
    if (has('no-rollback')) {
      console.error(
        `${ev.status !== 0 ? 'eval-skills' : 'benchmark'} FAILED after apply — rollback DISABLED by flag; lineage bak:`,
        r1.bak,
      )
      if (has('strict-eval')) process.exit(1)
    } else {
      // 锁可能在长时间 bench 期间被抢占（心跳失败/进程被 STOP）。此时编辑面
      // 可能已含他人改动，restore 会把别人的补丁一起抹掉——宁可留补丁交人工
      if (!(await stillHoldLock())) {
        console.log(
          JSON.stringify(
            {
              ok: false,
              error: 'lock_lost_rollback_skipped',
              patchStillApplied: true,
              baseline: `v${baseline}`,
              lineageBak: r1.bak,
              hint: '本轮锁已被抢占，编辑面可能含其它进程改动；未执行回滚，请人工核对',
            },
            null,
            2,
          ),
        )
        process.exit(1)
      }
      let rb = null
      let rbErr = null
      try {
        rb = await snapStore.restoreSnapshot(baseline)
      } catch (e) {
        rbErr = e
      }

      if (rbErr) {
        // ⚠️ 回滚失败：补丁**仍在编辑面里**。此时绝不能撤销记账——
        // 撤了（提案回 pending + 记录标 .rolledback）就等于对下游宣称
        // 「已回滚」：去重凭据被解除，重跑同提案会在没被回滚的 PROMPT 上
        // 二次追加，正是 F6a 要防的 2026-07-21/22 双叠事故经回滚失败复活。
        // 诚实的磁盘态 = 提案保持 applied、记录保持原名（去重继续 fail-closed），
        // 只加一个审计标记文件说明「这次回滚没成功，需人工处置」。
        const marker = `${appliedPath}.rollback-failed.txt`
        const markerErr = await fs
          .writeFile(
            marker,
            [
              `rollbackFailedAt: ${new Date().toISOString()}`,
              `targetVersion: v${baseline}`,
              `error: ${String(rbErr?.message || rbErr).slice(0, 300)}`,
              `lineageBak: ${r1.bak}`,
              '',
              '补丁仍在编辑面中。人工处置：用 lineageBak 或快照恢复 PROMPT 后，',
              '再删除对应 applied 记录以解除内容去重，方可重试该提案。',
            ].join('\n'),
            'utf8',
          )
          .then(() => null)
          .catch((e) => String(e?.message || e).slice(0, 120))
        console.log(
          JSON.stringify(
            {
              ok: false,
              error: 'eval_failed_rollback_failed',
              patchStillApplied: true,
              rollbackError: String(rbErr?.message || rbErr).slice(0, 200),
              rollbackFailed: rbErr?.rollbackFailed || null,
              preVersion: rbErr?.preVersion ?? null,
              proposalStatus: 'applied',
              appliedRecord: path.basename(appliedPath),
              dedupStillActive: true,
              lineageBak: r1.bak,
              markerWriteError: markerErr,
              eval: { status: ev.status, failedRequired: evalReport.failedRequired },
            },
            null,
            2,
          ),
        )
        process.exit(1)
      }

      // 回滚成功 → 才撤记账（提案回 pending、applied 记录标 .rolledback）。
      // 这两处不在快照白名单（审计面不是编辑面，restore 不覆盖），且它们正是
      // 下游判定的回执：失败必须进 stdout，绝不 .catch(()=>{}) 吞掉。
      const accountingFailed = []
      try {
        await fs.writeFile(file, text.replace(/status:\s*applied/, 'status: pending'), 'utf8')
      } catch (e) {
        accountingFailed.push({ step: 'proposal_to_pending', error: String(e?.message || e).slice(0, 160) })
      }
      try {
        await fs.rename(appliedPath, appliedPath.replace(/\.md$/, '.rolledback.md'))
      } catch (e) {
        accountingFailed.push({ step: 'mark_rolledback', error: String(e?.message || e).slice(0, 160) })
      }
      console.log(
        JSON.stringify(
          {
            ok: false,
            error: accountingFailed.length ? 'eval_failed_rolled_back_partial' : 'eval_failed_rolled_back',
            gate: ev.status !== 0 ? 'structure' : 'effect',
            effectGate,
            rolledBackTo: `v${baseline}`,
            restored: rb.restored.length,
            undoVersion: rb.undoVersion ?? null,
            ...(accountingFailed.length
              ? {
                  accountingFailed,
                  hint: '编辑面已回滚，但记账未完全撤销：请手工对齐提案 status 与 applied 记录',
                }
              : {}),
            eval: {
              status: ev.status,
              passed: evalReport.passed,
              total: evalReport.total,
              failedRequired: evalReport.failedRequired,
            },
            bench: benchReport
              ? { gate: benchReport.gate, total: benchReport.total, baseline: benchReport.baseline?.total ?? null, delta: benchReport.delta }
              : null,
          },
          null,
          2,
        ),
      )
      process.exit(1)
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        role,
        prompt: r1.filePath,
        bak: r1.bak,
        applied: stamp,
        contentHash,
        snapshotBaseline: `v${baseline}`,
        eval: {
          status: ev.status,
          passed: evalReport.passed,
          total: evalReport.total,
          failedRequired: evalReport.failedRequired,
        },
        effectGate,
        ...(effectGate === 'invalid'
          ? { effectGateWarning: benchReport?.error || benchReport?.failures?.[0]?.failure || 'bench_no_verdict' }
          : {}),
        bench: benchReport
          ? {
              gate: benchReport.gate ?? null,
              invalid: benchReport.invalid ?? null,
              // invalid 时把 total 显示成 null——0 分与 ok:true 并排会被误读成「跑了且很差」
              total: benchReport.invalid ? null : benchReport.total,
              maxTotal: benchReport.maxTotal,
              baseline: benchReport.baseline?.total ?? null,
              delta: benchReport.delta,
            }
          : benchEnabled
            ? null
            : 'disabled',
      },
      null,
      2,
    ),
  )
}

async function quickRule() {
  const role = arg('role', 'leader')
  const text = arg('text', '')
  if (!text) {
    console.error('need --text')
    process.exit(1)
  }
  const id = arg('id', `R${Date.now().toString().slice(-4)}`)
  const block = [
    `### ${id} — ${text.slice(0, 60)}`,
    `- **Added:** ${new Date().toISOString().slice(0, 10)}`,
    `- **Source:** evolve-apply`,
    `- **Scope:** ${role}`,
    `- **Constraint:** ${text}`,
    `- **Checklist:** auto`,
  ].join('\n')
  if (!has('yes')) {
    console.log(JSON.stringify({ ok: false, error: 'need --yes', preview: block }))
    process.exit(2)
  }
  // 规则追加同享 pre-apply 快照安全网（无 eval 环节，仅留可回退版本）
  await snapStore.maybeSnapshot({ trigger: 'pre-apply' }).catch(() => null)
  const r = await appendFile(rulesPath(role), block)
  console.log(JSON.stringify({ ok: true, ...r }, null, 2))
}

async function main() {
  const file = arg('file', '')
  if (!has('append-rule') && !file) {
    console.error('Usage: apply.mjs --file workspace/evolve/proposals/xxx.md --yes')
    process.exit(1)
  }
  // 锁必须持有 apply 全程（去重→快照→append→eval→回滚→记账）。只锁快照操作
  // 挡不住 quickRule 插进两次受锁操作之间——它追加的规则会被随后的回滚抹掉。
  if (!(await acquireLock())) {
    console.log(
      JSON.stringify({ ok: false, error: 'busy', hint: '另一个 evolve apply 正在运行' }, null, 2),
    )
    process.exit(2)
  }
  try {
    if (has('append-rule')) return await quickRule()
    const abs = path.isAbsolute(file) ? file : path.join(ROOT, file)
    await applyProposalFile(abs, has('yes'))
  } finally {
    await releaseLock()
  }
}

main().catch(async (e) => {
  // 结构化输出而非裸 console.error：bridge 只读 stdout 前 400 字进飞书卡片，
  // 异常走 stderr 会让卡片上「FAIL」后面空空如也，运维无从下手
  // （对抗 review 补测试时实测：取锁 EACCES 时 stdout 为空）。
  console.log(
    JSON.stringify(
      { ok: false, error: 'unhandled', message: String(e?.message || e).slice(0, 300), code: e?.code || null },
      null,
      2,
    ),
  )
  console.error(e)
  await releaseLock()
  process.exit(1)
})
