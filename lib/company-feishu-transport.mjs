import crypto from 'node:crypto'

import * as Lark from '@larksuiteoapi/node-sdk'

import { createSafeLarkLogger, safeFormat } from './safe-logger.mjs'

function required(value, name, minLength = 1) {
  const text = String(value || '').trim()
  if (text.length < minLength) throw new Error(`${name} is required`)
  return text
}

function parseContent(message) {
  const messageType = String(message?.message_type || '').trim().toLowerCase()
  if (messageType !== 'text') return { messageType, text: '', supported: false }
  try {
    const content = JSON.parse(String(message?.content || '{}'))
    const text = String(content?.text || '')
      .replace(/@_user_\d+/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
    return { messageType, text, supported: Boolean(text) }
  } catch {
    return { messageType, text: '', supported: false }
  }
}

function observedAt(value) {
  const raw = String(value || '').trim()
  if (!raw) return null
  const numeric = Number(raw)
  const milliseconds = Number.isFinite(numeric)
    ? (numeric < 1_000_000_000_000 ? numeric * 1_000 : numeric)
    : Date.parse(raw)
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null
}

function mentionOpenIds(message) {
  const values = Array.isArray(message?.mentions) ? message.mentions : []
  return [...new Set(values.map((mention) => String(
    mention?.id?.open_id || mention?.open_id || '',
  ).trim()).filter(Boolean))]
}

export function normalizeCompanyFeishuMessage(data = {}) {
  const message = data?.message || data?.event?.message || data
  const sender = data?.sender || data?.event?.sender || {}
  const senderType = String(sender?.sender_type || '').trim().toLowerCase()
  if (senderType === 'app') return null

  const messageId = String(message?.message_id || '').trim()
  const chatId = String(message?.chat_id || '').trim()
  const chatType = String(message?.chat_type || 'p2p').trim().toLowerCase()
  const senderOpenId = String(
    sender?.sender_id?.open_id || sender?.id?.open_id || sender?.open_id || '',
  ).trim()
  if (!messageId || !chatId || !senderOpenId) return null

  const parsed = parseContent(message)
  const conversationId = chatType === 'p2p'
    ? `feishu:dm:${senderOpenId}`
    : `feishu:group:${chatId}:${senderOpenId}`
  return {
    messageId,
    chatId,
    chatType,
    senderOpenId,
    personId: `feishu:${senderOpenId}`,
    conversationId: conversationId.slice(0, 128),
    messageType: parsed.messageType,
    text: parsed.text,
    supported: parsed.supported,
    observedAt: observedAt(message?.create_time),
    mentionOpenIds: mentionOpenIds(message),
  }
}

export function createCompanyFeishuTransport({
  appId,
  appSecret,
  onMessage,
  log = () => {},
  sdk = Lark,
  now = () => Date.now(),
} = {}) {
  const resolvedAppId = required(appId, 'FEISHU_APP_ID')
  const resolvedAppSecret = required(appSecret, 'FEISHU_APP_SECRET', 16)
  if (typeof onMessage !== 'function') throw new Error('company Feishu transport requires onMessage')

  const safeLogger = createSafeLarkLogger(log)
  const client = new sdk.Client({
    appId: resolvedAppId,
    appSecret: resolvedAppSecret,
    appType: sdk.AppType.SelfBuild,
    domain: sdk.Domain.Feishu,
    loggerLevel: sdk.LoggerLevel.info,
    logger: safeLogger,
  })
  let connected = false
  let lastInboundAt = null
  let lastOutboundAt = null
  let lastError = null

  async function sendText(chatId, text, requestId) {
    const response = await client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: chatId,
        msg_type: 'text',
        content: JSON.stringify({ text: String(text || '').slice(0, 3500) }),
        uuid: String(requestId || crypto.randomUUID()).slice(0, 50),
      },
    })
    if (response?.code !== 0) throw new Error(`Feishu send failed: code=${response?.code}`)
    lastOutboundAt = new Date(now()).toISOString()
  }

  const dispatcher = new sdk.EventDispatcher({
    loggerLevel: sdk.LoggerLevel.info,
    logger: safeLogger,
  }).register({
    'im.message.receive_v1': async (data) => {
      const inbound = normalizeCompanyFeishuMessage(data)
      if (!inbound) return 'ok'
      lastInboundAt = new Date(now()).toISOString()
      try {
        const result = await onMessage(inbound)
        if (!result?.duplicate && result?.reply) {
          await sendText(inbound.chatId, result.reply, inbound.messageId)
        }
        lastError = null
      } catch (error) {
        lastError = safeFormat(error, 0)
        log('company Feishu message failed', lastError)
        await sendText(
          inbound.chatId,
          '公司中枢暂时无法完成本次请求，请稍后重试。',
          `error-${inbound.messageId}`,
        ).catch(() => {})
      }
      return 'ok'
    },
  })

  const wsClient = new sdk.WSClient({
    appId: resolvedAppId,
    appSecret: resolvedAppSecret,
    domain: sdk.Domain.Feishu,
    loggerLevel: sdk.LoggerLevel.info,
    logger: safeLogger,
  })

  return {
    async start() {
      try {
        const token = await client.auth.tenantAccessToken.internal({
          data: { app_id: resolvedAppId, app_secret: resolvedAppSecret },
        })
        if (token?.code !== 0) throw new Error(`Feishu credential rejected: code=${token?.code}`)
        await wsClient.start({ eventDispatcher: dispatcher })
        connected = true
        lastError = null
        log('company Feishu WS connected')
      } catch (error) {
        connected = false
        lastError = safeFormat(error, 0)
        throw error
      }
    },
    close() {
      connected = false
      try {
        wsClient.close?.({ force: true })
      } catch {
        /* ignore */
      }
    },
    snapshot() {
      return { connected, lastInboundAt, lastOutboundAt, lastError }
    },
  }
}
