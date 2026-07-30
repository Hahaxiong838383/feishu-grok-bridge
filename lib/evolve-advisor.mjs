/**
 * Proactive evolve advisor — Hermes/Ingot-style "suggest only".
 * When friction/prompt/skill readiness hits thresholds, emit a decision package
 * (benefits + pros/cons) for the human; never auto-apply.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { evolveRoot, readFriction } from './evolve-log.mjs'

export function advisorStatePath(bridgeRoot) {
  return path.join(evolveRoot(bridgeRoot), 'advisor-state.json')
}

export function cooldownMs() {
  const n = Number(process.env.EVOLVE_ADVISOR_COOLDOWN_MS ?? 24 * 3600_000)
  return Number.isFinite(n) && n >= 0 ? n : 24 * 3600_000
}

export async function loadAdvisorState(bridgeRoot) {
  try {
    return JSON.parse(await fs.readFile(advisorStatePath(bridgeRoot), 'utf8'))
  } catch {
    return {
      lastNotifyAt: null,
      lastScore: 0,
      pending: null,
      cooldownUntil: null,
      lastUserDecision: null,
    }
  }
}

export async function saveAdvisorState(bridgeRoot, state) {
  await fs.mkdir(evolveRoot(bridgeRoot), { recursive: true })
  const p = advisorStatePath(bridgeRoot)
  const tmp = `${p}.${process.pid}.tmp`
  await fs.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  await fs.rename(tmp, p)
}

/**
 * Score readiness for evolution.
 * @returns {{ ready: boolean, score: number, reasons: string[], metrics: object }}
 */
export async function scoreEvolveReadiness(bridgeRoot, opts = {}) {
  const days = Number(opts.days ?? 7)
  const now = opts.now ?? Date.now()
  const friction = await readFriction(bridgeRoot, { days, limit: 800 })
  const errors = friction.filter((r) =>
    /error|fail|max_turns|timeout|task_error/i.test(
      `${r.kind} ${r.summary || ''}`,
    ),
  )
  const corrects = friction.filter((r) =>
    /correct|纠正|走错|重做|不对/i.test(`${r.kind} ${r.summary || ''}`),
  )
  const maxTurns = friction.filter((r) => /max_turns|Max turns/i.test(`${r.kind} ${r.summary}`))
  const oks = friction.filter((r) => r.ok === true || r.kind === 'task_ok')

  // prompt presence
  const prompts = {
    leader: path.join(bridgeRoot, 'workspace', 'leader', 'PROMPT.md'),
    pm: path.join(bridgeRoot, 'workspace', 'PROMPT.md'),
    ai: path.join(bridgeRoot, 'prompts', 'ai', 'PROMPT.md'),
  }
  let promptOk = 0
  for (const f of Object.values(prompts)) {
    try {
      const t = await fs.readFile(f, 'utf8')
      if (t.trim().length > 80) promptOk += 1
    } catch {
      /* */
    }
  }

  // pending proposals
  let pendingProposals = 0
  try {
    const dir = path.join(evolveRoot(bridgeRoot), 'proposals')
    const files = await fs.readdir(dir)
    for (const name of files) {
      if (!name.endsWith('.md')) continue
      const text = await fs.readFile(path.join(dir, name), 'utf8')
      if (/status:\s*pending/i.test(text) || !/status:\s*applied/i.test(text)) {
        pendingProposals += 1
      }
    }
  } catch {
    /* */
  }

  const reasons = []
  let score = 0

  if (errors.length >= 3) {
    score += 3
    reasons.push(`近${days}天失败/错误摩擦 ${errors.length} 条（≥3）`)
  } else if (errors.length >= 1) {
    score += 1
    reasons.push(`近${days}天有 ${errors.length} 条失败摩擦`)
  }

  if (corrects.length >= 1) {
    score += 3
    reasons.push(`用户纠正类信号 ${corrects.length} 条`)
  }

  if (maxTurns.length >= 2) {
    score += 2
    reasons.push(`Max turns 类中断 ${maxTurns.length} 次（上下文/轮次压力）`)
  }

  if (oks.length >= 8 && errors.length >= 1) {
    score += 1
    reasons.push(`成功任务足够多（${oks.length}）且仍有失败，适合沉淀`)
  }

  if (promptOk === 3) {
    score += 1
    reasons.push('三身份 PROMPT 已齐备，具备可进化载体')
  } else {
    reasons.push(`PROMPT 齐全度 ${promptOk}/3（未齐也可进化，但优先补全）`)
  }

  if (pendingProposals >= 3) {
    score += 3
    reasons.push(`已有 ${pendingProposals} 份待审提案，可直接决策应用`)
  } else if (pendingProposals >= 1) {
    score += 2
    reasons.push(`已有 ${pendingProposals} 份待审提案，可直接决策应用`)
  }

  // thresholds
  const minScore = Number(process.env.EVOLVE_ADVISOR_MIN_SCORE ?? 4)
  const ready = score >= minScore && (errors.length + corrects.length + maxTurns.length > 0 || pendingProposals > 0)

  return {
    ready,
    score,
    minScore,
    reasons,
    metrics: {
      days,
      errors: errors.length,
      corrects: corrects.length,
      maxTurns: maxTurns.length,
      oks: oks.length,
      promptOk,
      pendingProposals,
      samples: {
        errors: errors.slice(-3).map((e) => e.summary?.slice(0, 100)),
        corrects: corrects.slice(-2).map((e) => e.summary?.slice(0, 100)),
      },
    },
    now,
  }
}

