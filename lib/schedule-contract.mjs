import crypto from 'node:crypto'

export const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Shanghai'
export const ONCE_SCHEDULE_LATE_WINDOW_MS = 30 * 60_000
export const ONCE_SCHEDULE_MAX_FUTURE_MS = 366 * 24 * 60 * 60_000
export const ONCE_SCHEDULE_MAX_ATTEMPTS = 3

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
    deliveredAt: def.deliveredAt || null,
    messageId: def.messageId || null,
    lastError: def.lastError || null,
  }
}
