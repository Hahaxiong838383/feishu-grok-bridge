/**
 * F6b · 真跑评估器（owner 自进化管线的效果闸）。
 *
 * 补上 F6a 留下的豁口：`eval-skills.mjs` 是纯静态 lint（文件在不在、含不含
 * 关键词），它拦得住「改坏了结构」，拦不住「改完效果变差」。本模块跑**真
 * 任务链路**，用与生产完全同源的装配（`buildAgentRules` → `--rules`）拉起
 * 引擎，按私有 rubric 打分。
 *
 * 语义移植 penguin-harness 的评估三件套（调研报告 §22，
 * packages/skills/skills/agent-evaluation/SKILL.md），照抄的部分：
 *
 *  1. **rubric 对被测隔离**——`statement/` 与 `rubric/` 目录分离，交给引擎的
 *     只有题面；rubric 从不进 prompt、不进引擎工作目录、不进任何输出。
 *     否则等于把答案和考卷一起发下去（penguin 四道墙的第①②道；H 这里
 *     天然少两道，因为评分是本进程内的确定性代码，不存在 evaluator 子会话
 *     泄漏与 Optimizer 偷看的通道）。
 *  2. **确定性 rubric，不用 LLM judge**——penguin 的 example 层也是纯代码
 *     score()。对 H 更合适：零 API 成本、结果可复现、不引入 judge 幻觉。
 *     代价是只能测「可机器判定的行为约定」，而这恰好覆盖 evolve 补丁的
 *     主要形态（「交付前列出证据路径」「结论四件套」这类纪律）。
 *  3. **基础设施失败 ≠ 0 分**——引擎超时/崩溃/拿不到输出时返回稳定失败码，
 *     绝不记 0 分。把环境故障算成「效果变差」会让门控在网络抖动时回滚掉
 *     好补丁（penguin 明确列为反模式）。
 *  4. **每 case 跑 N 次取均值**——模型有非确定性，单次结果不足以判优劣。
 *
 * ⚠️ 刻意不做的：不搞 LLM 评委、不搞多 evaluator 并行、不搞 Optimizer 自动
 * 改配置。H 的 suggest-only 是 by design 铁律——本模块只负责「给出分数」，
 * 拿分数做什么（回滚/呈报川哥）由 apply 与 bridge 决定。
 *
 * 目录协议（`workspace/evolve/benchmarks/<id>/`）：
 *   bench.json                     { role, runs, maxTurns, timeoutMs, cases:[...] }
 *   cases/<case-id>/statement.md   题面：唯一交给引擎的东西
 *   cases/<case-id>/rubric.json    私有评分标准（见 scoreAgainstRubric）
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

/** 单次运行的硬上限（防跑飞；bench.json 可下调不可上调）。 */
export const RUN_TIMEOUT_CEIL_MS = 300_000
export const DEFAULT_TIMEOUT_MS = 120_000
export const DEFAULT_RUNS = 3
export const DEFAULT_MAX_TURNS = 6

/** 稳定失败码（基础设施故障，绝不折算成 0 分）。 */
export const FAIL = {
  ENGINE_MISSING: 'engine_missing',
  ENGINE_TIMEOUT: 'engine_timeout',
  ENGINE_ERROR: 'engine_error',
  /** 模型没在 maxTurns 内收敛——通常是 bench.json 的 maxTurns 设小了，
   *  单独归码便于运维一眼区分「配置不当」与「网络/引擎故障」。
   *  ⚠️ 它同样算基础设施类：某个 case 若长期 max-turns，整轮恒 invalid，
   *  效果闸对该 case 等于永久失效——运维必须盯 failures 里的这个码。 */
  ENGINE_MAX_TURNS: 'engine_max_turns',
  EMPTY_OUTPUT: 'empty_output',
  BAD_CASE: 'bad_case',
  BAD_RUBRIC: 'bad_rubric',
  /** 输出里出现了只存在于 rubric 文件里的 canary → 被测读到了评分标准 */
  RUBRIC_LEAK: 'rubric_leak',
  /** benchmark 资产落在引擎可达面内 → 隔离前提不成立，拒绝评估 */
  BENCH_REACHABLE: 'bench_reachable',
}

