/**
 * Outbound Feishu send helpers with optional rate limiter.
 */
import { randomUUID } from 'node:crypto'
import {
  buildActionCard,
  buildStatusCard,
  normalizeForFeishuCard,
  preferCard,
  splitText,
} from './feishu-card.mjs'

/**
 * @param {object} opts
 * @param {{ schedule: Function }|null} [opts.limiter]
 * @param {Function} [opts.log]
 */
export function createFeishuSender(opts = {}) {
  let limiter = opts.limiter || null
  const log = opts.log || (() => {})

  function setLimiter(next) {
    limiter = next
  }

  function scheduleSend(fn, label) {
    if (limiter) return limiter.schedule(fn, { label })
    return fn()
  }

  async function sendText(client, receiveId, text, receiveIdType = 'chat_id') {
    const cleaned = String(text || '')
      .replace(/\r\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    for (const chunk of splitText(cleaned, 3500)) {
      await scheduleSend(async () => {
        const res = await client.im.message.create({
          params: { receive_id_type: receiveIdType },
          data: {
            receive_id: receiveId,
            msg_type: 'text',
            content: JSON.stringify({ text: chunk }),
            uuid: randomUUID().slice(0, 50),
          },
        })
        if (res?.code !== 0) {
          throw new Error(`feishu send failed: ${res?.code} ${res?.msg}`)
        }
        return res
      }, 'sendText')
    }
  }

  async function sendCard(
    client,
    receiveId,
    { title, body, template = 'blue' },
    receiveIdType = 'chat_id',
  ) {
    const md = normalizeForFeishuCard(body)
    const chunks = splitText(md, 9000)
    for (let i = 0; i < chunks.length; i++) {
      const partTitle =
        chunks.length > 1 ? `${title} (${i + 1}/${chunks.length})` : title
      const card = buildStatusCard({
        title: partTitle,
        body: chunks[i],
        template,
      })
      try {
        await scheduleSend(async () => {
          const res = await client.im.message.create({
            params: { receive_id_type: receiveIdType },
            data: {
              receive_id: receiveId,
              msg_type: 'interactive',
              content: JSON.stringify(card),
              uuid: randomUUID().slice(0, 50),
            },
          })
          if (res?.code !== 0) {
            throw new Error(`feishu card failed: ${res?.code} ${res?.msg}`)
          }
          return res
        }, 'sendCard')
      } catch (err) {
        log('sendCard fallback text', String(err.message || err).slice(0, 160))
        await sendText(
          client,
          receiveId,
          `${partTitle}\n\n${chunks[i]}`,
          receiveIdType,
        )
      }
    }
  }

  /**
   * 带按钮的卡片（打开后台 / 去授权）。不切块——这类卡片本来就短，切开会把
   * 按钮甩到第二张卡上。发失败降级成纯文本（把链接直接贴出来，仍然可点）。
   */
  async function sendActionCard(
    client,
    receiveId,
    { title, body, template = 'blue', buttons = [] },
    receiveIdType = 'chat_id',
  ) {
    const card = buildActionCard({ title, body, template, buttons })
    try {
      await scheduleSend(async () => {
        const res = await client.im.message.create({
          params: { receive_id_type: receiveIdType },
          data: {
            receive_id: receiveId,
            msg_type: 'interactive',
            content: JSON.stringify(card),
            uuid: randomUUID().slice(0, 50),
          },
        })
        if (res?.code !== 0) throw new Error(`feishu action card failed: ${res?.code} ${res?.msg}`)
        return res
      }, 'sendActionCard')
    } catch (err) {
      log('sendActionCard fallback text', String(err.message || err).slice(0, 160))
      const links = buttons.filter((b) => b?.url).map((b) => `${b.text}：${b.url}`)
      await sendText(client, receiveId, [title, '', body, '', ...links].join('\n'), receiveIdType)
    }
  }

  async function sendReply(
    client,
    receiveId,
    text,
    {
      title = 'Grok',
      template = 'blue',
      forceCard = false,
      forceText = false,
    } = {},
    receiveIdType = 'chat_id',
  ) {
    if (forceText || (!forceCard && !preferCard(text))) {
      await sendText(client, receiveId, text, receiveIdType)
      return
    }
    await sendCard(
      client,
      receiveId,
      { title, body: text, template },
      receiveIdType,
    )
  }

  return { setLimiter, sendText, sendCard, sendActionCard, sendReply, scheduleSend }
}
