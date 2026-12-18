import { readActiveSeatUser } from './antigravity-seat-user.mjs'
import { grokTurnLimits } from './grok-session.mjs'
import { KIMI_MAX_RUN_MS, KIMI_MODEL_ALIAS } from './kimi-model.mjs'
import { taskTimeoutsByLevel } from './task-budget.mjs'

const names = { grok: 'Grok', kimi: 'Kimi', zhipu: 'GLM（智谱）', minimax: 'MiniMax', antigravity: 'Antigravity' }

function duration(ms) {
  if (ms === 0) return '0 毫秒'
  if (ms % 60_000 === 0) return ms / 60_000 + ' 分钟'
  if (ms % 1000 === 0) return ms / 1000 + ' 秒'
  return ms + ' 毫秒'
}

export async function buildHelpCard(ctx, cred, controls, debounceMs, readSeat = readActiveSeatUser) {
  const engine = ctx.engine || 'grok'
  const name = names[engine] || engine
  const params = []
  if (engine === 'antigravity') {
    try {
      const seat = await readSeat({ uid: ctx.uid, executionSite: ctx.executionSite, appId: cred.appId, boundOpenId: cred.openId })
      params.push('模型偏好：' + (seat.antigravityModelPreference || '跟随官方 CLI 当前会话'))
    } catch {
      params.push('模型偏好：暂时无法读取当前席位配置')
    }
    params.push('席位内工作区：`/h-workspace`（只读），任务输出目录：`./artifacts/`')
  } else if (engine === 'kimi') {
    params.push('模型：' + KIMI_MODEL_ALIAS)
  } else if (engine === 'grok') {
    const { fullTurns, shortTurns } = grokTurnLimits()
    if (ctx.kind === 'user' && ctx.executionSite === 'dev198')
      params.push('本人私聊发 /mode 查看执行模式，可选 Default、Accept Edits、Plan 或 Turbo。')
    params.push('首轮最大轮数：常规 ' + fullTurns + '，短问 ' + shortTurns)
  }

  const budgets = taskTimeoutsByLevel()
  const levels = { light: '轻量', standard: '常规', heavy: '复杂', extreme: '超长' }
  const times = Object.entries(levels).map(([key, label]) =>
    label + ' ' + duration(engine === 'kimi' ? Math.min(budgets[key], KIMI_MAX_RUN_MS) : budgets[key]))
  params.push('单轮超时预算：' + times.join('，'), '普通文本合并等待：' + duration(debounceMs))
  return {
    title: '🛠 执行型 ' + name + (ctx.roleEnabled ? ' · 方案 L' : ''),
    template: 'blue',
    body: [controls, ...params].join('\n'),
  }
}
