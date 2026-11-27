import crypto from 'node:crypto'
import { incompleteLabel, incompleteStatus } from './incomplete-outcome.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { atomicWriteFile, enqueueFileMutation } from './file-mutation-queue.mjs'
import {
  assertBaseIntakeResult,
  buildBaseIntakePolicy,
  formatTrustedRuntimeStatus,
} from './base-intake-policy.mjs'

const FINAL_STATES = new Set(['completed', 'failed', 'interrupted', 'partial', 'awaiting_confirmation'])
const CLAIMABLE_STATUS = '已排期'
const INTAKE_ENGINES = new Map([
  ['grok', 'Grok'],
  ['kimi', 'Kimi'],
  ['omp', 'OMP'],
])

function one(value) {
  if (Array.isArray(value)) return String(value[0] || '').trim()
  return String(value || '').trim()
}

function cleanText(value, max = 4000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function safeFailure(value) {
  return cleanText(value, 600)
    .replace(/(?:https?|file):\/\/\S+/gi, '[redacted-url]')
    .replace(/(?:bearer|token|secret|authorization)\s*[:=]\s*\S+/gi, '$1=[redacted]')
}

function stableHash(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex')
}

function formatDateTime(timestamp) {
  const date = new Date(timestamp)
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${value.year}-${value.month}-${value.day} ${value.hour}:${value.minute}:${value.second}`
}

function snapshotOf(record) {
  return {
    recordId: String(record?._record_id || ''),
    title: cleanText(record?.标题, 300),
    description: cleanText(record?.['需求 & 问题描述'], 5000),
    expected: cleanText(record?.预期结果, 5000),
    engine: one(record?.执行引擎),
    updatedAt: cleanText(record?.更新时间, 64),
  }
}

function snapshotHash(record) {
  return stableHash(JSON.stringify(snapshotOf(record)))
}

function requestUuid(record) {
  return stableHash(`h-base-intake-v1:${snapshotHash(record)}`).slice(0, 40)
}

function taskIdFor(record, uuid) {
  return `base-${String(record?._record_id || 'unknown').slice(-12)}-${uuid.slice(0, 10)}`.slice(0, 64)
}

function promptFor(record, { policy = buildBaseIntakePolicy(record), trustedContext = null } = {}) {
  const number = cleanText(record?.编号, 64) || '未编号'
  const title = cleanText(record?.标题, 300) || '未命名事项'
  const description = cleanText(record?.['需求 & 问题描述'], 5000)
  const expected = cleanText(record?.预期结果, 5000)
  return [
    '【H 平台 Base Intake Worker 自动任务】',
    `编号：${number}`,
    `标题：${title}`,
    `问题或需求：${description || '未填写'}`,
    `预期结果：${expected || '未填写'}`,
    '',
    '【平台强制执行约束】',
    `- ${policy.readOnly ? '本任务是只读任务，禁止任何写入、修改、创建、删除或发送动作。' : '只执行事项明确要求的动作，不扩大范围。'}`,
    `- ${policy.allowsLarkCli ? '仅在任务确实需要飞书业务数据时调用 lark-cli，并以真实调用审计为准。' : '本任务不是飞书业务资源操作，禁止调用 lark-cli。'}`,
    '- 禁止在结果中输出 uid、App ID、open_id、内部网络地址、凭据、绝对文件路径或管理员私人目录。',
    policy.acceptanceCodes.length
      ? `- 最终结果必须原样包含验收码：${policy.acceptanceCodes.join('、')}`
      : '- 若事项中没有验收码，不得自行编造验收码。',
    policy.requiresRuntimeStatus ? `- ${formatTrustedRuntimeStatus(trustedContext).replace(/\n/g, '\n  ')}` : '',
    '',
    '请使用真实引擎和当前项目环境完成任务。不要要求用户重新发消息测试。',
    '完成后给出：完成内容、验证方法、关键证据、仍需人工决定的事项。',
  ].filter(Boolean).join('\n')
}

function defaultState() {
  return { version: 1, claims: {} }
}

export function parseIntakeTargets(value) {
  if (!String(value || '').trim()) return new Map()
  const parsed = typeof value === 'string' ? JSON.parse(value) : value
  const targets = new Map()
  for (const [rawEngine, rawTarget] of Object.entries(parsed || {})) {
    const engineKey = String(rawEngine || '').trim().toLowerCase()
    const runner = INTAKE_ENGINES.get(engineKey)
    if (!runner || !rawTarget || typeof rawTarget !== 'object') continue
    const appId = String(rawTarget.appId || '').trim()
    const openId = String(rawTarget.openId || '').trim()
    if (!appId || !openId) continue
    targets.set(engineKey, {
      appId,
      openId,
      runner,
      model: cleanText(rawTarget.model || '', 120),
    })
  }
  return targets
}

export function createBaseIntakeWorker({
  adapter,
  stateFile,
  viewId = '',
  getTarget,
  getTrustedContext = null,
  execute,
  intervalMs = 60_000,
  now = () => Date.now(),
  log = () => {},
} = {}) {
  if (!adapter || !stateFile || typeof getTarget !== 'function' || typeof execute !== 'function') {
    throw new Error('base intake worker requires adapter, stateFile, getTarget, and execute')
  }
  let state = defaultState()
  let loaded = false
  let running = false
  let timer = null

  async function load() {
    if (loaded) return state
    try {
      const parsed = JSON.parse(await fs.readFile(stateFile, 'utf8'))
      if (parsed?.version === 1 && parsed?.claims && typeof parsed.claims === 'object') state = parsed
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    loaded = true
    return state
  }

  async function save() {
    await enqueueFileMutation(stateFile, async () => {
      await fs.mkdir(path.dirname(stateFile), { recursive: true, mode: 0o700 })
      await atomicWriteFile(stateFile, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      await fs.chmod(stateFile, 0o600)
    })
  }

  async function setClaim(recordId, patch) {
    const previous = state.claims[recordId] || {}
    state.claims[recordId] = { ...previous, ...patch, updatedAtMs: now() }
    await save()
    return state.claims[recordId]
  }

  async function markInterruptedClaims() {
    for (const [recordId, claim] of Object.entries(state.claims)) {
      if (!['claimed', 'running', 'delivering'].includes(claim?.status)) continue
      const safe = 'Worker 重启时发现未收口执行；为防止重复运行，已停止自动重试并等待人工处理。'
      const fresh = await adapter.getRecord(recordId).catch(() => null)
      if (fresh && one(fresh.当前任务ID) === claim.taskId && one(fresh.状态) === '执行中') {
        await adapter.updateRecord(recordId, {
          状态: '被阻塞',
          实际结果: safe,
          测试与验收证据: '未自动重跑；保留原任务 ID 与执行审计，等待人工决定。',
          验收结论: '未验收',
        }).catch(() => {})
      }
      if (claim.auditRecordId) {
        await adapter.updateAudit(claim.auditRecordId, {
          执行状态: '阻塞',
          完成时间: formatDateTime(now()),
          失败原因: safe,
        }).catch(() => {})
      }
      await setClaim(recordId, { status: 'interrupted', safeError: safe, completedAtMs: now() })
    }
  }

  async function claimOne(candidate, target) {
    const fresh = await adapter.getRecord(candidate._record_id)
    if (!fresh || one(fresh.状态) !== CLAIMABLE_STATUS) return { skipped: 'state-changed' }
    const freshHash = snapshotHash(fresh)
    const previous = state.claims[fresh._record_id]
    if (previous && previous.snapshotHash === freshHash && FINAL_STATES.has(previous.status)) {
      return { skipped: 'already-final' }
    }
    if (previous && previous.snapshotHash === freshHash && !FINAL_STATES.has(previous.status)) {
      return { skipped: 'already-claimed' }
    }
    const uuid = requestUuid(fresh)
    const taskId = taskIdFor(fresh, uuid)
    await setClaim(fresh._record_id, {
      status: 'claimed',
      snapshotHash: freshHash,
      requestUuid: uuid,
      taskId,
      engine: one(fresh.执行引擎),
      auditRecordId: '',
      messageId: '',
      startedAtMs: now(),
    })

    await adapter.updateRecord(fresh._record_id, {
      状态: '执行中',
      当前任务ID: taskId,
      实际结果: 'Base Intake Worker 已认领，正在由真实 Runner 执行。',
    })
    const audit = await adapter.createAudit({
      关联需求: [{ id: fresh._record_id }],
      执行状态: '运行中',
      开始时间: formatDateTime(now()),
      请求UUID: uuid,
      任务ID: taskId,
      Runner: cleanText(target.runner || one(fresh.执行引擎), 80),
      模型: cleanText(target.model || '', 120),
      已送达: false,
      执行摘要: `自动认领 ${cleanText(fresh.编号 || fresh.标题, 120)}`,
    })
    await setClaim(fresh._record_id, { status: 'running', auditRecordId: audit.recordId || '' })

    try {
      const policy = buildBaseIntakePolicy(fresh)
      let trustedContext = null
      if (policy.requiresRuntimeStatus && typeof getTrustedContext === 'function') {
        try {
          trustedContext = await getTrustedContext({ record: fresh, target, policy })
        } catch (error) {
          trustedContext = { error: safeFailure(error?.message || error) }
        }
      }
      const result = await execute({
        target,
        record: fresh,
        policy,
        trustedContext,
        prompt: promptFor(fresh, { policy, trustedContext }),
        requestUuid: uuid,
        taskId,
        validateResult: ({ reply, larkAudit }) => assertBaseIntakeResult({
          policy,
          reply,
          larkAudit,
          trustedContext,
        }),
      })
      assertBaseIntakeResult({
        policy,
        reply: result?.reply || result?.summary,
        larkAudit: result?.larkAudit,
        trustedContext,
      })
      if (!result?.messageId) throw new Error('真实 Runner 已返回，但主动送达没有 Feishu message_id')
      await setClaim(fresh._record_id, { status: 'delivering', messageId: result.messageId })
      const evidence = cleanText(`${result.evidence || `真实 Runner=${result.runner || target.runner || one(fresh.执行引擎)}；Feishu message_id=${result.messageId}`}；Base Intake 验收门=通过`, 4000)
      const summary = cleanText(result.reply || result.summary || '任务完成', 5000)
      if (audit.recordId) {
        await adapter.updateAudit(audit.recordId, {
          执行状态: '成功',
          完成时间: formatDateTime(now()),
          飞书消息ID: result.messageId,
          已送达: true,
          结果摘要: summary,
          测试证据: evidence,
        })
      }
      await adapter.updateRecord(fresh._record_id, {
        状态: '已修复待验收',
        实际结果: summary,
        测试与验收证据: evidence,
        验收结论: '未验收',
      })
      await setClaim(fresh._record_id, { status: 'completed', completedAtMs: now(), evidence })
      log('base intake completed', cleanText(fresh.编号 || fresh._record_id, 80), `message_id=${result.messageId}`)
      return { ok: true, recordId: fresh._record_id, taskId, messageId: result.messageId }
    } catch (error) {
      const status = incompleteStatus(error) || 'failed'
      const safe = safeFailure(incompleteLabel(status) || error?.message || error)
      if (audit.recordId) {
        await adapter.updateAudit(audit.recordId, {
          执行状态: '失败',
          完成时间: formatDateTime(now()),
          已送达: Boolean(error?.messageId),
          飞书消息ID: cleanText(error?.messageId || '', 256),
          失败原因: safe,
        }).catch(() => {})
      }
      await adapter.updateRecord(fresh._record_id, {
        状态: '被阻塞',
        实际结果: incompleteLabel(status) || `自动执行失败：${safe}`,
        测试与验收证据: 'Worker 已记录失败并停止自动重试，避免重复执行。',
        验收结论: '未验收',
      }).catch(() => {})
      await setClaim(fresh._record_id, { status, safeError: safe, completedAtMs: now() })
      log('base intake failed', cleanText(fresh.编号 || fresh._record_id, 80), safe)
      return { ok: false, recordId: fresh._record_id, taskId, error: safe }
    }
  }

  async function tickOnce() {
    if (running) return { skipped: 'busy' }
    running = true
    try {
      await load()
      const listed = await adapter.listRecords({
        viewId,
        limit: 200,
        fields: ['编号', '标题', '需求 & 问题描述', '预期结果', '状态', '执行引擎', '更新时间'],
      })
      const results = []
      for (const candidate of listed.records) {
        if (one(candidate.状态) !== CLAIMABLE_STATUS) continue
        const target = getTarget(one(candidate.执行引擎), candidate)
        if (!target) continue
        results.push(await claimOne(candidate, target))
      }
      return { ok: true, results }
    } finally {
      running = false
    }
  }

  async function start() {
    await load()
    await markInterruptedClaims()
    timer = setInterval(() => void tickOnce().catch((error) => log('base intake tick failed', safeFailure(error))), intervalMs)
    timer.unref?.()
    return tickOnce()
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  function snapshot() {
    const counts = {}
    for (const claim of Object.values(state.claims)) counts[claim.status] = Number(counts[claim.status] || 0) + 1
    return { enabled: true, running, claims: counts }
  }

  return { start, stop, tickOnce, snapshot, _load: load }
}

export { formatDateTime, one, promptFor, requestUuid, snapshotHash }
