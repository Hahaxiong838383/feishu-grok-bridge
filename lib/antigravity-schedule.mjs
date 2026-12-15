import { chmod, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { runSeatTurn } from './antigravity-acp.mjs'
import { scheduledPrompt } from './schedule-runner.mjs'
import { applyTaskHints } from './task-hints.mjs'

// The work-hour grant belongs to the reviewed definition, including its prompt,
// destination and cadence. Editing it requires reviewing the business grant.
const hoursDefinition = 'bc98a7a5974fb1eab626b7a67dd2c7b6158ae5b9'
export async function resolveSeatSchedule(prompt, options, config, fetchSchedules) {
  const ticket = options.seatSchedule
  if (!ticket || !fetchSchedules || options.chatId !== 'proactive:schedule' ||
      options.seatDelivery || options.seatInputs?.length || options.historyText || options.recallText ||
      !/^ou_[\w-]+$/.test(config.boundOpenId || '') || ticket.recipient !== config.boundOpenId ||
      !Number.isSafeInteger(ticket.startedAt) || !Number.isFinite(Date.parse(ticket.firedAt))) {
    throw new Error('无法核对定时任务的本人席位')
  }
  const { schedules } = await fetchSchedules()
  const def = schedules.find(row => row.uid === config.uid && row.appId === config.appId &&
    row.openId === ticket.recipient && row.receiveId === ticket.recipient && row.recipient === 'self' &&
    row.recipientUid === config.uid && row.receiveIdType === 'open_id' && row.actionType === 'proactive_task' &&
    row.kind === 'daily' && row.enabled === true && row.status === 'active' && row.defHash === ticket.hash)
  if (!def || options.sessionKey !== `sched:${def.uid}:${def.name}` ||
      options.runnerTaskId !== `sched-${def.uid}-${def.defHash.slice(0,32)}-${ticket.startedAt}` ||
      applyTaskHints(scheduledPrompt(def.name,ticket.firedAt,def.prompt),process.env,'antigravity').prompt !== prompt) {
    throw new Error('定时任务已变更或与当前席位不符')
  }
  const fired = Date.parse(ticket.firedAt)
  const local = new Date(fired + 8 * 3600000).toISOString()
  if (fired < ticket.startedAt || fired > Date.now() + 1000 ||
      local.slice(11,16) < def.hhmm || def.timezone !== 'Asia/Shanghai') {
    throw new Error('定时任务不在已配置的执行时段')
  }
  if (def.defHash === hoursDefinition) return { kind:'hours', firedAt:ticket.firedAt }
  if (def.name === '链路自检' && def.defHash === '705d4e7e6cfc6bdaa6c9b1a6cad96bc758fc5a58') return { kind:'self-check', instruction:def.prompt }
  throw new Error('该定时任务尚未绑定本人的 Antigravity 席位')
}

// Interactive seat rules tell the model to inspect files and discover tools. A
// scheduled text turn has its complete input already, so give it a fresh cwd.
export async function runScheduledText({work, instruction, turn = runSeatTurn, ...options}) {
  const dir = await mkdtemp(path.join(work, 'scheduled-text-'))
  try {
    await chmod(dir, 0o750)
    const result = await turn({
      ...options,
      cwd: '/work/' + path.basename(dir),
      previousId: null,
      servers: [],
      review: async () => false,
      timeoutMs: 120000,
      prompt: '本轮只需根据下文直接输出文字。无需读取工作区、查找 Skill 或调用工具。\n' + instruction,
    })
    return result.text
  } finally {
    await rm(dir, {recursive:true, force:true})
  }
}
