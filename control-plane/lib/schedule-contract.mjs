import crypto from 'node:crypto'

export const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Shanghai'
export const ONCE_SCHEDULE_LATE_WINDOW_MS = 30 * 60_000
export const ONCE_SCHEDULE_MAX_FUTURE_MS = 366 * 24 * 60 * 60_000
export const ONCE_SCHEDULE_MAX_ATTEMPTS = 3

/**
 * 名额分池（2026-09-20）：每日任务与一次性提醒各自 20 个。
 * 此前两类共用 5 个：装了 3 条晨报的人只剩 2 个提醒位——09-18 20:02 张雨琦真机
 * 撞到「每人最多 5 个」被 400，Bot 没转告，用户以为周日 9 点的提醒设好了。
 * 两个入口（/internal/schedule-action 与 /api/schedule-save）必须共用下面的计数器，
 * 别再各算各的——两处各自 filter 一遍就是「同一口径两处重算」的老坑。
 */
export const DAILY_SCHEDULE_CAP = 20
export const ONCE_SCHEDULE_CAP = 20
export const TERMINAL_SCHEDULE_STATUSES = Object.freeze(['delivered', 'failed', 'missed', 'cancelled'])

export function isActiveSchedule(def = {}) {
  return def.enabled !== false && !TERMINAL_SCHEDULE_STATUSES.includes(def.status)
}

/** 按池计数：{ daily, once }。只数启用中且未到终态的。 */
export function countActiveSchedules(list = []) {
  const counts = { daily: 0, once: 0 }
  for (const def of Array.isArray(list) ? list : []) {
    if (!isActiveSchedule(def)) continue
    counts[scheduleKind(def) === 'once' ? 'once' : 'daily'] += 1
  }
  return counts
}

export function scheduleCapFor(kind) {
  return kind === 'once' ? ONCE_SCHEDULE_CAP : DAILY_SCHEDULE_CAP
}

/**
 * 名额满的报错文案。cli 面（Bot 通过 h-schedule 调用）带释放名额的动作，
 * console 面（用户后台表单）不提 CLI。两处文案都必须说清「本次没有创建」——
 * 09-18 的事故就是失败原因没被转述。
 */
export function scheduleCapError(kind, { surface = 'cli' } = {}) {
  const cap = scheduleCapFor(kind)
  const noun = kind === 'once' ? '待触发的一次性提醒' : '启用中的每日任务'
  const head = `每人最多 ${cap} 个${noun}，本次没有创建`
  if (surface === 'console') return `${head}；请先停用或删除不用的任务`
  return `${head}；用 h-schedule list 查看、h-schedule cancel --id <编号> 释放名额后再试`
}

const NAME_RE = /^[\u4e00-\u9fa5A-Za-z0-9_-]{1,20}$/
const ISO_WITH_ZONE_RE = /(?:Z|[+-]\d{2}:\d{2})$/

export function scheduleKind(def = {}) {
  return def.kind === 'once' ? 'once' : 'daily'
}

export function scheduleKey(def = {}) {
  if (scheduleKind(def) === 'once') return `${def.uid || ''}:once:${def.id || ''}`
  return `${def.uid || ''}:daily:${def.name || ''}`
}

export function validateTimezone(value) {
  const timezone = String(value || DEFAULT_SCHEDULE_TIMEZONE).trim()
  try {
    new Intl.DateTimeFormat('zh-CN', { timeZone: timezone }).format(new Date(0))
  } catch {
    throw new Error('timezone 必须是有效的 IANA 时区')
  }
  return timezone
}

