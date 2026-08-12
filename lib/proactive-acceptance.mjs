import fs from 'node:fs/promises'
import path from 'node:path'
import { atomicWriteFile, enqueueFileMutation } from './file-mutation-queue.mjs'
import { boundedRequestId } from './runner-rpc.mjs'

function safeText(value, max = 120) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function validateRequest(input) {
  if (Number(input?.version) !== 1) throw new Error('unsupported proactive acceptance request')
  const requestId = safeText(input.requestId, 64)
  if (!/^[A-Za-z0-9_.-]{4,64}$/.test(requestId)) throw new Error('invalid proactive acceptance requestId')
  const probes = (Array.isArray(input.probes) ? input.probes : []).slice(0, 16).map((probe, index) => ({
    id: safeText(probe?.id || `probe-${index + 1}`, 64),
    botLabel: safeText(probe?.botLabel || `测试 Bot ${index + 1}`, 80),
    appId: safeText(probe?.appId, 80),
    openId: safeText(probe?.openId, 120),
    prompt: String(probe?.prompt || '').slice(0, 12_000),
    model: safeText(probe?.model, 120),
    expectText: String(probe?.expectText || '').slice(0, 160),
  }))
  if (probes.length < 2) throw new Error('proactive acceptance requires at least two probes')
  if (probes.some((probe) => !probe.id || !probe.appId || !probe.openId || !probe.prompt)) {
    throw new Error('invalid proactive acceptance probe')
  }
  if (new Set(probes.map((probe) => probe.id)).size !== probes.length) {
    throw new Error('duplicate proactive acceptance probe id')
  }
  return { version: 1, requestId, probes }
}

export function createProactiveAcceptanceRunner({
  requestFile,
  resultFile,
  getHandle,
  intervalMs = 2_000,
  now = () => Date.now(),
  log = () => {},
} = {}) {
  if (!requestFile || !resultFile || typeof getHandle !== 'function') {
    throw new Error('proactive acceptance requires requestFile, resultFile, and getHandle')
  }
  const processingFile = `${requestFile}.processing`
  let running = false
  let timer = null
  let last = null

  async function writeResult(result) {
    await enqueueFileMutation(resultFile, async () => {
      await fs.mkdir(path.dirname(resultFile), { recursive: true, mode: 0o700 })
      await atomicWriteFile(resultFile, `${JSON.stringify(result, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      await fs.chmod(resultFile, 0o600)
    })
    last = result
  }

  async function recoverInterrupted() {
    try {
      const request = validateRequest(JSON.parse(await fs.readFile(processingFile, 'utf8')))
      await writeResult({
        version: 1,
        requestId: request.requestId,
        status: 'interrupted',
        completedAt: new Date(now()).toISOString(),
        note: 'Bridge 重启时发现未收口验收请求；为防重复主动发送，已停止自动重跑。',
        probes: [],
      })
      await fs.rm(processingFile, { force: true })
      return true
    } catch (error) {
      if (error?.code !== 'ENOENT') log('proactive acceptance recovery fail', safeText(error?.message || error))
      return false
    }
  }

  async function runOnce() {
    if (running) return { skipped: 'busy' }
    running = true
    try {
      let request
      try {
        await fs.rename(requestFile, processingFile)
        request = validateRequest(JSON.parse(await fs.readFile(processingFile, 'utf8')))
      } catch (error) {
        if (error?.code === 'ENOENT') return { skipped: 'no-request' }
        await fs.rm(processingFile, { force: true }).catch(() => {})
        throw error
      }

      let grantSequence = 0
      const results = await Promise.all(request.probes.map(async (probe) => {
        const handle = getHandle(probe.appId)
        if (!handle?.runProactiveTask || handle.health?.connected === false) {
          return { id: probe.id, botLabel: probe.botLabel, ok: false, error: 'Bot 未连接或不支持主动任务' }
        }
        let granted = null
        try {
          const result = await handle.runProactiveTask({
            prompt: probe.prompt,
            receiveId: probe.openId,
            receiveIdType: 'open_id',
            title: `公平调度验收 · ${probe.botLabel} · ${probe.id}`,
            failureTitle: `公平调度验收失败 · ${probe.botLabel} · ${probe.id}`,
            source: 'operator',
            sessionKey: `accept:${request.requestId}:${probe.id}`,
            taskId: `accept-${request.requestId}-${probe.id}`.slice(0, 128),
            // requestId(≤64)+probe.id(≤64) 拼起来超 50，旧 slice 会把 probe.id 切光
            // → 同请求内多探针同键 → RPC 重放让后续探针拿到首个探针的缓存回复。
            requestUuid: boundedRequestId(`accept-${request.requestId}-${probe.id}`),
            model: probe.model,
            onLeaseGranted: ({ waitedMs }) => {
              granted = { order: ++grantSequence, waitedMs: Math.max(0, Number(waitedMs) || 0) }
            },
          })
          return {
            id: probe.id,
            botLabel: probe.botLabel,
            ok: true,
            grantOrder: granted?.order || 0,
            waitedMs: granted?.waitedMs || 0,
            messageId: safeText(result?.messageId, 256),
            expectedMatched: probe.expectText ? String(result?.reply || '').includes(probe.expectText) : null,
          }
        } catch (error) {
          return {
            id: probe.id,
            botLabel: probe.botLabel,
            ok: false,
            grantOrder: granted?.order || 0,
            waitedMs: granted?.waitedMs || 0,
            messageId: safeText(error?.messageId, 256),
            error: safeText(error?.message || error, 200),
          }
        }
      }))
      const result = {
        version: 1,
        requestId: request.requestId,
        status: results.every((probe) => probe.ok && probe.messageId && probe.expectedMatched !== false)
          ? 'completed'
          : 'failed',
        completedAt: new Date(now()).toISOString(),
        probes: results.sort((left, right) => (left.grantOrder || 999) - (right.grantOrder || 999)),
      }
      await writeResult(result)
      await fs.rm(processingFile, { force: true })
      log('proactive acceptance finished', request.requestId, result.status, `probes=${results.length}`)
      return result
    } finally {
      running = false
    }
  }

  async function start() {
    await recoverInterrupted()
    timer = setInterval(() => void runOnce().catch((error) => log('proactive acceptance fail', safeText(error?.message || error))), intervalMs)
    timer.unref?.()
    return runOnce()
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  function snapshot() {
    return { enabled: true, running, lastStatus: last?.status || null, lastProbeCount: last?.probes?.length || 0 }
  }

  return { start, stop, runOnce, recoverInterrupted, snapshot }
}

export { validateRequest }
