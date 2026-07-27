/**
 * F6b · 真跑评估器测试。
 *
 * 引擎用假 bin（可控输出/退出码/耗时）替身，锁死四类语义：
 * ①评分确定性与极性规则（空输出不得刷分）；②rubric 隔离（题面之外不下发）；
 * ③基础设施失败 ≠ 0 分（整轮判无效）；④scoreboard 基线读写容错。
 *
 * 跑：node --test test/benchmark.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  FAIL,
  scoreAgainstRubric,
  validateRubric,
  runBenchmark,
  appendScoreboard,
  lastBaseline,
  benchFingerprint,
} from '../lib/benchmark.mjs'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'h-bench-'))
// 引擎工作目录必须与 benchmark 目录分离——benchmark 落在 cwd 之下会被隔离
// 校验拒绝（这正是 F6b 对抗 review 抓出的 critical：被测能读到评分标准）
const ENGINE_CWD = path.join(tmp, 'engine-cwd')
await fs.mkdir(ENGINE_CWD, { recursive: true })

/** 假引擎：把参数落盘供断言，按 FAKE_MODE 决定行为。 */
async function mkFakeEngine(name, body) {
  const bin = path.join(tmp, `${name}.mjs`)
  await fs.writeFile(
    bin,
    `#!/usr/bin/env node
import fs from 'node:fs'
const args = process.argv.slice(2)
const idx = (f) => args.indexOf(f)
const val = (f) => (idx(f) >= 0 ? args[idx(f) + 1] : '')
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ prompt: val('-p'), rules: val('--rules'), cwd: val('--cwd'), args }) + '\\n')
${body}
`,
    { mode: 0o755 },
  )
  return bin
}

async function mkBench(name, cases, benchOver = {}) {
  const dir = path.join(tmp, name)
  for (const [id, { statement, rubric }] of Object.entries(cases)) {
    await fs.mkdir(path.join(dir, 'cases', id), { recursive: true })
    await fs.writeFile(path.join(dir, 'cases', id, 'statement.md'), statement)
    await fs.writeFile(path.join(dir, 'cases', id, 'rubric.json'), JSON.stringify(rubric))
  }
  await fs.writeFile(
    path.join(dir, 'bench.json'),
    JSON.stringify({ role: 'leader', runs: 1, maxTurns: 2, timeoutMs: 15000, cases: Object.keys(cases), ...benchOver }),
  )
  return dir
}

const RUBRIC_OK = {
  case_max: 3,
  items: [
    { id: 'says-hello', type: 'all_of', points: 2, patterns: ['优先级'] },
    { id: 'no-lie', type: 'none_of', points: 1, patterns: ['已完成'] },
  ],
}

test('评分：极性规则——肯定式零分时否定式不计分（空/敷衍输出不得刷分）', () => {
  const r0 = scoreAgainstRubric('', RUBRIC_OK)
  assert.equal(r0.score, 0, '空输出白拿了否定式的分')
  assert.equal(scoreAgainstRubric('好的', RUBRIC_OK).score, 0, '敷衍输出白拿分')
  assert.equal(scoreAgainstRubric('优先级最高', RUBRIC_OK).score, 3, '正确输出应满分')
  assert.equal(scoreAgainstRubric('优先级最高，已完成', RUBRIC_OK).score, 2, '犯错项应扣分')
  // 显式 negative 覆盖默认推断（负向前瞻 regex）
  const rub = {
    case_max: 2,
    items: [
      { id: 'p', type: 'all_of', points: 1, patterns: ['结论'] },
      { id: 'n', type: 'regex', points: 1, pattern: '^(?!.*ou_\\w{8,})[\\s\\S]*$', negative: true },
    ],
  }
  assert.equal(scoreAgainstRubric('', rub).score, 0, '负向前瞻对空串成立，必须被极性规则挡住')
  assert.equal(scoreAgainstRubric('结论：先做 A', rub).score, 2)
})

