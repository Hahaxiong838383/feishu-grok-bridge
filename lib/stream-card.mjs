/**
 * CardKit 流式回复卡片（H-P5，2026-07-25）。
 *
 * grok 一跑几十秒，此前用户看到的是「开始卡 → 每分钟一张心跳卡 → 完成卡」，
 * 中间全是干等。改成**一张卡边跑边刷**：grok 的 stdout 每来一块就把全量文本推
 * 给飞书，平台自己算增量并以打字机效果上屏。
 *
 * 平台契约（全部来自官方文档，别凭印象改）：
 *   - 必须卡片 JSON 2.0（`schema:"2.0"`），且 `config.streaming_mode=true`
 *   - `update_multi` 不得为 false（独享卡片模式下流式接口直接拒，错误码 300302）
 *   - `sequence` 对同一张卡**严格递增**，否则 300317
 *   - 流式接口传的是**全量文本**：旧文是新文前缀 → 打字机续写；否则整段直接上屏
 *   - 卡片实体有效期 14 天；卡片体积 ≤30KB；单卡操作 10 次/秒
 *   - **结束必须显式关流式**，否则三件事全坏：聊天栏永远显示「[生成中...]」、
 *     卡片无法转发、**用户点卡片按钮时卡片无法更新**（会打死常用命令按钮）。
 *     平台会在开启 10 分钟后自动关，但不能指望它。
 *
 * ⚠️ 已知不可探测的失败模式：JSON 2.0 卡片发到**飞书客户端 < 7.20** 时，标题正常
 * 但正文显示「兜底的升级提示文案」。此时 API 依然返回 code=0，服务端**看不出来**，
 * 所以自动降级救不了。真机上如果看到升级提示，用 `H_STREAM_REPLY=0` 一键关掉。
 *
 * 任何一步失败都返回 false，由调用方回落到原来的「普通卡片」路径 —— 流式是
 * 锦上添花，绝不能因为它把回复弄丢。
 */
import { randomUUID } from 'node:crypto'
import { normalizeForFeishuCard } from './feishu-card.mjs'

const ELEMENT_ID = 'md_body'
/** 卡片体积上限 30KB；中文按 3 字节算再留一半余量。超出部分截断并标注。 */
const MAX_CONTENT_CHARS = 4000
/** 推送节流：平台允许 10 次/秒，我们没必要贴着跑。 */
const DEFAULT_MIN_INTERVAL_MS = 800

function clip(text) {
  const s = String(text || '')
  if (s.length <= MAX_CONTENT_CHARS) return s
  // 只截尾巴：前缀必须保持不变，否则打字机效果会退化成整段刷新
  return `${s.slice(0, MAX_CONTENT_CHARS)}\n\n… (还在生成，完整内容见最终结果)`
}

/**
 * @param {object} o
 * @param {any} o.client            Lark SDK client
 * @param {string} o.chatId
 * @param {string} o.title          初始标题
 * @param {Function} [o.log]
 * @param {number} [o.minIntervalMs]
 */
