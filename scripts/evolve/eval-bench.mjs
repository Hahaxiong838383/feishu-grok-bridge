#!/usr/bin/env node
/**
 * F6b · 真跑评估 CLI（effect gate）。
 *
 * 与 `eval-skills.mjs` 分工：那个是**结构闸**（文件在不在、含不含关键词，
 * 静态无网络）；这个是**效果闸**（真拉起引擎答题、按私有 rubric 打分）。
 * 两个都要过 —— 结构没坏不代表效果没退步，反之亦然。
 *
 * 用法：
 *   node scripts/evolve/eval-bench.mjs                 # 跑默认 benchmark，只报分
 *   node scripts/evolve/eval-bench.mjs --gate          # 与基线比：不高于基线 exit 1
 *   node scripts/evolve/eval-bench.mjs --record        # 分数写入 scoreboard
 *   node scripts/evolve/eval-bench.mjs --bench <id> --runs 1
 *
 * 退出码：0=通过（或仅报分/噪声）；1=效果闸未过（**且经复测确认**）；
 * 2=评估无效（基础设施故障或 rubric 泄漏，**不可当作效果变差**）。
 *
 * benchmark 资产默认在 `~/.h-evolve/`（仓外，见 BENCH_HOME 注释）。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAgentRules } from '../../lib/grok-session.mjs'
import { cwdForRole } from '../../lib/role-identity.mjs'
import { evolveRoot } from '../../lib/evolve-log.mjs'
import { runBenchmark, appendScoreboard, lastBaseline } from '../../lib/benchmark.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = process.env.EVOLVE_APPLY_ROOT
  ? path.resolve(process.env.EVOLVE_APPLY_ROOT)
  : path.resolve(__dirname, '../..')

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def
}
const has = (f) => process.argv.includes(`--${f}`)

/**
 * benchmark 资产**默认放在 bridge 仓外**（`~/.h-evolve/`）。
 *
 * 与 F6a 快照的取舍刚好相反：快照必须与编辑面同盘（rename 原子性），而
 * benchmark 是只读考卷——放进仓里就落在引擎 Read 权限可达面内，题面、评分
 * 标准、要打败的历史分数全部暴露给被测（leader PROMPT 正文还正好写着
 * 「进化记录见 workspace/evolve/」，模型顺着读过去完全合理）。
 * 用 EVOLVE_BENCH_HOME 可改；runBenchmark 入口有 realpath 级硬校验兜底。
 */
const BENCH_HOME =
  process.env.EVOLVE_BENCH_HOME || path.join(process.env.HOME || '/root', '.h-evolve')
const benchId = arg('bench', process.env.EVOLVE_BENCH_ID || 'leader-core')
const benchDir = path.join(BENCH_HOME, 'benchmarks', benchId)
const scoreboard = path.join(BENCH_HOME, 'scoreboard.jsonl')
const log = has('quiet') ? () => {} : (...a) => console.error('[bench]', ...a)