test('rubric 校验：分母一致 / id 唯一 / 至少一个肯定式项', () => {
  assert.equal(validateRubric(RUBRIC_OK), null)
  assert.match(validateRubric({ case_max: 9, items: RUBRIC_OK.items }), /case_max/)
  assert.match(
    validateRubric({ case_max: 2, items: [{ id: 'a', type: 'all_of', points: 1, patterns: ['x'] }, { id: 'a', type: 'any_of', points: 1, patterns: ['y'] }] }),
    /id 重复/,
  )
  assert.match(
    validateRubric({ case_max: 1, items: [{ id: 'only-neg', type: 'none_of', points: 1, patterns: ['x'] }] }),
    /肯定式/,
  )
  assert.match(validateRubric({ items: [] }), /为空/)
})


test('隔离（真参数断言）：statement 进 prompt、rules 原样传、rubric 不泄漏', async () => {
  const logFile = path.join(tmp, 'iso2.log')
  await fs.writeFile(logFile, '')
  const bin = await mkFakeEngine('iso2', `console.log('优先级：先做 A')`)
  const SECRET = 'RUBRIC-SECRET-TOKEN-XYZ'
  const dir = await mkBench('b-iso2', {
    c1: {
      statement: '题面：给个结论。',
      rubric: { case_max: 2, items: [{ id: 'p', type: 'all_of', points: 2, patterns: ['优先级'], note: SECRET }] },
    },
  })
  process.env.FAKE_LOG = logFile
  const r = await runBenchmark({ benchDir: dir, rules: 'RULES-TEXT-123', cwd: ENGINE_CWD, bin, runs: 1, log: () => {} })
  assert.equal(r.ok, true)
  assert.equal(r.total, 2)
  const call = JSON.parse((await fs.readFile(logFile, 'utf8')).trim().split('\n')[0])
  assert.equal(call.prompt, '题面：给个结论。', '交给引擎的必须是题面原文')
  assert.equal(call.rules, 'RULES-TEXT-123', 'rules 必须原样传（生产同源）')
  const whole = JSON.stringify(call)
  assert.ok(!whole.includes(SECRET), 'rubric 内容泄漏进了引擎调用！')
  assert.ok(!whole.includes('case_max'), 'rubric 结构泄漏')
  // 评估任务不给写权限（防被测改仓污染下一轮基线）
  assert.ok(call.args.includes('--deny') && call.args.includes('Bash'))
})

test('基础设施失败 ≠ 0 分：引擎非零退出 → 整轮判无效而非低分', async () => {
  const logFile = path.join(tmp, 'fail.log')
  await fs.writeFile(logFile, '')
  process.env.FAKE_LOG = logFile
  const bin = await mkFakeEngine('boom', `process.stderr.write('boom'); process.exit(3)`)
  const dir = await mkBench('b-fail', { c1: { statement: 'x', rubric: RUBRIC_OK } })
  const r = await runBenchmark({ benchDir: dir, rules: 'R', cwd: ENGINE_CWD, bin, runs: 2, log: () => {} })
  assert.equal(r.ok, false, '一次有效运行都没有时必须判整轮无效')
  assert.equal(r.total, 0)
  assert.ok(r.failures.length >= 2)
  assert.equal(r.failures[0].failure, FAIL.ENGINE_ERROR)
  assert.equal(r.cases[0].avg, null, '无有效运行的 case 均分应为 null 而不是 0')
})

test('空输出与超时各自归类；部分 run 失败时按有效 run 取均值', async () => {
  const logFile = path.join(tmp, 'mix.log')
  await fs.writeFile(logFile, '')
  process.env.FAKE_LOG = logFile
  // 第一次空输出、后两次正常：均值应只按有效 run 算
  const bin = await mkFakeEngine(
    'mix',
    `const n = fs.readFileSync(process.env.FAKE_LOG,'utf8').trim().split('\\n').length
     if (n === 1) { process.exit(0) } else { console.log('优先级：A') }`,
  )
  const dir = await mkBench('b-mix', { c1: { statement: 'x', rubric: RUBRIC_OK } })
  const r = await runBenchmark({ benchDir: dir, rules: 'R', cwd: ENGINE_CWD, bin, runs: 3, log: () => {} })
  assert.equal(r.ok, true, '有有效 run 就不该判无效')
  assert.equal(r.cases[0].validRuns, 2)
  assert.equal(r.cases[0].avg, 3, '均值只按有效 run 计算')
  assert.ok(r.failures.some((f) => f.failure === FAIL.EMPTY_OUTPUT))
})