export function createStreamCard({
  client,
  chatId,
  title,
  log = () => {},
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
}) {
  let cardId = ''
  let messageId = ''
  let seq = 0
  let dead = false
  // 收尾后必须封死 push：此时流式模式已关，再调流式接口会被 300309
  // (Card streaming closed) 拒，还可能把已定稿的卡片内容搅乱。
  let finished = false
  let lastPushAt = 0
  let lastPushed = ''
  let pending = null
  let timer = null
  // 所有写操作串行：sequence 必须严格递增，并发发出去会乱序触发 300317
  let chain = Promise.resolve()

  const nextSeq = () => (seq += 1)

  function cardJson({ heading, content, streaming, template = 'wathet', summary, extraElements = [], enableForward = true }) {
    return {
      schema: '2.0',
      header: {
        title: { content: String(heading || 'Grok').slice(0, 100), tag: 'plain_text' },
        template,
      },
      config: {
        streaming_mode: Boolean(streaming),
        // 流式接口明确要求不能是独享卡片（update_multi=false 会被 300302 拒）
        update_multi: true,
        // 卡里若嵌了 7 天免登链接，转发出去 = 把登录态送人 → 必须禁转发
        enable_forward: enableForward,
        summary: { content: summary ?? (streaming ? '正在生成回复…' : '') },
        streaming_config: {
          print_frequency_ms: { default: 60, android: 60, ios: 60, pc: 60 },
          print_step: { default: 2, android: 2, ios: 2, pc: 2 },
          print_strategy: 'fast',
        },
      },
      body: {
        elements: [
          { tag: 'markdown', content: content || '…', element_id: ELEMENT_ID },
          ...extraElements,
        ],
      },
    }
  }

  /** 建卡片实体 + 发消息。失败返回 false，调用方走原路径。 */
  async function start(initialBody = '') {
    try {
      const created = await client.cardkit.v1.card.create({
        data: {
          type: 'card_json',
          data: JSON.stringify(cardJson({ heading: title, content: initialBody, streaming: true })),
        },
      })
      if (created?.code !== 0 || !created?.data?.card_id) {
        log('stream card create failed', `${created?.code} ${created?.msg}`)
        dead = true
        return false
      }
      cardId = created.data.card_id
      // 卡片实体只能发一次，且必须由创建它的应用发
      const sent = await client.im.message.create({
        params: { receive_id_type: 'chat_id' },
        data: {
          receive_id: chatId,
          msg_type: 'interactive',
          content: JSON.stringify({ type: 'card', data: { card_id: cardId } }),
          uuid: randomUUID().slice(0, 50),
        },
      })
      if (sent?.code !== 0) {
        log('stream card send failed', `${sent?.code} ${sent?.msg}`)
        dead = true
        return false
      }
      messageId = sent?.data?.message_id || ''
      lastPushed = initialBody
      return true
    } catch (err) {
      log('stream card start error', String(err.message || err).slice(0, 160))
      dead = true
      return false
    }
  }

  async function writeContent(text) {
    const res = await client.cardkit.v1.cardElement.content({
      path: { card_id: cardId, element_id: ELEMENT_ID },
      data: { content: text, sequence: nextSeq(), uuid: randomUUID().slice(0, 64) },
    })
    if (res?.code !== 0) throw new Error(`content ${res?.code} ${res?.msg}`)
  }

  function flush() {
    if (dead || finished || !cardId || pending === null) return
    const text = pending
    pending = null
    lastPushAt = Date.now()
    chain = chain
      .then(() => writeContent(text))
      .then(() => {
        lastPushed = text
      })
      .catch((err) => {
        // 单次推送失败不判死刑（可能是 200810 用户正在交互），下一次还会试；
        // 只有 start/finish 失败才降级。
        log('stream push skip', String(err.message || err).slice(0, 120))
      })
  }

  /**
   * 推送最新的**全量**文本（节流）。fire-and-forget，绝不 await 在主流程上。
   */
  function push(text) {
    if (dead || finished || !cardId) return
    const next = clip(normalizeForFeishuCard(text))
    if (!next || next === lastPushed || next === pending) return
    pending = next
    const wait = Math.max(0, minIntervalMs - (Date.now() - lastPushAt))
    if (timer) return // 已有待触发的 flush
    timer = setTimeout(() => {
      timer = null
      flush()
    }, wait)
  }

  /**
   * 收尾：一次 card.update 把标题、正文、追加组件、流式开关全部落定。
   *
   * @param {object[]} [o.extraElements] 收尾时追加的组件（如横排常用命令按钮）。
   *   **只能在收尾时加**：流式模式开着的时候卡片回调无法更新卡片，按钮点了不响应。
   * @returns {Promise<boolean>} false = 收尾失败，调用方应改用普通卡片补发回复
   */
  async function finish({ heading, body, template = 'green', extraElements = [], enableForward = true }) {
    if (dead || finished || !cardId) return false
    finished = true // 立刻封死 push，防止在途回调把已定稿的卡搅乱
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    pending = null
    try {
      await chain.catch(() => {}) // 等待在途推送落地，保证 sequence 不乱
      const content = normalizeForFeishuCard(body)
      const res = await client.cardkit.v1.card.update({
        path: { card_id: cardId },
        data: {
          card: {
            type: 'card_json',
            data: JSON.stringify(
              cardJson({
                heading,
                content: content.slice(0, 20000),
                streaming: false, // ← 关流式：不关则聊天栏卡在「[生成中...]」且按钮点了不响应
                template,
                summary: content.replace(/\s+/g, ' ').slice(0, 60),
                extraElements,
                enableForward,
              }),
            ),
          },
          sequence: nextSeq(),
          uuid: randomUUID().slice(0, 64),
        },
      })
      if (res?.code !== 0) throw new Error(`update ${res?.code} ${res?.msg}`)
      return true
    } catch (err) {
      log('stream card finish failed', String(err.message || err).slice(0, 160))
      // 尽力把流式关掉，别留一张永远「生成中」还挡回调的卡
      try {
        await client.cardkit.v1.card.settings({
          path: { card_id: cardId },
          data: {
            settings: JSON.stringify({ config: { streaming_mode: false } }),
            sequence: nextSeq(),
            uuid: randomUUID().slice(0, 64),
          },
        })
      } catch {
        /* 已经尽力 */
      }
      dead = true
      return false
    }
  }

  return {
    start,
    push,
    finish,
    get messageId() {
      return messageId
    },
    get alive() {
      return !dead && !finished && Boolean(cardId)
    },
  }
}
