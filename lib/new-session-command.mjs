import { randomUUID } from 'node:crypto'

export function engineCliLabel(engine = 'grok') {
  const normalized = String(engine || 'grok').trim().toLowerCase()
  if (normalized === 'grok') return 'Grok CLI'
  if (normalized === 'kimi') return 'Kimi CLI'
  return 'H 引擎 CLI'
}

export function buildNewSessionInitPrompt(engine = 'grok') {
  return [
    '【系统新会话初始化】',
    `平台正在通过 ${engineCliLabel(engine)} 执行“新会话”（/new）初始化。`,
    '不要调用任何工具，不要引用旧会话，只回复：新会话已就绪。',
  ].join('\n')
}

export function buildNewSessionSuccessBody({ engine = 'grok', sessionId = '' } = {}) {
  return [
    `✅ ${engineCliLabel(engine)} 已实际启动并完成新会话初始化（/new）。`,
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
