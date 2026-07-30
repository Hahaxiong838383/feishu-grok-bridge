import fs from 'node:fs/promises'
import path from 'node:path'
import { atomicWriteFile, enqueueFileMutation } from './file-mutation-queue.mjs'

function safeText(value, max = 160) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function validateRequest(input) {
  if (Number(input?.version) !== 1) throw new Error('unsupported evolve acceptance request')
  const requestId = safeText(input.requestId, 64)
  if (!/^[A-Za-z0-9_.-]{4,64}$/.test(requestId)) throw new Error('invalid evolve acceptance requestId')
  const role = ['leader', 'pm', 'ai', 'all'].includes(input?.role) ? input.role : 'all'
  const action = safeText(input?.action || 'evolve_detail', 32)
  if (action !== 'evolve_detail') throw new Error('evolve acceptance only permits detail action')
  return { version: 1, requestId, role, action }
}

export function createEvolveCardAcceptanceRunner({
  requestFile,
  resultFile,
  getOwnerHandle,
  intervalMs = 2_000,
  now = () => Date.now(),
  log = () => {},
} = {}) {
  if (!requestFile || !resultFile || typeof getOwnerHandle !== 'function') {
    throw new Error('evolve acceptance requires requestFile, resultFile, and getOwnerHandle')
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
        note: 'Bridge 重启时发现未收口的 Owner 卡片验收；为防重复主动发送，已停止自动重跑。',
      })
      await fs.rm(processingFile, { force: true })
      return true
    } catch (error) {
      if (error?.code !== 'ENOENT') log('evolve acceptance recovery fail', safeText(error?.message || error))
      return false
    }
  }

  async function runOnce() {
    if (running) return { skipped: 'busy' }
    running = true
    let requestId = ''
    try {
      let request
      try {
        await fs.rename(requestFile, processingFile)
        request = validateRequest(JSON.parse(await fs.readFile(processingFile, 'utf8')))
        requestId = request.requestId
      } catch (error) {
        if (error?.code === 'ENOENT') return { skipped: 'no-request' }
        await fs.rm(processingFile, { force: true }).catch(() => {})
        throw error
      }

      const owner = getOwnerHandle()
      if (!owner?.sendEvolveAdvice || !owner?.triggerEvolveCardAction || owner.health?.connected === false) {
        throw new Error('Owner Bot 未连接或不支持进化卡验收')
      }
      const advice = await owner.sendEvolveAdvice({ role: request.role, force: true })
      if (!advice?.messageId || !advice?.decisionId) throw new Error('Owner 建议卡发送失败')
      const detail = await owner.triggerEvolveCardAction({
        cmd: request.action,
        decisionId: advice.decisionId,
        role: request.role,
      })
      if (!detail?.messageId) throw new Error('Owner 详情回调卡发送失败')
      const result = {
        version: 1,
        requestId: request.requestId,
        status: 'completed',
        completedAt: new Date(now()).toISOString(),
        decisionId: advice.decisionId,
        adviceMessageId: safeText(advice.messageId, 256),
        detailMessageId: safeText(detail.messageId, 256),
        action: request.action,
        toast: safeText(detail?.toast?.content, 160),
      }
      await writeResult(result)
      await fs.rm(processingFile, { force: true })
      log('evolve acceptance finished', request.requestId, result.status)
      return result
    } catch (error) {
      const result = {
        version: 1,
        requestId,
        status: 'failed',
        completedAt: new Date(now()).toISOString(),
        error: safeText(error?.message || error, 240),
      }
      await writeResult(result).catch(() => {})
      await fs.rm(processingFile, { force: true }).catch(() => {})
      throw error
    } finally {
      running = false
    }
  }

  async function start() {
    await recoverInterrupted()
    timer = setInterval(() => void runOnce().catch((error) => log('evolve acceptance fail', safeText(error?.message || error))), intervalMs)
    timer.unref?.()
    return runOnce()
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  function snapshot() {
    return { enabled: true, running, lastStatus: last?.status || null }
  }

  return { start, stop, runOnce, recoverInterrupted, snapshot }
}

export { validateRequest }