export function normalizeOnceScheduleInput(input = {}, { nowMs = Date.now() } = {}) {
  const name = String(input.name || '一次提醒').trim()
  if (!NAME_RE.test(name)) throw new Error('任务名 1-20 字（中英文/数字/-_）')

  const prompt = String(input.prompt ?? input.content ?? '').trim()
  if (!prompt || prompt.length > 2000) throw new Error('提醒内容 1-2000 字')

  const recipient = String(input.recipient || 'self').trim()
  if (!recipient || recipient.length > 64 || /[\r\n]/.test(recipient)) {
    throw new Error('recipient 必须是 1-64 字的本人或授权收件人')
  }

  const runAtRaw = String(input.runAt || '').trim()
  if (!ISO_WITH_ZONE_RE.test(runAtRaw)) throw new Error('runAt 必须包含明确时区，例如 +08:00')
  const runAtMs = Date.parse(runAtRaw)
  if (!Number.isFinite(runAtMs)) throw new Error('runAt 不是有效时间')
  if (runAtMs <= nowMs) throw new Error('runAt 必须晚于当前时间')
  if (runAtMs - nowMs > ONCE_SCHEDULE_MAX_FUTURE_MS) throw new Error('runAt 最多可设置到 366 天内')

  return {
    kind: 'once',
    name,
    prompt,
    runAt: new Date(runAtMs).toISOString(),
    timezone: validateTimezone(input.timezone),
    recipient,
    sendAs: 'bot',
    actionType: 'reminder',
    enabled: true,
    status: 'pending',
  }
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

/**
 * 晨报送达 watchdog（2026-09-04 · 方案 A）：任务名看起来是「要送出去的报告」时，
 * expectDelivery 默认开——存量用户迁移和新增用户建「晨报」都零配置吃到保护；
 * 显式传值永远优先。判据词有意从窄：宁漏（可手动勾）勿滥（清垃圾类补发=骚扰）。
 */
const REPORTISH_NAME_RE = /晨报|日报|周报|月报|简报|早报|晚报|速报/
/**
 * 检查/条件型任务：名字里带「闸/检查/审批/补发…」的多半**设计上就不一定发消息**
 * （"晨报发了没？没发就补" —— 正常路径下零发送是对的）。给它们默认 expectDelivery
 * 会让送达 watchdog 把「正确地没发」当成「没能送达」：白补跑一次、再给用户发一张
 * 「没能送达」的橙卡。2026-09-05 真机：张雨琦「晨报补发闸」09:15 就这么误报了，
 * 而她真正的「晨报」08:45 早已确认送达（sends=1）。
 * 优先级：命中 GATE 就 false，哪怕也命中了 REPORTISH。
 */
const GATE_NAME_RE = /闸|检查|巡检|审批|校验|核对|补发|监控|提醒|确认|对账|复核|勿动|测试/

/**
 * v1.67.1（2026-09-05）：**启发式退役，默认一律 false**。
 *
 * 两天两次误报把这个默认值打死了：
 * - 「晨报补发闸」（检查型，正常路径零发送）——加了 GATE 排除词
 * - 「晨报」（刘晨，**平台发卡型**：grok 只生成文本，由平台 sendCard 送达，全程不碰
 *   lark-cli，audit 永远是零）——名字就叫「晨报」，任何按名字的启发式都救不了
 * 而它真正保护住的，只有张雨琦那一个「grok 自己调 lark-cli 发」的 A 型晨报。
 * A 型 / B 型从名字上**不可区分**，只能靠历史 audit 或用户明说。所以：
 * 默认 false，watchdog 白名单式开启（UI 勾选 / 显式传 expectDelivery=true）。
 * 误报的代价（白补跑 + 给用户发「没送达」卡 + owner 告警）远高于漏报。
 *
 * REPORTISH / GATE 两个正则保留仅作 UI 提示与历史参考，不再参与默认值。
 */
export function defaultExpectDelivery(name) {
  void name
  return false
}

/** 供 UI 判断「这名字像不像需要主动发送的报类」做**提示**用，不决定默认值。 */
export function looksLikeReportName(name) {
  const n = String(name || '')
  return REPORTISH_NAME_RE.test(n) && !GATE_NAME_RE.test(n)
}

/** 布尔归一：HTML 表单会传字符串 'true'/'false'，机器通道传真布尔。 */
export function normalizeExpectDelivery(value, name) {
  if (value === undefined || value === null || value === '') return defaultExpectDelivery(name)
  if (value === 'false' || value === '0') return false
  return Boolean(value === true || value === 'true' || value === '1' || value === 1)
}

/**
 * H-0094（2026-08-12）：daily 任务此前只有执行语义没有 bot 侧创建面——租户 bot
 * 被迫用引擎自带 scheduled task（进程退出即灭，「定时任务又丢了」死循环）。
 * daily 用 store.saveSchedule 的 upsert-by-name 语义：同名=覆盖更新（改时间/
 * 改内容重建同名即可）。recipient 先只放本人——once 的跨用户授权体系是按
 * 单次触达设计的，daily 长期任务的跨用户语义（对方能否取消、离职回收）没
 * 想清楚之前不开这个口。
 */
export function normalizeDailyScheduleInput(input = {}) {
  const name = String(input.name || '每日任务').trim()
  if (!NAME_RE.test(name)) throw new Error('任务名 1-20 字（中英文/数字/-_）')

  const prompt = String(input.prompt ?? input.content ?? '').trim()
  if (!prompt || prompt.length > 2000) throw new Error('任务内容 1-2000 字')

  const hhmm = String(input.hhmm || '').trim()
  if (!HHMM_RE.test(hhmm)) throw new Error('hhmm 必须是 HH:MM（24 小时制）')

  const recipient = String(input.recipient || 'self').trim()
  if (recipient !== 'self') throw new Error('每日任务目前只支持发给本人（recipient=self）')

  return {
    kind: 'daily',
    name,
    prompt,
    hhmm,
    timezone: validateTimezone(input.timezone),
    recipient: 'self',
    sendAs: 'bot',
    actionType: 'proactive_task',
    // 晨报送达 watchdog：期望任务通过 Bot 真实发出消息（判据=lark-audit 记录）
    expectDelivery: normalizeExpectDelivery(input.expectDelivery, name),
    enabled: true,
    status: 'active',
  }
}

export function newDailySchedule(input = {}, opts = {}) {
  const normalized = normalizeDailyScheduleInput(input)
  const nowIso = new Date(opts.nowMs ?? Date.now()).toISOString()
  return {
    id: `daily-${crypto.randomUUID()}`,
    ...normalized,
    createdBy: 'agent_tool',
    createdAt: nowIso,
    updatedAt: nowIso,
  }
}

export function newOnceSchedule(input = {}, opts = {}) {
  const normalized = normalizeOnceScheduleInput(input, opts)
  const nowIso = new Date(opts.nowMs ?? Date.now()).toISOString()
  const recipient = opts.resolvedRecipient || null
  return {
    id: `once-${crypto.randomUUID()}`,
    ...normalized,
    ...(recipient
      ? {
          recipient: recipient.recipient,
          recipientUid: recipient.recipientUid,
          recipientName: recipient.recipientName,
          receiveId: recipient.receiveId,
          receiveIdType: recipient.receiveIdType,
        }
      : {}),
    createdBy: 'agent_tool',
    createdAt: nowIso,
    updatedAt: nowIso,
  }
}

export function scheduleDefinitionHashInput(def = {}) {
  return [
    scheduleKind(def),
    def.id || '',
    def.name || '',
    def.hhmm || '',
    def.runAt || '',
    def.timezone || '',
    def.prompt || '',
    def.recipient || '',
    def.recipientUid || '',
    def.receiveId || '',
    def.receiveIdType || '',
    def.sendAs || '',
    def.actionType || '',
    def.enabled !== false,
  ].join('|')
}

export function publicSchedule(def = {}) {
  return {
    id: def.id || null,
    kind: scheduleKind(def),
    name: String(def.name || ''),
    hhmm: def.hhmm || null,
    runAt: def.runAt || null,
    timezone: def.timezone || DEFAULT_SCHEDULE_TIMEZONE,
    prompt: String(def.prompt || ''),
    recipient: def.recipient || 'self',
    recipientUid: def.recipientUid || null,
    recipientName: def.recipientName || null,
    receiveIdType: def.receiveIdType || (def.recipient === 'self' ? 'open_id' : null),
    sendAs: def.sendAs || 'bot',
    status: def.status || (def.enabled === false ? 'cancelled' : 'active'),
    enabled: def.enabled !== false,
    createdAt: def.createdAt || null,
    updatedAt: def.updatedAt || null,
    expectDelivery: def.expectDelivery === true,
    deliveredAt: def.deliveredAt || null,
    messageId: def.messageId || null,
    lastError: def.lastError || null,
  }
}