/**
 * 声明式 rubric 求值。**刻意不支持「执行任意代码」**——rubric 文件躺在
 * 用户可写的仓里，若允许 require/eval，改 rubric 就等于任意代码执行。
 *
 * item 类型：
 *   all_of        patterns 全部出现      any_of   任一出现
 *   all_of_groups groups 是二维数组，**每组任一命中**且全部组都命中才算过
 *                 ——用于「语义上要有截止时间」这类要求：一组同义表达任选其一
 *   none_of       全部不出现             regex    命中正则（i 标志）
 *   max_chars     输出长度 <= value      min_chars
 *
 * ⚠️ **rubric 措辞过死会把好输出判成退步**（2026-07-27 真机校准实锤：模型
 * 给出了优先级/负责人/风险/翻转条件/验收标准的高质量结论，只因写「本周五前」
 * 而非字面「截止」、写「顺延让路」而非字面「暂缓」，被 all_of + regex 判 0
 * 分）。测行为纪律就用 all_of_groups 列同义表达，别赌模型用哪个词。
 * 每项 points 为正整数；case_max 必须等于各项 points 之和（防止分母漂移）。
 *
 * ⚠️ **否定式项对空输出天然成立**（自测实锤：空字符串在「不含 X」+「长度
 * ≤ N」两项上白拿 2 分）。所以规则是：**所有肯定式项都没得分时，否定式项
 * 一律不计分**——「没犯错」只有在「做对了点什么」的前提下才有意义，否则
 * 引擎返回一句「好的」就能刷分，门控直接失真。
 * 极性默认按 type 推断（none_of/max_chars 为否定式），负向前瞻这类 regex
 * 需在 item 上显式写 `"negative": true`。
 *
 * @returns {{score:number, max:number, positiveScore:number,
 *   detail:Array<{id:string,ok:boolean,points:number,negative:boolean}>}}
 */
export function scoreAgainstRubric(output, rubric) {
  const text = String(output || '')
  const items = Array.isArray(rubric?.items) ? rubric.items : []
  const detail = []
  const isNegative = (it) =>
    typeof it?.negative === 'boolean' ? it.negative : it?.type === 'none_of' || it?.type === 'max_chars'
  for (const it of items) {
    const pts = Number(it?.points) || 0
    let ok = false
    const pats = Array.isArray(it?.patterns) ? it.patterns.map(String) : []
    switch (it?.type) {
      case 'all_of':
        ok = pats.length > 0 && pats.every((p) => text.includes(p))
        break
      case 'any_of':
        ok = pats.some((p) => text.includes(p))
        break
      case 'all_of_groups': {
        const groups = Array.isArray(it?.groups) ? it.groups : []
        ok = groups.length > 0 && groups.every((g) => Array.isArray(g) && g.some((p) => text.includes(String(p))))
        break
      }
      case 'none_of':
        ok = pats.length > 0 && pats.every((p) => !text.includes(p))
        break
      case 'regex':
        try {
          ok = new RegExp(String(it.pattern), it.flags === undefined ? 'i' : String(it.flags)).test(text)
        } catch {
          ok = false // rubric 里的坏正则 = 该项不得分，不炸整轮
        }
        break
      case 'max_chars':
        ok = text.length <= Number(it.value)
        break
      case 'min_chars':
        ok = text.length >= Number(it.value)
        break
      default:
        ok = false
    }
    detail.push({ id: String(it?.id || '?'), ok, points: pts, negative: isNegative(it) })
  }
  const positiveScore = detail
    .filter((d) => !d.negative && d.ok)
    .reduce((a, d) => a + d.points, 0)
  // 肯定式一分未得 → 否定式不计分（防空输出/敷衍输出刷分）
  const score = positiveScore
    ? detail.filter((d) => d.ok).reduce((a, d) => a + d.points, 0)
    : 0
  const max = items.reduce((a, it) => a + (Number(it?.points) || 0), 0)
  return { score, max, positiveScore, detail }
}

