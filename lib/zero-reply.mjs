/**
 * 零回复的 owner 诊断行（2026-09-04）。
 *
 * 背景：全平台 trace 普查发现 8-01 起 1958 个终态里 **82 次 replyChars==0**
 * （4.2%），而 usage 里常常明明有上万 output token——模型跑了几十轮工具调用，
 * 最终文本没写出来就被中断。用户那头一片空白，**平台零告警**：没人知道发生过，
 * 只能等用户来反馈（杨平这次就是隔了三周才反馈到）。
 *
 * ## 为什么这个模块只做「给 owner 看的一行」
 *
 * 零回复这件事被三套机制分工，各有各的真源，本模块**不重复任何一套**：
 * - 用户看到什么 → `task-failure.mjs` 的 `presentTaskFailure`（含 network 类）
 * - 摩擦怎么归类统计 → `user-friction.mjs` 的 `classifyFailure` + FRICTION_KINDS
 * - **owner 诊断行** → 这里。因为它要 `usage`（output/turns），
 *   而 usage **只在 trace 层拿得到**：bridge 侧只收得到回复字符串，
 *   runner-worker 是独立进程、连飞书 client 都没有。
 *
 * 归因一律委托 `classifyFailure`，绝不自建第二个分类器——user-friction.mjs
 * 那句「原来这里内联一份、用户那条再抄一份，早晚改歪一边」就是说这个。
 */

import { classifyFailure } from './user-friction.mjs'

/**
 * 组装零回复的 owner 诊断行。纯函数，无 IO、无副作用。
 *
 * @param {object} p
 * @param {unknown} [p.error]      原始错误（字符串或 Error）
 * @param {object|null} [p.usage]  trace 归一 usage（读 output / turns）
 * @param {number|null} [p.durationMs]
 * @param {string} [p.uid]
 * @param {string} [p.model]
 * @param {string} [p.engine]
 * @returns {{kind:string, ownerText:string, outputTokens:number|null, turns:number|null, wasted:boolean}}
 */
export function summarizeZeroReply(p = {}) {
  const raw = String(p.error?.message || p.error || '')
  const kind = classifyFailure(raw)
  const usage = p.usage && typeof p.usage === 'object' ? p.usage : null
  // 「不知道」和「0」是两回事：拿不到就 null，不编数。
  const outputTokens = Number.isFinite(usage?.output) ? usage.output : null
  const turns = Number.isFinite(usage?.turns) ? usage.turns : null
  const sec = Number.isFinite(p.durationMs) ? Math.round(p.durationMs / 1000) : null

  // wasted =「模型真干了活，成果却一个字没送到用户」。这是最该让 owner 一眼
  // 看见的信号：它把「小失败」和「烧了几万 token 打水漂」区分开。
  // 阈值 500 避开「刚起步就挂」——那种算不上浪费。
  const wasted = Boolean(outputTokens && outputTokens > 500)

  const ownerText = [
    `uid=${p.uid || '?'}`,
    `engine=${p.engine || '?'}`,
    `model=${p.model || '?'}`,
    `kind=${kind}`,
    `out_tok=${outputTokens ?? '-'}`,
    `turns=${turns ?? '-'}`,
    `dur=${sec ?? '-'}s`,
    wasted ? 'WASTED' : '',
    `err=${raw.replace(/\s+/g, ' ').slice(0, 160)}`,
  ]
    .filter(Boolean)
    .join(' ')

  return { kind, ownerText, outputTokens, turns, wasted }
}
