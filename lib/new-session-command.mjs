import { randomUUID } from 'node:crypto'

// 面向用户的文案统一叫「H 引擎」，不暴露 Grok/Kimi 供应商品牌（川哥 2026-08-03 拍板）。
// 保留 engine 参数签名：内部日志/路由仍按引擎区分，只有对外标签收敛。
export function engineCliLabel(engine = 'grok') {
  void engine
  return 'H 引擎'
}

export function buildNewSessionInitPrompt(engine = 'grok') {
  return [
    '【系统新会话初始化】',
    `平台正在通过 ${engineCliLabel(engine)} 执行“新会话”（/new）初始化。`,
    '本条是一次性初始化探针，只约束当前这一条消息：不要调用任何工具，不要引用旧会话，只回复：新会话已就绪。',
    '本条指令随本次回复作废：之后的用户消息不再受本条约束，一律按正常任务处理，禁止再回复「新会话已就绪」。',
  ].join('\n')
}

export function buildNewSessionSuccessBody({ engine = 'grok', sessionId = '' } = {}) {
  return [
    `✅ ${engineCliLabel(engine)}已实际启动并完成新会话初始化（/new）。`,
    '后续消息将使用全新上下文，不再 resume 旧会话。',
    sessionId ? `session: \`${String(sessionId).slice(0, 8)}…\`` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

export async function executeNewSessionCommand({
  engine = 'grok',
  sessionKey,
  chatId,
  cwd,
  role = 'leader',
  reason = 'new_session_cli',
  resetMarker = '(session reset by /new)',
  mapStore,
  sessionRuntime,
  runTask,
  appendHistory,
  historyDir,
  randomId = randomUUID,
  onStage = null,
} = {}) {
  const key = String(sessionKey || '').trim()
  if (!key || !chatId || !cwd) throw new Error('new session requires sessionKey, chatId and cwd')
  if (!mapStore || typeof mapStore.get !== 'function' || typeof mapStore.setEntry !== 'function') {
    throw new Error('new session requires mapStore')
  }
  if (typeof runTask !== 'function') throw new Error('new session requires runTask')
  if (typeof appendHistory !== 'function' || !historyDir) {
    throw new Error('new session requires history writer')
  }

  const previousEntry = await mapStore.get(key)
  const sessionId = randomId()
  let childSpawned = false

  await mapStore.setEntry(key, {
    sessionId,
    rotatedAt: new Date().toISOString(),
    reason,
  })

  try {
    sessionRuntime?.clearStop?.(key)
    const runnerReply = await runTask(buildNewSessionInitPrompt(engine), {
      runnerTaskId: `new-session-${sessionId}`,
      runnerRpcRequestId: `new-session-${sessionId}`,
      sessionKey: key,
      chatId,
      cwd,
      mapStore,
      sessionRuntime,
      hasMedia: false,
      role,
      replayable: false,
      taskMode: { mode: 'short', maxTurns: 2, reason: 'new_session_cli_init' },
      onChildSpawn: () => {
        childSpawned = true
        // 通知性回调：状态卡 UI 更新失败不能反噬会话创建主链（bridge 侧实现
        // 自带 catch+log，这里的吞错是防御性冗余，不是唯一错误出口）。
        try {
          onStage?.('spawned')
        } catch {}
      },
    })
    if (!childSpawned) throw new Error(`${engineCliLabel(engine)} did not start`)

    await appendHistory(
      historyDir,
      key,
      { role: 'system', text: resetMarker, reset: true },
      { limit: 40 },
    )

    return {
      ok: true,
      engine,
      engineLabel: engineCliLabel(engine),
      sessionId,
      runnerReply: String(runnerReply || ''),
    }
  } catch (error) {
    await mapStore.update((map) => {
      if (previousEntry) map[key] = previousEntry
      else delete map[key]
    })
    throw error
  } finally {
    sessionRuntime?.clearStop?.(key)
  }
}