/**
 * Build human-facing decision package.
 */
export function buildDecisionPackage(scoreResult) {
  const m = scoreResult.metrics
  const benefits = [
    '把重复踩坑收成角色 PROMPT / 规则，减少下次同错',
    '长任务 Max turns / soft 轮转相关摩擦可推动上下文与步骤纪律优化',
    '高价值流程可沉淀为 skill，飞书口令可复用',
    '三身份分别进化，避免管理/产品/AI 串台',
  ]
  const pros = [
    'suggest-only：只提案，不自动改生产（你确认后才 apply）',
    '有 lineage 备份，可回滚 PROMPT 文本',
    `当前就绪分 ${scoreResult.score}/${scoreResult.minScore}+，证据：${scoreResult.reasons.slice(0, 3).join('；')}`,
  ]
  const cons = [
    '进化后若无回归 eval，可能改坏 skill 口径（已提供 eval-skills 门控）',
    '过度频繁进化会稀释 PROMPT 注意力 → 有冷却窗口',
    'LLM 提案（可选）有 token 成本；默认模板提案近乎零成本',
    '应用后需你或一次抽检确认飞书/业务口径仍正确',
  ]
  const actions = [
    '点击 **接受建议** → 系统 mine+propose（仍不自动 apply）',
    '点击 **查看详情** → 查看证据、收益与风险',
    '点击 **忽略本次** → 进入冷却，暂不打扰',
  ]

  return {
    title: '🧬 进化就绪提醒（请你拍板）',
    score: scoreResult.score,
    ready: scoreResult.ready,
    benefits,
    pros,
    cons,
    actions,
    reasons: scoreResult.reasons,
    metrics: m,
  }
}

export function formatDecisionCard(pkg) {
  const lines = [
    `**就绪分** ${pkg.score} · ${pkg.ready ? '建议考虑进阶' : '暂未达强建议线'}`,
    '',
    '**为何提醒**',
    ...pkg.reasons.map((r) => `- ${r}`),
    '',
    '**预期收益**',
    ...pkg.benefits.map((b) => `- ${b}`),
    '',
    '**优势**',
    ...pkg.pros.map((p) => `- ${p}`),
    '',
    '**劣势 / 风险**',
    ...pkg.cons.map((c) => `- ${c}`),
    '',
    '**可选操作**',
    ...pkg.actions.map((a) => `- ${a}`),
    '',
    '_本提醒为 suggest-only，不会在你未确认时改 PROMPT/skill。_',
  ]
  return lines.join('\n')
}

