/**
 * Outbound Feishu send helpers with optional rate limiter.
 */
import { createHash, randomUUID } from 'node:crypto'
import { isFeishuRecipientUnavailable } from './send-rate.mjs'
import { createReadStream } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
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
/**
 * 卡片发不出去时的降级前缀。
 *
 * 不加这句，用户经历的是：长时间没反应 → 突然一段裸文字，无从判断是助手
 * 抽风还是平台故障（2026-07-27 路宁真机：卡片被回复里的图片引用毒死，
 * 三次重试全败后降级，他那边只看到死寂）。一行说明成本极低。
 */
const FALLBACK_NOTE = '（卡片发送受限，已转为文本）'

/**
 * 出站消息幂等键（飞书 uuid 上限 50 字符）。suffix 区分同一次投递的不同
 * 分块/形态（t0/c1/action/f0），必须原样留在尾部——飞书按 uuid 去重，
 * suffix 被截掉就是同一条消息的第二块被静默吞掉。
 *
 * 超长 base 禁止直接 slice：「尾部才有差异」的两个 base 会被切成同一个
 * uuid，第二条消息无声消失（2026-08-12 daily 重放冻结同型缺陷）。与
 * runner-rpc 的 boundedRequestId 同型处理——「原串前缀 + 全串 sha256
 * 前 40 位」：同 (base, suffix) 必同键（outbox 重试幂等保留），异 base
 * 必异键（哈希吃进全串含尾部）。
 *
 * 哈希路径的预算恰好压满 50，suffix 最长 7 字符（现存最长 action=6）；
 * 更长的 suffix 会把 uuid 顶破飞书上限，加新形态前先看幂等测试的长度锚。
 */