async function main() {
  let bench
  try {
    bench = JSON.parse(await fs.readFile(path.join(benchDir, 'bench.json'), 'utf8'))
  } catch (e) {
    console.log(
      JSON.stringify({ ok: false, invalid: true, error: 'bench_not_found', benchId, detail: String(e?.message || e).slice(0, 160) }, null, 2),
    )
    process.exit(2)
  }
  const role = bench.role || 'leader'
  const cwd = cwdForRole(role, { root: ROOT, defaultCwd: path.join(ROOT, 'workspace') })
  // 与生产同源：同一个 buildAgentRules，所以测到的就是线上那份角色 PROMPT
  const rules = await buildAgentRules({ cwd, role, bridgeRoot: ROOT })
  const bin = process.env.GROK_BIN || path.join(process.env.HOME || '', '.grok/bin/grok')

  log(`bench=${benchId} role=${role} runs=${arg('runs', bench.runs || 3)} rules=${rules.length}B`)
  const r = await runBenchmark({
    benchDir,
    rules,
    cwd,
    bin,
    runs: arg('runs', null),
    log,
  })

  const entry = {
    at: new Date().toISOString(),
    benchId,
    role,
    ok: r.ok,
    total: r.total,
    maxTotal: r.maxTotal,
    fingerprint: r.fingerprint,
    // 带上失分项：分数只说「退步了」，missed 才说「哪条纪律没生效」——
    // 这是喂给下一轮提案的归因信息，没有它自进化就是盲目试错
    cases: r.cases.map((c) => ({
      id: c.caseId,
      avg: c.avg,
      max: c.max,
      validRuns: c.validRuns ?? 0,
      missed: [
        ...new Set(
          (c.runs || [])
            .filter((run) => Array.isArray(run.missed))
            .flatMap((run) => run.missed),
        ),
      ],
    })),
    failures: r.failures.slice(0, 10),
  }

  // 评估无效（有 case 一次都没跑成）→ exit 2，绝不参与门控比较
  if (!r.ok) {
    console.log(JSON.stringify({ ...entry, invalid: true, hint: '基础设施故障，本轮评估不可用于判定效果' }, null, 2))
    process.exit(2)
  }

  // 基线必须同指纹（case 集合/满分变了就不可比）
  const base = await lastBaseline(scoreboard, benchId, r.fingerprint)
  const mkVerdict = (gate, extra = {}) => ({
    ...entry,
    gate,
    baseline: base ? { at: base.at, total: base.total } : null,
    delta: base ? Math.round((r.total - base.total) * 100) / 100 : null,
    ...extra,
  })
  // **落盘必须带判定、且在判定之后**：退步分数对应的配置马上会被回滚，
  // 若无条件记账，它就成了下一轮的基线 —— 每拦一次退步闸门下调一档，
  // 效果闸单向自我解除（对抗 review 实测复现）。
  const record = async (v) => {
    if (has('record')) await appendScoreboard(scoreboard, { ...entry, gate: v.gate, ...(v.rolledBackCandidate ? { rolledBackCandidate: true } : {}) })
  }

  if (!has('gate')) {
    const v = mkVerdict('report_only')
    await record(v)
    console.log(JSON.stringify(v, null, 2))
    process.exit(0)
  }

  // 门控语义：没有基线时**只记录不拦截**（第一轮就是在建基线，
  // 拿空气当门槛会把首次评估一律判失败）
  if (!base) {
    const v = mkVerdict('baseline_established', { hint: '无历史基线，本轮记为基线，不做拦截' })
    await record(v)
    console.log(JSON.stringify(v, null, 2))
    process.exit(0)
  }

  // 容差：模型有非确定性，基线又常年贴着 rubric 上限，零容差 `>=` 会把
  // 「某次 run 少命中一个同义词」判成退步并回滚掉好补丁。默认容忍 1 分。
  const tol = Number.isFinite(Number(bench.regressTolerance))
    ? Number(bench.regressTolerance)
    : 1.0
  if (r.total >= base.total - tol) {
    const v = mkVerdict('pass', { tolerance: tol })
    await record(v)
    console.log(JSON.stringify(v, null, 2))
    process.exit(0)
  }

  // 掉出容差带 → **复测一次确认**再判退步（只有罕见的退步路径才付这笔钱）
  log(`低于基线 ${base.total}-${tol}，复测确认…`)
  const r2 = await runBenchmark({ benchDir, rules, cwd, bin, runs: arg('runs', null), log })
  if (!r2.ok) {
    const v = mkVerdict('invalid', { invalid: true, hint: '复测阶段基础设施故障，不判退步', confirm: r2.failures.slice(0, 5) })
    await record(v)
    console.log(JSON.stringify(v, null, 2))
    process.exit(2)
  }
  const confirmed = r2.total < base.total - tol
  const v = mkVerdict(confirmed ? 'regressed' : 'noisy', {
    tolerance: tol,
    confirmRun: { total: r2.total, cases: r2.cases.map((c) => ({ id: c.caseId, avg: c.avg, missed: [...new Set((c.runs || []).flatMap((x) => x.missed || []))] })) },
    ...(confirmed ? { rolledBackCandidate: true } : { hint: '首测低于基线但复测回到容差带内，判为噪声不回滚' }),
  })
  await record(v)
  console.log(JSON.stringify(v, null, 2))
  process.exit(confirmed ? 1 : 0)
}

main().catch((e) => {
  console.log(JSON.stringify({ ok: false, invalid: true, error: 'unhandled', message: String(e?.message || e).slice(0, 300) }, null, 2))
  console.error(e)
  process.exit(2)
})