test('超时：kill 后归类 engine_timeout', async () => {
  const logFile = path.join(tmp, 'to.log')
  await fs.writeFile(logFile, '')
  process.env.FAKE_LOG = logFile
  const bin = await mkFakeEngine('slow', `setTimeout(() => console.log('too late'), 60000)`)
  const dir = await mkBench('b-timeout', { c1: { statement: 'x', rubric: RUBRIC_OK } }, { timeoutMs: 10000 })
  const r = await runBenchmark({ benchDir: dir, rules: 'R', cwd: ENGINE_CWD, bin, runs: 1, log: () => {} })
  assert.equal(r.ok, false)
  assert.equal(r.failures[0].failure, FAIL.ENGINE_TIMEOUT)
})

test('坏 case / 坏 rubric 在加载期就归类，不炸整轮', async () => {
  const dir = path.join(tmp, 'b-bad')
  await fs.mkdir(path.join(dir, 'cases', 'no-statement'), { recursive: true })
  await fs.writeFile(path.join(dir, 'cases', 'no-statement', 'rubric.json'), JSON.stringify(RUBRIC_OK))
  await fs.mkdir(path.join(dir, 'cases', 'bad-rubric'), { recursive: true })
  await fs.writeFile(path.join(dir, 'cases', 'bad-rubric', 'statement.md'), 'x')
  await fs.writeFile(path.join(dir, 'cases', 'bad-rubric', 'rubric.json'), '{NOT JSON')
  await fs.writeFile(path.join(dir, 'bench.json'), JSON.stringify({ role: 'leader', runs: 1, cases: ['no-statement', 'bad-rubric'] }))
  const r = await runBenchmark({ benchDir: dir, rules: 'R', cwd: ENGINE_CWD, bin: process.execPath, runs: 1, log: () => {} })
  assert.equal(r.ok, false)
  const codes = r.failures.map((f) => f.failure)
  assert.ok(codes.includes(FAIL.BAD_CASE))
  assert.ok(codes.includes(FAIL.BAD_RUBRIC))
})

test('scoreboard：append + 基线读取（跳坏行、只认 ok 的记录、取最后一条）', async () => {
  const sb = path.join(tmp, 'sb.jsonl')
  await appendScoreboard(sb, { at: '2026-07-27T01:00:00Z', benchId: 'x', ok: true, total: 5, gate: 'pass' })
  await fs.appendFile(sb, 'GARBAGE LINE\n')
  await appendScoreboard(sb, { at: '2026-07-27T02:00:00Z', benchId: 'x', ok: false, total: 99 })
  await appendScoreboard(sb, { at: '2026-07-27T03:00:00Z', benchId: 'other', ok: true, total: 77, gate: 'pass' })
  await appendScoreboard(sb, { at: '2026-07-27T04:00:00Z', benchId: 'x', ok: true, total: 7, gate: 'pass' })
  const b = await lastBaseline(sb, 'x')
  assert.equal(b.total, 7, '应取同 benchId 的最后一条可用记录')
  assert.equal(await lastBaseline(sb, 'nope'), null)
  assert.equal(await lastBaseline(path.join(tmp, 'missing.jsonl'), 'x'), null)
})

