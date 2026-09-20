/**
 * Detect and correct runners that detach work into their own background process.
 *
 * The platform owns the 120s foreground-to-background transition. A runner that
 * returns "started / pid / wait for completion" has not completed the task and
 * must not be delivered as a successful final answer.
 */

const DETACHED_TOOL_RE =
  /\b(?:nohup|background|disown|setsid)\b|(?:后台|异步)(?:运行|启动|执行|任务)|(?:^|\s)&(?:\s|$|[;`])|\bpid\s*[=:：]?\s*\d{1,10}\b|\btask[_\s-]?id\s*[=:：]\s*[0-9a-f-]{4,}/i

const STILL_RUNNING_RE =
  /(?:进程|任务|服务).{0,24}(?:运行中|正在运行|尚未完成|还在运行)|(?:完成|结束)后(?:会|将|再|自动)|(?:后续|稍后).{0,32}(?:等待|查看|获取|输出|结果|停止|可停)|(?:已启动|启动成功).{0,48}(?:pid|后台|nohup|background)|(?:可|可以).{0,20}(?:发|用).{0,20}(?:停|停止).{0,24}(?:等|等待)/i

const PERSISTENT_BACKGROUND_INTENT_RE =
  /\b(?:daemon|systemd|pm2|supervisor|tmux|screen)\b|(?:常驻|守护进程)|(?:启动|重启|部署).{0,12}(?:服务|daemon)|(?:服务|daemon).{0,12}(?:后台运行|常驻|启动|重启)|(?:使用|用)\s*(?:nohup|setsid|disown)/i

const DISCUSSION_ONLY_RE =
  /^(?:请)?(?:解释|说明|总结|翻译|审查|分析)(?:一下)?(?:这段|下面|以下|日志|输出|回复|文本)/i

const REMINDER_INTENT_RE =
  /(?:提醒我|提醒\s*(?:Alex|他|她|对方|同事)|到点(?:告诉|通知)我|定时提醒|稍后提醒|过\s*\d+\s*(?:分钟|小时).{0,12}提醒|在.{0,24}(?:提醒|通知)(?:我|Alex|他|她|对方|同事))/i

const SCHEDULE_SUCCESS_RE =
  /(?:已设置|已创建|已安排|会在|将在).{0,40}(?:提醒|通知|定时任务)/i

const SCHEDULE_RECEIPT_RE =
  /\bonce-[0-9a-f-]{8,}\b|提醒编号|"status"\s*:\s*"pending"/i

const SHELL_TIMER_RE = /\b(?:sleep|nohup|at|crontab|cron|disown|setsid)\b|后台脚本/i

export const SELF_BACKGROUND_MAX_CORRECTIONS = 2

/** 平台对「到点提醒意图」的唯一定义——reminder-receipt 对账与本文件的纠偏共用，别各写一份。 */
export function hasReminderIntent(prompt) {
  return REMINDER_INTENT_RE.test(String(prompt || ''))
}

export function hasPersistentBackgroundIntent(prompt) {
  return PERSISTENT_BACKGROUND_INTENT_RE.test(String(prompt || ''))
}

export function detectSelfBackgroundEscape({ prompt, reply } = {}) {
  const source = String(prompt || '').trim()
  const output = String(reply || '').trim()
  if (!source || !output) return { escaped: false, reason: 'empty' }
  if (DISCUSSION_ONLY_RE.test(source) && DETACHED_TOOL_RE.test(source)) {
    return { escaped: false, reason: 'discussion_only' }
  }
  const reminderIntent = REMINDER_INTENT_RE.test(source)
  if (reminderIntent && SHELL_TIMER_RE.test(output)) {
    return { escaped: true, reason: 'reminder_shell_timer' }
  }
  if (reminderIntent && SCHEDULE_SUCCESS_RE.test(output) && !SCHEDULE_RECEIPT_RE.test(output)) {
    return { escaped: true, reason: 'reminder_without_platform_receipt' }
  }
  if (hasPersistentBackgroundIntent(source)) {
    return { escaped: false, reason: 'persistent_background_requested' }
  }
  const detachedTool = DETACHED_TOOL_RE.test(output)
  const stillRunning = STILL_RUNNING_RE.test(output)
  return {
    escaped: detachedTool && stillRunning,
    reason: detachedTool && stillRunning ? 'detached_and_pending' : 'final_or_unrelated',
  }
}

export function buildSelfBackgroundCorrection(originalPrompt, attempt, priorReply = '', reason = '') {
  if (reason === 'reminder_shell_timer' || reason === 'reminder_without_platform_receipt') {
    return [
      '【平台纠偏：未来提醒必须持久化】',
      `上一轮没有取得平台提醒回执（纠偏 ${attempt}/${SELF_BACKGROUND_MAX_CORRECTIONS}）。`,
      '',
      '请立即改用 H 平台提醒工具：',
      '1. 读取 h-reminder skill，并调用 `node "$H_SCHEDULE_CLI" create ...`。',
      '2. recipient=self 表示本人；跨用户提醒必须使用平台已授权的收件人名称，未授权对象不得创建。',
      '3. 禁止 sleep、nohup、&、at、crontab、后台脚本或等待到触发时间。',
      '4. 只有拿到 `once-...` 提醒编号与 pending 状态后，才能回复“已设置”。',
      '5. 工具不可用或创建失败时，明确回复没有创建成功。',
      ...(priorReply
        ? ['', '【上一轮返回（仅用于纠错）】', String(priorReply || '').trim().slice(0, 1500)]
        : []),
      '',
      '【原始任务】',
      String(originalPrompt || '').trim(),
    ].join('\n')
  }
  return [
    '【平台纠偏：禁止执行器自行转后台】',
    `你上一轮返回的是“任务已启动/仍在运行”，不是最终结果（纠偏 ${attempt}/${SELF_BACKGROUND_MAX_CORRECTIONS}）。`,
    '',
    '请按以下顺序处理：',
    '1. 先检查上一轮自行启动的 detached/nohup/background 进程，禁止再启动第二份。',
    '2. 若它仍在运行，直接前台等待或轮询同一份任务直到真实完成；若无法接管，先停止并清理它，再只启动一份前台任务。',
    '3. 禁止再次使用 nohup、后台工具、`&`、disown、setsid，也不要返回 PID、task id 或“稍后完成”。',
    '4. 平台会在 120 秒后自动转后台并负责最终送达；你必须等拿到真实最终结果并验证后再回复。',
    ...(priorReply
      ? [
          '',
          '【上一轮返回（仅用于接管同一任务）】',
          String(priorReply || '').trim().slice(0, 1500),
        ]
      : []),
    '',
    '【原始任务】',
    String(originalPrompt || '').trim(),
  ].join('\n')
}

export async function runWithSelfBackgroundGuard({
  prompt,
  execute,
  log = () => {},
  maxCorrections = SELF_BACKGROUND_MAX_CORRECTIONS,
} = {}) {
  if (typeof execute !== 'function') throw new TypeError('execute must be a function')
  const originalPrompt = String(prompt || '')
  let nextPrompt = originalPrompt
  let lastReply = ''
  for (let correction = 0; correction <= maxCorrections; correction += 1) {
    lastReply = String(await execute(nextPrompt) || '')
    const detection = detectSelfBackgroundEscape({ prompt: originalPrompt, reply: lastReply })
    if (!detection.escaped) return lastReply
    if (correction >= maxCorrections) {
      const err = new Error('runner repeatedly detached the task instead of returning a final result')
      err.code = 'SELF_BACKGROUND_ESCAPE_EXHAUSTED'
      throw err
    }
    const attempt = correction + 1
    log('self-background escape corrected', `attempt=${attempt}/${maxCorrections}`)
    nextPrompt = buildSelfBackgroundCorrection(originalPrompt, attempt, lastReply, detection.reason)
  }
  return lastReply
}
