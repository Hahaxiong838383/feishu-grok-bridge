import crypto from 'node:crypto'

function ref(value, size = 16) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex').slice(0, size)
}

function safeLabel(value, size = 80) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, size)
}

function taskSummary(replayRecord, rpcRecord, { engine = 'unknown', kind = 'compute' } = {}) {
  const raw = replayRecord?.prompt || rpcRecord?.taskSummary || rpcRecord?.args?.prompt || ''
  const scrubbed = String(raw)
    .replace(/\s+/g, ' ')
    .replace(/https?:\/\/\S+/gi, '[URL已脱敏]')
    // key=value / key: value —— 值可能带 Bearer/Basic 认证前缀，必须连前缀带值一起吃掉。
    // ⚠️ 旧式 `authorization\s*[:=]\s*\S+` 把 "Bearer" 这个词当成值吃掉，真 token 原样
    //    留在摘要里（2026-08-04 对抗探针实测），而这正是 HTTP 凭据最标准的写法。
    .replace(
      /\b(?:bearer|token|secret|authorization|cookie|api[_-]?key|app[_-]?secret|access[_-]?token|refresh[_-]?token|client[_-]?secret|user[_-]?code|flow[_-]?id|signature)\s*[:=]\s*(?:(?:bearer|basic)\s+)?\S+/gi,
      (match) => `${match.split(/[:=]/, 1)[0].trim()}=[已脱敏]`,
    )
    // 裸 Bearer/Basic 凭据（前面没有 Authorization 键名）
    .replace(/\b(?:bearer|basic)\s+\S+/gi, '[凭据已脱敏]')
    // OAuth 授权参数：只认 `=` 形式，避免把「错误 code: 500」这类正常描述误伤
    .replace(/\b(?:code|state|nonce)\s*=\s*\S+/gi, (match) => `${match.split('=', 1)[0].trim()}=[已脱敏]`)
    .trim()
  if (scrubbed) return scrubbed.slice(0, 180)
  const engineLabel = engine === 'grok' ? 'Grok' : engine === 'kimi' ? 'Kimi' : engine === 'omp' ? 'OMP' : 'AI'
  const kindLabel = kind === 'rpc' ? 'Runner 调用' : kind === 'follow_up' ? '后续指令' : '执行任务'
  return `${engineLabel} ${kindLabel}（历史记录未保存任务正文，请先探测）`
}

function safeResult(value = {}) {
  return {
    ok: Boolean(value.ok),
    code: String(value.code || (value.ok ? 'OK' : 'FAILED')).slice(0, 64),
    message: String(value.message || '').slice(0, 240),
    probe: value.probe && typeof value.probe === 'object'
      ? {
          state: String(value.probe.state || 'unknown').slice(0, 32),
          checkedAt: String(value.probe.checkedAt || new Date().toISOString()).slice(0, 40),
          workerConnected: Boolean(value.probe.workerConnected),
          deliveryPending: Boolean(value.probe.deliveryPending),
        }
      : undefined,
  }
}

