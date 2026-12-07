import { randomUUID } from 'node:crypto'
import { stickyMapKey } from './session-key.mjs'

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

// The actor comes from Feishu's authenticated event, never from the card value.
// Cards have no chat_type. Read their original chat and message before rotating any state.
export async function personalNewSessionSource({ actor, boundOpenId, appId, chatId, messageId,
  cwd, role, sessionKey, chatType, senderType, card = false, cli }) {
  const deny = () => { throw new Error('新会话仅限本人在本助手原私聊中发起') }
  if (!/^ou_[a-zA-Z0-9_-]+$/.test(actor || '') || actor !== boundOpenId ||
      !/^oc_[a-zA-Z0-9_-]+$/.test(chatId || '') || !/^om_[a-zA-Z0-9_-]+$/.test(messageId || '') ||
      sessionKey !== stickyMapKey({ chatType: 'p2p', chatId, openId: actor, cwd, role })) deny()
  if (card) {
    const chat = await cli(['api', 'GET', '/open-apis/im/v1/chats/' + chatId, '--as', 'user'])
    if (chat.chat_mode !== 'p2p') deny()
    const response = await cli(['api', 'GET', '/open-apis/im/v1/messages/' + messageId, '--as', 'user'])
    const original = response.items?.find(m => m.message_id === messageId && m.chat_id === chatId)
    if (!appId || original?.msg_type !== 'interactive' || original.sender?.sender_type !== 'app' ||
        original.sender.id !== appId) deny()
  } else if (chatType !== 'p2p' || senderType !== 'user') deny()
  return { sender: actor, chatType: 'p2p', messageId, source: card ? 'card-action' : 'message' }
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
  seatDelivery,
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
      ...(seatDelivery && { seatDelivery }),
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
    if (engine === 'antigravity' && !/^新会话已就绪[。.!！]?$/.test(String(runnerReply || '').trim())) {
      throw new Error('Antigravity 未确认本轮会话初始化')
    }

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
