import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { createDeliveryOutbox } from '../lib/delivery-outbox.mjs'
import { createTaskSessionLog } from '../lib/task-session-log.mjs'

const ref = (value) => crypto.createHash('sha256').update(String(value || '')).digest('hex').slice(0, 12)
const validDate = (value) => {
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : null
}

async function appIdForUid(usersFile, uid) {
  const registry = JSON.parse(await fs.readFile(usersFile, 'utf8'))
  const user = Array.isArray(registry?.users) ? registry.users.find((item) => String(item?.uid) === uid) : null
  const appId = String(user?.appId || '')
  if (!appId) throw new Error('目标用户尚未绑定 App，无法核对送达 Outbox')
  return appId
}

function selectTask(events, { taskId = '', after = null } = {}) {
  const accepted = events.filter((event) => event.type === 'task_accepted')
  const candidates = accepted
    .filter((event) => !taskId || event.taskId === taskId)
    .filter((event) => after == null || Date.parse(event.ts || '') >= after)
    .filter((event) => event.payload?.source === 'feishu')
    .sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')))
  if (!candidates.length) throw new Error('没有找到符合条件的飞书入站任务')
  return candidates[0].taskId
}

export async function verifyB3({
  uid,
  taskId = '',
  after = null,
  usersRoot,
  usersFile,
  outboxRoot,
  thresholdMs = 120_000,
} = {}) {
  const normalizedUid = String(uid || '').trim()
  if (!normalizedUid) throw new Error('缺少 uid')
  const afterMs = after == null || after === '' ? null : validDate(after)
  if (after != null && after !== '' && afterMs == null) throw new Error('after 必须是合法时间')
  const taskLog = createTaskSessionLog({ usersRoot })
  const events = await taskLog.read(normalizedUid)
  const selectedTaskId = selectTask(events, { taskId: String(taskId || ''), after: afterMs })
  const taskEvents = events.filter((event) => event.taskId === selectedTaskId).sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0))
  const accepted = taskEvents.find((event) => event.type === 'task_accepted')
  const yielded = taskEvents.find((event) => event.type === 'background_yielded')
  const deliveryStarted = taskEvents.find((event) => event.type === 'delivery_started' && event.payload?.kind === 'success')
  const deliveryAcked = taskEvents.find((event) => event.type === 'delivery_acked' && event.payload?.deliveryId === deliveryStarted?.payload?.deliveryId)
  const terminalEvents = taskEvents.filter((event) => ['task_completed', 'task_failed', 'task_cancelled'].includes(event.type))
  const completed = terminalEvents.find((event) => event.type === 'task_completed')
  const appId = await appIdForUid(usersFile, normalizedUid)
  const scope = `${appId}:${normalizedUid}`
  const outbox = createDeliveryOutbox({ root: outboxRoot })
  const deliveries = await outbox.list(scope)
  const delivery = deliveries.find((item) => item.deliveryId === deliveryStarted?.payload?.deliveryId)
  const scopePending = deliveries.filter((item) => ['pending', 'retrying'].includes(item.status)).length
  const ackMessageId = String(deliveryAcked?.payload?.messageId || '')
  const outboxMessageId = String(delivery?.messageId || '')
  const ordered = Boolean(
    accepted && yielded && deliveryStarted && deliveryAcked && completed &&
    accepted.seq < yielded.seq && yielded.seq < deliveryStarted.seq &&
    deliveryStarted.seq < deliveryAcked.seq && deliveryAcked.seq < completed.seq
  )
  const checks = {
    realFeishuInbound: accepted?.payload?.source === 'feishu',
    yieldedAfterThreshold: Number(yielded?.payload?.elapsedMs || 0) >= Number(thresholdMs),
    backgroundCompletion: completed?.payload?.background === true,
    freshCompletionMessage: deliveryStarted?.payload?.background === true && deliveryAcked?.payload?.inline === false,
    feishuAcked: Boolean(ackMessageId),
    outboxAcked: delivery?.status === 'acked' && Boolean(outboxMessageId),
    messageIdConsistent: Boolean(ackMessageId) && ackMessageId === outboxMessageId,
    noPendingDelivery: scopePending === 0,
    eventOrderValid: ordered,
    singleTerminalEvent: terminalEvents.length === 1,
  }
  return {
    ok: Object.values(checks).every(Boolean),
    schemaVersion: 1,
    taskRef: ref(selectedTaskId),
    uidRef: ref(normalizedUid),
    checks,
    evidence: {
      acceptedAt: accepted?.ts || null,
      backgroundYieldedAt: yielded?.ts || null,
      elapsedMs: Number(yielded?.payload?.elapsedMs || 0),
      completedAt: completed?.ts || null,
      durationMs: Number(completed?.payload?.durationMs || 0),
      messageIdPresent: Boolean(ackMessageId),
      messageIdRef: ackMessageId ? ref(ackMessageId) : null,
      outboxStatus: delivery?.status || 'missing',
      scopePending,
      terminalEventCount: terminalEvents.length,
    },
  }
}

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index]
    if (!key.startsWith('--')) continue
    const name = key.slice(2).replace(/-([a-z])/g, (_, char) => char.toUpperCase())
    args[name] = argv[index + 1]
    index += 1
  }
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const result = await verifyB3({
    uid: args.uid,
    taskId: args.taskId,
    after: args.after,
    usersRoot: path.resolve(args.usersRoot || process.env.H_USERS_ROOT || '/srv/h-platform/users'),
    usersFile: path.resolve(args.usersFile || process.env.H_USERS_FILE || '/srv/h-platform/users.json'),
    outboxRoot: path.resolve(args.outboxRoot || process.env.H_DELIVERY_OUTBOX_ROOT || path.join(process.cwd(), 'workspace', '.delivery-outbox')),
    thresholdMs: Number(args.thresholdMs || 120_000),
  })
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  if (!result.ok) process.exitCode = 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${JSON.stringify({ ok: false, error: String(error?.message || error).slice(0, 240) })}\n`)
    process.exitCode = 1
  })
}