function requestUuid(base, suffix) {
  const seed = String(base || '').trim()
  if (!seed) return randomUUID().slice(0, 50)
  const tail = `-${suffix}`
  const budget = 50 - tail.length
  if (seed.length <= budget) return `${seed}${tail}`
  const digest = createHash('sha256').update(seed).digest('hex').slice(0, 40)
  return `${seed.slice(0, Math.max(1, budget - 41))}-${digest}${tail}`
}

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

  /**
   * 发文本。**返回最后一条的 message_id**（长文本会切多条）——跟随气泡只能挂在
   * 会话内最新一条消息上，拿不到 id 就没法挂。取不到时返回 ''，调用方自行降级。
   */
  async function sendText(client, receiveId, text, receiveIdType = 'chat_id', requestUuidBase = '') {
    const cleaned = String(text || '')
      .replace(/\r\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    let lastId = ''
    const chunks = splitText(cleaned, 3500)
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]
      const res = await scheduleSend(async () => {
        const r = await client.im.message.create({
          params: { receive_id_type: receiveIdType },
          data: {
            receive_id: receiveId,
            msg_type: 'text',
            content: JSON.stringify({ text: chunk }),
            uuid: requestUuid(requestUuidBase, `t${i}`),
          },
        })
        if (r?.code !== 0) {
          throw Object.assign(new Error(`feishu send failed: ${r?.code} ${r?.msg}`), { code: r?.code })
        }
        return r
      }, 'sendText')
      lastId = res?.data?.message_id || lastId
    }
    return lastId
  }

  async function sendCard(
    client,
    receiveId,
    { title, body, template = 'blue', extraElements = [], enableForward = true, updateMulti = false },
    receiveIdType = 'chat_id',
    requestUuidBase = '',
  ) {
    const md = normalizeForFeishuCard(body)
    const chunks = splitText(md, 9000)
    let lastId = ''
    for (let i = 0; i < chunks.length; i++) {
      const partTitle =
        chunks.length > 1 ? `${title} (${i + 1}/${chunks.length})` : title
      const partExtraElements = i === chunks.length - 1 ? extraElements : []
      const card = buildStatusCard({
        title: partTitle,
        body: chunks[i],
        template,
        extraElements: partExtraElements,
        enableForward,
        updateMulti,
      })
      try {
        const res = await scheduleSend(async () => {
          const r = await client.im.message.create({
            params: { receive_id_type: receiveIdType },
            data: {
              receive_id: receiveId,
              msg_type: 'interactive',
              content: JSON.stringify(card),
              uuid: requestUuid(requestUuidBase, `c${i}`),
            },
          })
          if (r?.code !== 0) {
            throw Object.assign(new Error(`feishu card failed: ${r?.code} ${r?.msg}`), { code: r?.code })
          }
          return r
        }, 'sendCard')
        lastId = res?.data?.message_id || lastId
      } catch (err) {
        if (isFeishuRecipientUnavailable(err)) throw err
        log('sendCard fallback text', String(err.message || err).slice(0, 160))
        const note = i === 0 ? `${FALLBACK_NOTE}\n` : ''
        // base 不预截断——限长交给 requestUuid 的哈希兜底，预 slice 会把
        // 「尾部才有差异」的 base 在进哈希前就切成同一个，碰撞照旧。
        lastId =
          (await sendText(
            client,
            receiveId,
            `${note}${partTitle}\n\n${chunks[i]}`,
            receiveIdType,
            requestUuidBase ? `${requestUuidBase}-fallback-${i}` : '',
          )) || lastId
      }
    }
    return lastId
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
    requestUuidBase = '',
  ) {
    const card = buildActionCard({ title, body, template, buttons })
    try {
      const res = await scheduleSend(async () => {
        const res = await client.im.message.create({
          params: { receive_id_type: receiveIdType },
          data: {
            receive_id: receiveId,
            msg_type: 'interactive',
            content: JSON.stringify(card),
              uuid: requestUuidBase ? requestUuid(requestUuidBase, 'action') : randomUUID().slice(0, 50),
          },
        })
        if (res?.code !== 0) throw Object.assign(new Error(`feishu action card failed: ${res?.code} ${res?.msg}`), { code: res?.code })
        return res
      }, 'sendActionCard')
      return res?.data?.message_id || ''
    } catch (err) {
      if (isFeishuRecipientUnavailable(err)) throw err
      log('sendActionCard fallback text', String(err.message || err).slice(0, 160))
      const links = buttons.filter((b) => b?.url).map((b) => `${b.text}：${b.url}`)
      return await sendText(
        client,
        receiveId,
        [FALLBACK_NOTE, title, '', body, '', ...links].join('\n'),
        receiveIdType,
      )
    }
  }

  /**
   * 发送一个**已构造好**的卡片对象（buildCommandCard 这类自带 actions 的卡片，
   * sendCard/sendActionCard 会按自己的模板重建，装不下回调按钮）。
   * 失败时降级为纯文本提示，绝不静默吞掉。
   */
  async function sendRawCard(client, receiveId, card, receiveIdType = 'chat_id') {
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
        if (res?.code !== 0) throw Object.assign(new Error(`feishu raw card failed: ${res?.code} ${res?.msg}`), { code: res?.code })
        return res
      }, 'sendRawCard')
    } catch (err) {
      if (isFeishuRecipientUnavailable(err)) throw err
      log('sendRawCard fallback text', String(err.message || err).slice(0, 160))
      const title = card?.header?.title?.content || '命令面板'
      await sendText(
        client,
        receiveId,
        `${FALLBACK_NOTE}\n${title}（可直接发「配置」/「新会话」）`,
        receiveIdType,
      )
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
      extraElements = [],
      enableForward = true,
    } = {},
    receiveIdType = 'chat_id',
    requestUuidBase = '',
  ) {
    if (forceText || (!forceCard && !preferCard(text))) {
      return await sendText(client, receiveId, text, receiveIdType, requestUuidBase)
    }
    return await sendCard(
      client,
      receiveId,
      { title, body: text, template, extraElements, enableForward },
      receiveIdType,
      requestUuidBase,
    )
  }

  async function sendStoredDelivery(client, delivery) {
    const payload = delivery?.payload || {}
    if (payload.kind === 'text') {
      return sendText(
        client,
        delivery.receiveId,
        payload.text,
        delivery.receiveIdType,
        delivery.requestUuid,
      )
    }
    return sendCard(
      client,
      delivery.receiveId,
      {
        title: payload.title,
        body: payload.body,
        template: payload.template,
        enableForward: payload.enableForward,
      },
      delivery.receiveIdType,
      delivery.requestUuid,
    )
  }

  /**
   * 跟随气泡：在**机器人自己发的、会话内最新的**那条消息下方挂 1~3 个气泡。
   * 用户点一下，飞书会自动以该用户身份发出气泡文案那条消息 —— 所以气泡文案
   * 必须是网关**已经认识的文本命令**，否则点了会被当普通任务丢给 agent。
   *
   * 平台硬约束（踩不得，全部来自官方错误码）：
   *   230002 消息已发送超过 600 秒  230003 仅支持单聊
   *   230006 仅支持会话最新一条    230008 该消息已挂过气泡
   * 客户端需 v7.20+，老版本看不见（不报错，静默无视）。
   *
   * 纯锦上添花，**任何失败都不许影响正文投递** → 永远吞掉异常返回 false。
   */
  async function pushFollowUp(client, messageId, contents = []) {
    const list = (Array.isArray(contents) ? contents : [contents])
      .map((c) => String(c || '').trim())
      .filter(Boolean)
      .slice(0, 3) // 平台上限 3
      .map((c) => ({ content: c.slice(0, 200) })) // 平台上限 200 字符
    if (!messageId || !list.length) return false
    try {
      const res = await scheduleSend(
        () =>
          client.im.message.pushFollowUp({
            path: { message_id: messageId },
            data: { follow_ups: list },
          }),
        'pushFollowUp',
      )
      if (res?.code !== 0) {
        log('pushFollowUp skip', `${res?.code} ${res?.msg}`)
        return false
      }
      return true
    } catch (err) {
      log('pushFollowUp fail', String(err.message || err).slice(0, 160))
      return false
    }
  }

  /**
   * 发一个文本文件（用于装不进消息体的长内容，比如权限批量导入 JSON）。
   *
   * 2026-08-01：374 项权限的导入 JSON 有 37KB，塞进卡片会被按 9000 字符切块，
   * 而**切开的 JSON 粘贴过去是残缺配置**。曾经的兜底是「让用户去后台全选」——
   * 那是个错误建议：全选会勾上 corehr/payroll/acs 等 11 个禁止域，等于先制造
   * 一个隐私风险窗口再让巡检去收拾。正确解只有把完整 JSON 原样交到用户手里。
   *
   * 失败时抛出，调用方负责降级（别静默吞——用户拿不到文件又没别的话，
   * 就只剩一句「去后台全选」那种坏建议了）。
   */
  async function sendJsonFile(client, receiveId, { fileName, content }, receiveIdType = 'chat_id') {
    const safeName = String(fileName || 'data.json').replace(/[^\w.-]/g, '_').slice(0, 80)
    // 必须落成真实文件再 createReadStream：`Readable.from(buffer)` 没有 path，
    // form-data 定不出 filename/长度，sdk 那边 multipart 构造不出来，
    // `im.file.create` 直接 `return res?.data || null` 返回 null——
    // 表现就是「code/msg 全 undefined」，看不出任何原因（2026-08-01 真机踩实）。
    const tmp = path.join(os.tmpdir(), `h-send-${randomUUID()}-${safeName}`)
    await fsp.writeFile(tmp, String(content ?? ''), 'utf8')
    try {
      const uploaded = await scheduleSend(
        () =>
          client.im.file.create({
            data: { file_type: 'stream', file_name: safeName, file: createReadStream(tmp) },
          }),
        'uploadFile',
      )
      // SDK 双形态坑（2026-08-11 生产实锤）：`im.message.create` 返回完整响应
      // `{code,msg,data}`，而 `im.file.create` 返回**已解包的 data**（`{file_key}`）。
      // 只取 `.data.file_key` 时上传明明成功也判失败——8/9、8/10 两次
      // `file fail ... keys=[file_key]` 就是 file_key 躺在顶层没人看。两种都认。
      const fileKey = uploaded?.data?.file_key || uploaded?.file_key
      if (!fileKey) {
        // 只提取形状，**不 dump 第三方对象本身**（里面可能带凭据字段）
        const shape =
          uploaded && typeof uploaded === 'object'
            ? `code=${uploaded.code} msg=${String(uploaded.msg || '').slice(0, 80)} keys=[${Object.keys(uploaded).join(',')}]`
            : `raw=${String(uploaded)}`
        throw new Error(`feishu file upload failed: ${shape}`)
      }
      const res = await scheduleSend(
        () =>
          client.im.message.create({
            params: { receive_id_type: receiveIdType },
            data: {
              receive_id: receiveId,
              msg_type: 'file',
              content: JSON.stringify({ file_key: fileKey }),
              uuid: requestUuid(`file-${safeName}`, 'f0'),
            },
          }),
        'sendFile',
      )
      if (res?.code !== 0) throw new Error(`feishu file send failed: ${res?.code} ${res?.msg}`)
      return res?.data?.message_id || ''
    } finally {
      await fsp.unlink(tmp).catch(() => {})
    }
  }

  /**
   * 原地更新一张已发送的卡片（im.message.patch，整卡替换）。
   * 目标卡创建时必须带 `updateMulti: true`（见 buildStatusCard），否则 patch 不生效。
   * 不切块——状态类卡片本来就短；超长 body 由 buildStatusCard 截断兜底。
   * 失败向上抛，由调用方决定降级（如改发新卡）。
   */
  async function updateCard(
    client,
    messageId,
    { title, body, template = 'blue', extraElements = [], enableForward = true },
  ) {
    const card = buildStatusCard({
      title,
      body,
      template,
      extraElements,
      enableForward,
      updateMulti: true,
    })
    return scheduleSend(async () => {
      const r = await client.im.message.patch({
        path: { message_id: String(messageId) },
        data: { content: JSON.stringify(card) },
      })
      if (r?.code !== 0) {
        throw new Error(`feishu card patch failed: ${r?.code} ${r?.msg}`)
      }
      return r
    }, 'updateCard')
  }

  return {
    setLimiter,
    sendText,
    sendCard,
    updateCard,
    sendActionCard,
    sendRawCard,
    sendReply,
    sendStoredDelivery,
    sendJsonFile,
    pushFollowUp,
    scheduleSend,
  }
}