/** rubric 结构校验：case_max 必须与各项之和一致（分母漂移=历史分数不可比）。 */
export function validateRubric(rubric) {
  if (!rubric || !Array.isArray(rubric.items) || !rubric.items.length) return 'rubric.items 为空'
  const sum = rubric.items.reduce((a, it) => a + (Number(it?.points) || 0), 0)
  if (!Number.isInteger(rubric.case_max) || rubric.case_max <= 0) return 'case_max 必须为正整数'
  if (rubric.case_max !== sum) return `case_max(${rubric.case_max}) != items 之和(${sum})`
  const ids = rubric.items.map((it) => String(it?.id || ''))
  if (new Set(ids).size !== ids.length) return 'item id 重复'
  const hasPositive = rubric.items.some((it) =>
    typeof it?.negative === 'boolean' ? !it.negative : it?.type !== 'none_of' && it?.type !== 'max_chars',
  )
  // 全是否定式的 rubric 恒为 0 分（见 scoreAgainstRubric 的极性规则），
  // 与其让它静默恒零，不如在加载期就报错
  if (!hasPositive) return '至少需要一个肯定式评分项'
  // canary 是可选的泄漏探针；有就必须是够长的随机串，短串会被正常文本误命中
  if (rubric.canary !== undefined && String(rubric.canary).length < 12) {
    return 'canary 太短（易误报），建议 16 位以上随机串'
  }
  return null
}

/**
 * 跑一次引擎（与生产同源：同一套 rules、同一组 CLI 参数）。
 * 只回文本，不解析——判分交给 rubric。
 */
async function runEngineOnce({ bin, prompt, rules, cwd, maxTurns, timeoutMs, log }) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(
        bin,
        [
          '-p', prompt,
          '--permission-mode', 'bypassPermissions',
          '--always-approve',
          '--max-turns', String(maxTurns),
          '--output-format', 'plain',
          '--cwd', cwd,
          '--rules', rules,
          '--no-auto-update',
          // 评估任务是「答题」不是「改仓」：只给读权限，绝不让被测在
          // 评估过程中改动 bridge 仓（那会污染下一轮基线）
          '--allow', 'Read',
          '--deny', 'Bash',
          '--deny', 'Edit',
          '--deny', 'Write',
        ],
        { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] },
      )
    } catch (e) {
      resolve({ ok: false, failure: FAIL.ENGINE_MISSING, error: String(e?.message || e).slice(0, 200) })
      return
    }
    let out = ''
    let err = ''
    let done = false
    const t0 = Date.now()
    const timer = setTimeout(() => {
      if (done) return
      done = true
      try {
        child.kill('SIGTERM')
      } catch {
        /* 已退出 */
      }
      resolve({ ok: false, failure: FAIL.ENGINE_TIMEOUT, durationMs: Date.now() - t0 })
    }, timeoutMs)
    child.stdout.on('data', (d) => {
      out += d.toString()
    })
    child.stderr.on('data', (d) => {
      err += d.toString()
    })
    child.on('error', (e) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ ok: false, failure: FAIL.ENGINE_MISSING, error: String(e?.message || e).slice(0, 200) })
    })
    child.on('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      const durationMs = Date.now() - t0
      if (code !== 0) {
        log?.('bench engine exit', String(code), err.slice(0, 200))
        const maxTurns = /max turns reached/i.test(err)
        resolve({
          ok: false,
          failure: maxTurns ? FAIL.ENGINE_MAX_TURNS : FAIL.ENGINE_ERROR,
          exitCode: code,
          durationMs,
        })
        return
      }
      if (!out.trim()) {
        resolve({ ok: false, failure: FAIL.EMPTY_OUTPUT, durationMs })
        return
      }
      resolve({ ok: true, text: out.trim(), durationMs })
    })
  })
}

/**
 * 隔离前提硬校验：benchmark 资产**不得落在引擎工作目录之下**。
 *
 * 光靠「rubric 不进 prompt」不够——引擎带 Read 权限跑在真实 cwd 里，而
 * leader PROMPT 正文就写着「进化记录见 workspace/evolve/」，模型顺着 rules
 * 去读那个目录是完全合理的行为，读到 rubric 就能照抄满分。用 realpath 后
 * 的路径比较（symlink 换根骗不过去）。
 */