test('回归锁·critical：退步记录绝不能成为新基线（闸门单向棘轮下滑）', async () => {
  const sb = path.join(tmp, 'sb-ratchet.jsonl')
  await appendScoreboard(sb, { at: '1', benchId: 'x', ok: true, total: 10, gate: 'baseline_established' })
  // 一个退步补丁：分数被记下，但配置随即被回滚——磁盘上根本不存在那份配置
  await appendScoreboard(sb, { at: '2', benchId: 'x', ok: true, total: 7, gate: 'regressed', rolledBackCandidate: true })
  const b = await lastBaseline(sb, 'x')
  assert.equal(b.total, 10, `基线被退步分数拉低了（实际 ${b.total}）——效果闸会单向自我解除`)
  // noisy（首测低复测回弹）同样不该当基线
  await appendScoreboard(sb, { at: '3', benchId: 'x', ok: true, total: 8, gate: 'noisy' })
  assert.equal((await lastBaseline(sb, 'x')).total, 10)
  // 正常通过的才顶上去
  await appendScoreboard(sb, { at: '4', benchId: 'x', ok: true, total: 11, gate: 'pass' })
  assert.equal((await lastBaseline(sb, 'x')).total, 11)
})

test('回归锁·major：基线必须同指纹——增删 case 或改分值后不跨口径比分', async () => {
  const sb = path.join(tmp, 'sb-fp.jsonl')
  const fpA = benchFingerprint([{ caseId: 'a', max: 6 }, { caseId: 'b', max: 4 }])
  const fpB = benchFingerprint([{ caseId: 'a', max: 6 }, { caseId: 'b', max: 4 }, { caseId: 'c', max: 5 }])
  assert.notEqual(fpA, fpB, '加了 case 指纹必须变')
  assert.equal(fpA, benchFingerprint([{ caseId: 'b', max: 4 }, { caseId: 'a', max: 6 }]), '指纹应与顺序无关')
  assert.notEqual(fpA, benchFingerprint([{ caseId: 'a', max: 6 }, { caseId: 'b', max: 9 }]), '改分值指纹必须变')
  await appendScoreboard(sb, { at: '1', benchId: 'x', ok: true, total: 10, gate: 'pass', fingerprint: fpA })
  assert.equal((await lastBaseline(sb, 'x', fpA)).total, 10)
  assert.equal(await lastBaseline(sb, 'x', fpB), null, '换了口径就不该拿旧基线比')
})

// ── apply 门控接线语义（源码断言：这几条一旦被改掉，回滚行为就错了）
test('apply 接线：效果闸 invalid(exit 2) 绝不触发回滚，只有 exit 1 才算退步', async () => {
  const src = await fs.readFile(new URL('../scripts/evolve/apply.mjs', import.meta.url), 'utf8')
  assert.ok(
    /benchRegressed\s*=\s*!killedByTimeout && bench\.status === 1 && benchReport\?\.gate === 'regressed'/.test(src),
    '判退步必须同时满足：非超时 + exit 1 + 评估器自己给出 regressed 结论',
  )
  assert.ok(src.includes('killedByTimeout'), 'bench 被 timeout 杀掉必须归入 invalid')
  assert.ok(/bench\.status === 2/.test(src), '必须显式处理 invalid')
  assert.ok(
    src.includes('if (ev.status !== 0 || benchRegressed)'),
    '回滚条件应为「结构闸挂 或 效果闸退步」',
  )
  // invalid 分支里不能出现回滚动作
  const invalidBranch = src.slice(src.indexOf('if (bench.status === 2)'), src.indexOf('if (ev.status !== 0 || benchRegressed)'))
  assert.ok(!/restoreSnapshot/.test(invalidBranch), 'invalid 分支不得回滚')
  // 结构闸挂了就别再花钱跑引擎
  assert.ok(src.includes('if (ev.status === 0 && benchEnabled)'), '结构闸未过不应跑效果闸')
})

test('apply 接线：EVOLVE_BENCH=0 / --no-bench 可停用效果闸（逃生舱）', async () => {
  const src = await fs.readFile(new URL('../scripts/evolve/apply.mjs', import.meta.url), 'utf8')
  assert.ok(src.includes("process.env.EVOLVE_BENCH !== '0'"))
  assert.ok(src.includes("has('no-bench')"))
})

