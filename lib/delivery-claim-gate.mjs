/**
 * P0 · 交付声明门禁（2026-08-03，川哥拍板「靠代码不靠提示词」）。
 *
 * 背景：larkAudit 的 A 方案只在「有飞书调用」时附事实行，零调用静默——而
 * 「零调用 + 回复声称已完成」恰是最恶性的假完成形态（真机两例：Bot 一次
 * lark-cli 都没调，却回「已写完/已调整」，用户看不到任何反证）。
 *
 * 本模块只做一件事：判定「这轮该不该把审计事实摆给用户」。
 * 沿用 A 方案哲学——**只陈述事实，不下"撒谎"结论**：零调用被披露时用户看到的
 * 是「本次未调用任何飞书命令」这句真话，与 Bot 的「已完成」对照自明。
 * 误报（纯聊天里提到"已完成"）的代价只是多一行真话，不误导，故正则宁可偏松。
 */

/** 中文交付声明检测：第一人称完成态动作。句级语义不做（不可靠），词级偏召回。 */
const CLAIM_PATTERNS = [
  // (?:批量|全部)? —— 2026-08-03 真机：「已批量更新为进行中」不带这个前缀组就漏
  // （同步义务：ops/hooks/stop-verify.mjs 的 CLAIM_PATTERNS 抄自这里）
  /已(?:经)?(?:为你|帮你|给你)?(?:批量|全部)?(?:完成|写入|创建|更新|修改|调整|排序|保存|提交|发送|上传|录入|同步|归档|部署|配置|设置|添加|删除|移动|重命名)/,
  /(?:完成|搞定|弄好|做好|写好|改好|建好|填好|排好)了/,
  /已按.{0,20}(?:排|改|建|写|填|调)/,
  /(?:文档|表格|记录|字段|视图|任务|卡片)已(?:就绪|生成|创建|更新)/,
]

export function detectDeliveryClaim(text) {
  const s = String(text || '')
  if (!s) return false
  return CLAIM_PATTERNS.some((re) => re.test(s))
}

/**
 * 决定本轮要附的审计事实行（string | null）。
 * - 无审计句柄/采集失败 → null（能力不在，不装在）
 * - 审计被篡改（tampered）→ 无条件披露（异常本身就是必须让用户知道的事实）
 * - 有飞书调用 → 照旧披露（A 方案原行为）
 * - 零调用 + 回复含交付声明 → 披露「本次未调用任何飞书命令」（P0 新增 B 分支）
 * - 零调用 + 纯聊天 → 静默（不加噪音，A 方案原行为）
 */
export function resolveLarkFactLine({ audited, reply, formatFactLine }) {
  if (!audited || typeof formatFactLine !== 'function') return null
  if (audited.tampered) return formatFactLine(audited)
  if ((audited.calls?.length || 0) > 0) return formatFactLine(audited)
  if (detectDeliveryClaim(reply)) return formatFactLine(audited)
  return null
}