export function evolveDecisionButtons({ decisionId = '', role = 'all' } = {}) {
  const common = {
    decisionId: String(decisionId).slice(0, 40),
    role: ['leader', 'pm', 'ai', 'all'].includes(role) ? role : 'all',
  }
  return [
    { text: '接受建议', primary: true, value: { ...common, cmd: 'evolve_accept' } },
    { text: '查看详情', value: { ...common, cmd: 'evolve_detail' } },
    { text: '忽略本次', value: { ...common, cmd: 'evolve_ignore' } },
  ]
}

export function evolveProposalButtons({ decisionId = '', role = 'all' } = {}) {
  const common = {
    decisionId: String(decisionId).slice(0, 40),
    role: ['leader', 'pm', 'ai', 'all'].includes(role) ? role : 'all',
  }
  return [
    { text: '应用提案', primary: true, value: { ...common, cmd: 'evolve_apply' } },
    { text: '查看详情', value: { ...common, cmd: 'evolve_detail' } },
    { text: '忽略本次', value: { ...common, cmd: 'evolve_ignore' } },
  ]
}

/**
 * Should we notify now? respects cooldown and ready.
 */
export async function shouldNotify(bridgeRoot, scoreResult, state, opts = {}) {
  const now = opts.now ?? Date.now()
  // force=评估进化：仍发卡片，即使分不够
  if (opts.force) {
    if (state.cooldownUntil && Date.parse(state.cooldownUntil) > now && !opts.force) {
      /* unreachable */
    }
    return { yes: true, why: 'force' }
  }
  if (!scoreResult.ready) return { yes: false, why: 'not_ready' }
  if (state.cooldownUntil && Date.parse(state.cooldownUntil) > now) {
    return { yes: false, why: 'cooldown', until: state.cooldownUntil }
  }
  if (state.lastNotifyAt) {
    const last = Date.parse(state.lastNotifyAt)
    if (now - last < cooldownMs() && !opts.force) {
      return { yes: false, why: 'cooldown_since_last' }
    }
  }
  // don't spam if same score band recently and user skipped
  if (state.lastUserDecision === 'skip' && state.lastNotifyAt) {
    const last = Date.parse(state.lastNotifyAt)
    if (now - last < cooldownMs() * 2 && !opts.force) {
      return { yes: false, why: 'user_skipped_recently' }
    }
  }
  return { yes: true, why: 'ready' }
}

/**
 * Parse user natural language for evolve decisions.
 * @returns {{ kind: 'agree'|'apply'|'skip'|'none', role?: string }}
 */
export function parseEvolveDecision(text) {
  const t = String(text || '').trim()
  if (!t) return { kind: 'none' }

  if (/^(跳过进化|暂不进化|暂不|跳过|不进化|下次再说)([\s!！.。]*)$/i.test(t) ||
      /^(跳过进化|暂不进化)\b/i.test(t)) {
    return { kind: 'skip' }
  }
  if (/^(应用提案|应用进化|执行apply|apply进化)\b/i.test(t) ||
      /^(应用提案|应用进化)([\s!！.。]*)$/i.test(t)) {
    return { kind: 'apply' }
  }
  const agree = t.match(
    /^(同意进化|进化吧|开始进化|进阶|要进化|可以进化)(?:\s*(管理|产品|AI|leader|pm|ai|全部|all))?/i,
  )
  if (agree) {
    let role = 'all'
    const r = (agree[2] || '').toLowerCase()
    if (r === '管理' || r === 'leader') role = 'leader'
    else if (r === '产品' || r === 'pm') role = 'pm'
    else if (r === 'ai') role = 'ai'
    else if (r === '全部' || r === 'all') role = 'all'
    return { kind: 'agree', role }
  }
  return { kind: 'none' }
}