export function createOrphanRecoveryCoordinator({ controlClient = null, eventStore = null, now = () => Date.now(), log = () => {} } = {}) {
  const items = new Map()
  const appItems = new Map()
  let lastReportAt = null
  let lastOpAt = null

  let lastLiveTaskIds = null

  function orphanId(scope, kind, identity) {
    return ref(`${scope}:${kind}:${identity}`, 24)
  }

  function addItem({ appKey, scope, engine, userName, botName, kind, identity, status, replayRecord = null, rpcRecord = null, handler }) {
    const id = orphanId(scope, kind, identity)
    const previous = items.get(id)
    const detectedAt = previous?.public.detectedAt || new Date(now()).toISOString()
    const publicItem = {
      orphanId: id,
      kind,
      engine: String(engine || 'unknown').slice(0, 32),
      status: String(status || 'orphaned').slice(0, 32),
      appRef: ref(appKey, 12),
      taskRef: ref(identity, 12),
      userName: safeLabel(userName) || '未知用户',
      botName: safeLabel(botName) || '未知 Bot',
      taskSummary: taskSummary(replayRecord, rpcRecord, { engine, kind }),
      taskAt: replayRecord?.enqueuedAt || rpcRecord?.requestedAt || rpcRecord?.ackedAt || detectedAt,
      detectedAt,
      ageMs: Math.max(0, now() - Date.parse(detectedAt)),
      replayAvailable: Boolean(replayRecord?.prompt && replayRecord?.receiveId),
      probe: previous?.public.probe || null,
    }
    items.set(id, {
      public: publicItem,
      private: { appKey, scope, replayRecord, rpcRecord, identity },
      handler,
    })
    return id
  }

  function updateApp({ appKey, scope, engine, userName, botName, plan, followUpState = {}, rpcOrphans = [], handler } = {}) {
    const oldIds = appItems.get(appKey) || new Set()
    const nextIds = new Set()
    const appliedByRequest = new Map((followUpState.appliedRecords || []).map((record) => [String(record.requestId), record]))
    const appliedByTask = new Map((followUpState.appliedRecords || []).map((record) => [String(record.taskId), record]))
    const candidates = new Map()

    function mergeCandidate(key, candidate) {
      const previous = candidates.get(key) || {}
      candidates.set(key, {
        ...previous,
        ...candidate,
        replayRecord: candidate.replayRecord || previous.replayRecord || null,
        rpcRecord: candidate.rpcRecord || previous.rpcRecord || null,
      })
    }

    for (const action of plan?.actions || []) {
      if (action.type === 'orphaned_follow_up') {
        const replayRecord = appliedByRequest.get(String(action.requestId)) || null
        const identity = action.taskId || replayRecord?.taskId || action.requestId
        mergeCandidate(`task:${identity}`, {
          kind: 'follow_up',
          identity,
          status: 'applied',
          replayRecord,
        })
      } else if (action.type === 'orphaned_compute') {
        const identity = action.taskId || action.backgroundHandle || 'compute'
        mergeCandidate(action.taskId ? `task:${identity}` : `compute:${identity}`, {
          kind: 'compute',
          identity,
          status: action.status || 'orphaned',
          replayRecord: action.taskId ? appliedByTask.get(String(action.taskId)) || null : null,
        })
      }
    }
    for (const rpc of rpcOrphans) {
      const identity = rpc.taskId || rpc.requestId
      mergeCandidate(rpc.taskId ? `task:${identity}` : `rpc:${identity}`, {
        kind: 'rpc',
        identity,
        status: 'acked',
        replayRecord: (rpc.taskId ? appliedByTask.get(String(rpc.taskId)) : null) || rpc.replayRecord || null,
        rpcRecord: rpc,
      })
    }
    for (const candidate of candidates.values()) {
      nextIds.add(addItem({ appKey, scope, engine, userName, botName, handler, ...candidate }))
    }
    for (const id of oldIds) {
      if (!nextIds.has(id)) items.delete(id)
    }
    appItems.set(appKey, nextIds)
  }

  function removeItem(item) {
    items.delete(item.public.orphanId)
    const ids = appItems.get(item.private.appKey)
    if (!ids) return
    ids.delete(item.public.orphanId)
    if (ids.size === 0) appItems.delete(item.private.appKey)
  }

  function removeApp(appKey) {
    const ids = appItems.get(appKey)
    if (!ids) return false
    for (const id of ids) items.delete(id)
    appItems.delete(appKey)
    return true
  }

  // liveTaskIds：worker 侧仍在跑的 taskId 集合。没传就是「不知道」，一律按未知处理，
  // 不能默认成「死的」——默认值等于兜底值时整类故障隐形。
  function isLive(item, liveTaskIds) {
    if (!liveTaskIds || typeof liveTaskIds.has !== 'function') return null
    const identity = String(item.private?.identity || '')
    const taskRef = String(item.private?.rpcRecord?.taskId || '')
    return Boolean((identity && liveTaskIds.has(identity)) || (taskRef && liveTaskIds.has(taskRef)))
  }

  // snapshot()（healthz）不带 context，若直接按「没传」处理就会永远显示未知——
  // 明明上一轮 publish 刚拿到过真值。这里记住最近一次已知值，别让健康面自己说谎。
  function buildReport({ workerConnected = false, scheduler = null, sqliteOps = null, liveTaskIds = null } = {}) {
    if (liveTaskIds && typeof liveTaskIds.has === 'function') lastLiveTaskIds = liveTaskIds
    const effectiveLive = liveTaskIds && typeof liveTaskIds.has === 'function' ? liveTaskIds : lastLiveTaskIds
    const orphans = [...items.values()].map((item) => ({
      ...item.public,
      live: isLive(item, effectiveLive),
      ageMs: Math.max(0, now() - Date.parse(item.public.detectedAt)),
    })).sort((a, b) => String(a.detectedAt).localeCompare(String(b.detectedAt)))
    return {
      generatedAt: new Date(now()).toISOString(),
      workerConnected: Boolean(workerConnected),
      scheduler,
      summary: {
        total: orphans.length,
        replayable: orphans.filter((item) => item.replayAvailable).length,
        compute: orphans.filter((item) => item.kind === 'compute').length,
        followUp: orphans.filter((item) => item.kind === 'follow_up').length,
        rpc: orphans.filter((item) => item.kind === 'rpc').length,
        live: orphans.filter((item) => item.live === true).length,
        liveUnknown: orphans.filter((item) => item.live === null).length,
      },
      orphans,
      sqliteOps,
    }
  }

  async function publish(context = {}) {
    if (!controlClient?.enabled || typeof controlClient.pushOrphanReport !== 'function') return false
    const report = buildReport(context)
    await controlClient.pushOrphanReport(report)
    lastReportAt = report.generatedAt
    return true
  }

  async function audit(item, op, result) {
    if (!eventStore) return
    eventStore.append('orphan-admin', item.private.scope, {
      eventId: op.opId,
      type: 'orphan_operator_action',
      orphanId: item.public.orphanId,
      action: op.action,
      ok: Boolean(result.ok),
      code: result.code || null,
    })
  }

  async function processOps(context = {}) {
    if (!controlClient?.enabled || typeof controlClient.fetchOrphanOps !== 'function') return []
    const response = await controlClient.fetchOrphanOps()
    const ops = Array.isArray(response?.ops) ? response.ops : []
    const results = await Promise.all(ops.map(async (op) => {
      const item = items.get(String(op.orphanId || ''))
      let result
      try {
        if (!item) {
          result = { ok: false, code: 'ORPHAN_STALE', message: '恢复项已不在当前执行面' }
        } else if (op.action === 'probe') {
          result = safeResult(await item.handler.probe(item.private))
          item.public.probe = result.probe || null
        } else if (op.action === 'rerun') {
          if (!item.public.replayAvailable) throw Object.assign(new Error('no replay capsule'), { code: 'REPLAY_UNAVAILABLE' })
          // 执行面兜底：页面可能拿的是几十秒前的快照，真值以这一刻的 worker 登记为准。
          if (isLive(item, context.liveTaskIds) === true) {
            result = { ok: false, code: 'ORPHAN_STILL_RUNNING', message: '该任务仍在执行中，已拒绝重跑（避免同一件事跑两遍）' }
            if (item) await audit(item, op, result).catch(() => {})
            return { opId: op.opId, ...result }
          }
          result = safeResult(await item.handler.rerun(item.private))
        } else if (op.action === 'complete' || op.action === 'cancel') {
          result = safeResult(await item.handler.resolve(item.private, op.action))
        } else {
          result = { ok: false, code: 'BAD_ACTION', message: '未知恢复动作' }
        }
      } catch (error) {
        result = { ok: false, code: String(error?.code || 'ORPHAN_OP_FAILED').slice(0, 64), message: String(error?.message || error).slice(0, 240) }
      }
      if (item) await audit(item, op, result).catch((error) => log('orphan audit fail', String(error?.message || error).slice(0, 120)))
      if (item && ((result.ok && ['rerun', 'complete', 'cancel'].includes(op.action)) ||
        (op.action === 'rerun' && ['GROK_PARTIAL', 'H_AWAITING_CONFIRMATION'].includes(result.code)))) removeItem(item)
      return { opId: op.opId, ...result }
    }))
    if (results.length && typeof controlClient.reportOrphanOpResults === 'function') {
      await controlClient.reportOrphanOpResults(results)
      lastOpAt = new Date(now()).toISOString()
      await publish(context)
    }
    return results
  }

  function snapshot() {
    const report = buildReport()
    return { ...report.summary, lastReportAt, lastOpAt }
  }

  return { updateApp, removeApp, buildReport, publish, processOps, snapshot }
}
