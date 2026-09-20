/**
 * 提醒回执对账（2026-09-20）。
 *
 * 事故：09-18 20:00 张雨琦要「星期日早上 9 点提醒陈川」，Bot 调了 h-schedule create，
 * 控制面 400（每人最多 5 个），Bot 的回复既无 once- 编号也没说失败，用户以为设好了，
 * 周日 9 点什么都没发生。self-background-guard 只按措辞判「声称已设置」，Bot 换个
 * 说法就漏；这里改按**平台自己的观测**：网关账本里本任务有没有成功的 create。
 *
 * 与 lark-audit 的 A 方案同一原则：只拼进发送载荷，不改 reply 本身；不判 Bot 撒没撒谎，
 * 把平台看见的事实摆出来。
 */
import { hasReminderIntent } from './self-background-guard.mjs'

// 「没调用工具」这一支才要求时间线索：「提醒我一下这份文档的要点」也命中
// REMINDER_INTENT_RE，但不是到点提醒，不该贴平台提示。调了工具却失败的那支
// 不需要——Bot 自己已经把它当提醒处理了。
const TIME_CUE_RE =
  /\d{1,2}\s*[:：]\s*\d{2}|\d+\s*点|点钟|早上|上午|中午|下午|晚上|今晚|凌晨|明天|后天|今天|星期|周[一二三四五六日天末]|下周|下个月|月底|(?:过|等)\s*\d+\s*(?:分钟|小时|天)|\d+\s*(?:分钟|小时|天)(?:后|之后|以后)|到点|定时|稍后/

function stripControlPrefix(message) {
  // control-client 把上游错误包成「control /internal/schedule-action: <原因>」，用户只需要原因。
  return String(message || '').replace(/^control\s+\S+:\s*/, '').trim()
}

/**
 * @param {{ ledger?: Array<{action:string, ok:boolean, id?:string|null, error?:string}>, prompt?: string }} input
 * @returns {string} 空串 = 不附加
 */
export function resolveReminderFactLine({ ledger = [], prompt = '' } = {}) {
  if (!hasReminderIntent(prompt)) return ''
  const creates = (Array.isArray(ledger) ? ledger : []).filter((entry) => entry && entry.action === 'create')
  if (creates.some((entry) => entry.ok && entry.id)) return ''
  const failed = creates.filter((entry) => !entry.ok)
  if (failed.length) {
    const reason = stripControlPrefix(failed[failed.length - 1].error).slice(0, 160) || '未知原因'
    return `⚠️ 平台记录：本次调用了提醒工具但没有创建成功（${reason}）。当前没有任何待触发的提醒，请处理后重新发起。`
  }
  if (!TIME_CUE_RE.test(String(prompt || ''))) return ''
  return '⚠️ 平台记录：本次没有创建任何持久提醒（未调用平台提醒工具）。到点提醒只认平台回执 once- 编号，如需提醒请重新发起。'
}