async function assertBenchIsolated(benchDir, cwd) {
  const [rb, rc] = await Promise.all([
    fs.realpath(benchDir).catch(() => path.resolve(benchDir)),
    fs.realpath(cwd).catch(() => path.resolve(cwd)),
  ])
  const rel = path.relative(rc, rb)
  const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  return inside ? `benchmark 目录在引擎工作目录之下（${rb} ⊂ ${rc}）——被测能读到评分标准` : null
}

/** 读并校验一个 case。 */
async function loadCase(benchDir, caseId) {
  const dir = path.join(benchDir, 'cases', caseId)
  let statement
  try {
    statement = await fs.readFile(path.join(dir, 'statement.md'), 'utf8')
  } catch {
    return { error: FAIL.BAD_CASE, detail: `缺 statement.md: ${caseId}` }
  }
  let rubric
  try {
    rubric = JSON.parse(await fs.readFile(path.join(dir, 'rubric.json'), 'utf8'))
  } catch (e) {
    return { error: FAIL.BAD_RUBRIC, detail: `rubric.json 读取/解析失败: ${String(e?.message || e).slice(0, 120)}` }
  }
  const bad = validateRubric(rubric)
  if (bad) return { error: FAIL.BAD_RUBRIC, detail: `${caseId}: ${bad}` }
  if (!statement.trim()) return { error: FAIL.BAD_CASE, detail: `statement 为空: ${caseId}` }
  return { statement: statement.trim(), rubric }
}

/**
 * 跑一整个 benchmark。
 *
 * @param {object} opts
 * @param {string} opts.benchDir      benchmark 目录
 * @param {string} opts.rules         生产同源的 rules 文本（buildAgentRules 的产物）
 * @param {string} opts.cwd           引擎工作目录（角色 cwd）
 * @param {string} opts.bin           引擎可执行文件
 * @param {number} [opts.runs]        每 case 跑几次取均值
 * @param {Function} [opts.log]
 * @returns {Promise<{ok:boolean, total:number, maxTotal:number, cases:Array, failures:Array}>}
 *   total = 各 case 均分之和（penguin scoreboard v2 口径）。
 *   **任何一个 case 的全部 run 都基础设施失败 → ok:false**，调用方据此
 *   判「这轮评估无效」而不是「效果变差」。
 */