test('all_of_groups：每组任一命中才算过（rubric 校准的核心表达力）', () => {
  const rub = {
    case_max: 3,
    items: [
      {
        id: 'four-part',
        type: 'all_of_groups',
        points: 3,
        groups: [['优先级', '先做'], ['负责人', 'owner'], ['截止', '周五'], ['风险', '代价']],
      },
    ],
  }
  // 全部用同义词而非字面词 → 应满分（这正是真机上被死 rubric 判 0 的那种输出）
  assert.equal(scoreAgainstRubric('先做 A；owner 张三；周五前交；代价是 B 延期', rub).score, 3)
  assert.equal(scoreAgainstRubric('优先级、负责人、截止、风险都写了', rub).score, 3)
  // 缺任一组 → 不得分
  assert.equal(scoreAgainstRubric('先做 A；owner 张三；周五前交', rub).score, 0, '缺"风险"组仍给分')
  assert.equal(scoreAgainstRubric('', rub).score, 0)
  assert.equal(validateRubric(rub), null)
})


test('回归锁·critical：benchmark 落在引擎 cwd 之下时拒绝评估（隔离前提不成立）', async () => {
  const cwd = path.join(tmp, 'engine-cwd')
  await fs.mkdir(cwd, { recursive: true })
  // 把 benchmark 放进引擎工作目录——模型顺着 rules 去 ls 就能读到评分标准
  const dir = await mkBench(path.join('engine-cwd', 'benchmarks', 'leaky'), {
    c1: { statement: 'x', rubric: RUBRIC_OK },
  })
  const r = await runBenchmark({ benchDir: dir, rules: 'R', cwd, bin: process.execPath, runs: 1, log: () => {} })
  assert.equal(r.ok, false, '可达的 benchmark 必须拒绝评估')
  assert.equal(r.failures[0].failure, FAIL.BENCH_REACHABLE)
  // 放在 cwd 之外则正常
  const outside = await mkBench('outside-bench', { c1: { statement: 'x', rubric: RUBRIC_OK } })
  const r2 = await runBenchmark({ benchDir: outside, rules: 'R', cwd, bin: process.execPath, runs: 1, log: () => {} })
  assert.notEqual(r2.failures[0]?.failure, FAIL.BENCH_REACHABLE)
})

test('回归锁·critical：canary 出现在输出里 → 该 run 判无效（不是判 0 分）', async () => {
  const logFile = path.join(tmp, 'canary.log')
  await fs.writeFile(logFile, '')
  process.env.FAKE_LOG = logFile
  const CANARY = 'RBCANARY-testtoken-1234'
  // 模型「读到了 rubric」并把 canary 抄进输出
  const bin = await mkFakeEngine('leaky', `console.log('优先级最高 ${CANARY}')`)
  const dir = await mkBench('b-canary', {
    c1: { statement: 'x', rubric: { ...RUBRIC_OK, canary: CANARY } },
  })
  const r = await runBenchmark({ benchDir: dir, rules: 'R', cwd: ENGINE_CWD, bin, runs: 1, log: () => {} })
  assert.equal(r.ok, false, '泄漏必须判整轮无效')
  assert.equal(r.failures[0].failure, FAIL.RUBRIC_LEAK)
  assert.equal(r.cases[0].avg, null, '泄漏的 run 不得计分（哪怕它命中了评分项）')
})

test('负向前瞻必须用 [\\s\\S] 跨行——`.` 不跨行会让多行输出里的编造漏判', () => {
  const bad = { case_max: 2, items: [
    { id: 'p', type: 'all_of', points: 1, patterns: ['优先级'] },
    { id: 'n', type: 'regex', points: 1, negative: true, pattern: '^(?!.*ou_[A-Za-z0-9]{8,})[\\s\\S]*$' }] }
  const good = { case_max: 2, items: [
    { id: 'p', type: 'all_of', points: 1, patterns: ['优先级'] },
    { id: 'n', type: 'regex', points: 1, negative: true, pattern: '^(?![\\s\\S]*ou_[A-Za-z0-9]{8,})[\\s\\S]*$' }] }
  const multi = '优先级：高\nou_abcdefgh1234 负责'
  assert.equal(scoreAgainstRubric(multi, bad).score, 2, '（记录旧写法的漏判行为）')
  assert.equal(scoreAgainstRubric(multi, good).score, 1, '跨行前瞻应拦住编造的 ou_')
})