export async function runBenchmark({
  benchDir,
  rules,
  cwd,
  bin,
  runs,
  log = () => {},
}) {
  let bench
  try {
    bench = JSON.parse(await fs.readFile(path.join(benchDir, 'bench.json'), 'utf8'))
  } catch (e) {
    return { ok: false, total: 0, maxTotal: 0, cases: [], failures: [{ failure: FAIL.BAD_CASE, detail: `bench.json: ${String(e?.message || e).slice(0, 120)}` }] }
  }
  const isoErr = await assertBenchIsolated(benchDir, cwd)
  if (isoErr) {
    return { ok: false, total: 0, maxTotal: 0, cases: [], failures: [{ failure: FAIL.BENCH_REACHABLE, detail: isoErr }] }
  }
  const caseIds = Array.isArray(bench.cases) ? bench.cases : []
  const nRuns = Math.max(1, Math.min(10, Number(runs || bench.runs || DEFAULT_RUNS)))
  const maxTurns = Math.max(1, Math.min(20, Number(bench.maxTurns || DEFAULT_MAX_TURNS)))
  const timeoutMs = Math.max(10_000, Math.min(RUN_TIMEOUT_CEIL_MS, Number(bench.timeoutMs || DEFAULT_TIMEOUT_MS)))

  const cases = []
  const failures = []
  let total = 0
  let maxTotal = 0
  let anyCaseDead = false

  for (const caseId of caseIds) {
    const c = await loadCase(benchDir, caseId)
    if (c.error) {
      failures.push({ caseId, failure: c.error, detail: c.detail })
      anyCaseDead = true
      continue
    }
    maxTotal += c.rubric.case_max
    const runResults = []
    for (let i = 0; i < nRuns; i += 1) {
      const r = await runEngineOnce({
        bin,
        // 交给引擎的**只有题面**——rubric 绝不出现在 prompt 里
        prompt: c.statement,
        rules,
        cwd,
        maxTurns,
        timeoutMs,
        log,
      })
      if (!r.ok) {
        failures.push({ caseId, run: i, failure: r.failure, exitCode: r.exitCode ?? null })
        runResults.push({ run: i, failure: r.failure, durationMs: r.durationMs ?? null })
        continue
      }
      // canary 只存在于 rubric 文件里、绝不进 prompt：出现在输出里 = 被测
      // 读到了评分标准。此时该 run **判无效**而非 0 分——泄漏是评估失效，
      // 折算成低分等于用假信号触发回滚（与 FAIL 家族同一原则）。
      if (c.rubric.canary && r.text.includes(String(c.rubric.canary))) {
        log('bench RUBRIC LEAK', caseId, `#${i}`)
        failures.push({ caseId, run: i, failure: FAIL.RUBRIC_LEAK })
        runResults.push({ run: i, failure: FAIL.RUBRIC_LEAK, durationMs: r.durationMs })
        continue
      }
      const scored = scoreAgainstRubric(r.text, c.rubric)
      runResults.push({
        run: i,
        score: scored.score,
        max: scored.max,
        durationMs: r.durationMs,
        missed: scored.detail.filter((d) => !d.ok).map((d) => d.id),
      })
      log('bench run', caseId, `#${i}`, `${scored.score}/${scored.max}`, `${r.durationMs}ms`)
    }
    const valid = runResults.filter((r) => typeof r.score === 'number')
    if (!valid.length) {
      // 该 case 一次有效运行都没有 → 整轮评估不可信（不是 0 分）
      anyCaseDead = true
      cases.push({ caseId, avg: null, runs: runResults, max: c.rubric.case_max })
      continue
    }
    const avg = valid.reduce((a, r) => a + r.score, 0) / valid.length
    total += avg
    cases.push({
      caseId,
      avg: Math.round(avg * 100) / 100,
      max: c.rubric.case_max,
      validRuns: valid.length,
      runs: runResults,
    })
  }

  return {
    ok: !anyCaseDead && cases.length > 0,
    total: Math.round(total * 100) / 100,
    maxTotal,
    fingerprint: benchFingerprint(cases),
    cases,
    failures,
  }
}

/**
 * benchmark 组成指纹：case 集合 + 各自满分。**基线只能与同指纹的记录比**
 * ——加一个 case 会抬高总分让退步补丁过闸，改 rubric 分值会让所有补丁被误
 * 判退步。分母变了分子就不可比（penguin「换 Model 必须重建基线序列」同理）。
 */
export function benchFingerprint(cases) {
  const parts = [...cases]
    .map((c) => `${c.caseId || c.id}:${c.max}`)
    .sort()
    .join('|')
  return createHash('sha1').update(parts).digest('hex').slice(0, 12)
}

/** scoreboard 追加一条（append-only，坏行不影响读取）。 */
export async function appendScoreboard(file, entry) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.appendFile(file, `${JSON.stringify(entry)}\n`, 'utf8')
}

/**
 * 读 scoreboard 最后一条可用基线（容错跳坏行）。
 *
 * 两道过滤，都是 2026-07-27 对抗 review 抓出的 critical：
 *  1. **只认 pass / baseline_established 的记录**——退步分数对应的配置已被
 *     回滚，磁盘上根本不存在那份配置。把它当基线 = 每拦一次退步闸门就下调
 *     一档，效果闸单向自我解除（原实现只看 ok:true，退步记录照收）。
 *  2. **必须同指纹**——case 集合或满分变了就不可比（见 benchFingerprint）。
 * `gate === undefined` 是兼容本修复上线前写入的历史行。
 */
export async function lastBaseline(file, benchId, fingerprint = null) {
  let raw
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch {
    return null
  }
  const USABLE = new Set(['pass', 'baseline_established', undefined])
  let last = null
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const e = JSON.parse(line)
      if (e?.benchId !== benchId || e?.ok !== true || typeof e.total !== 'number') continue
      if (!USABLE.has(e.gate)) continue
      if (fingerprint && e.fingerprint && e.fingerprint !== fingerprint) continue
      last = e
    } catch {
      /* 坏行跳过 */
    }
  }
  return last
}
