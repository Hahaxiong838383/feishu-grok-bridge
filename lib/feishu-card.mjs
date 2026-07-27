/**
 * Feishu interactive card helpers (markdown normalize + status cards).
 */

export function splitText(text, limit = 3000) {
  const chunks = []
  let rest = String(text || '')
  while (rest.length > limit) {
    const slice = rest.slice(0, limit)
    const breakAt = Math.max(
      slice.lastIndexOf('\n\n'),
      slice.lastIndexOf('\n'),
      slice.lastIndexOf(' '),
    )
    const cut = breakAt > 800 ? breakAt : limit
    chunks.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) chunks.push(rest)
  return chunks.length ? chunks : ['(空回复)']
}

function looksLikeTableRow(line) {
  const t = String(line || '').trim()
  if (!t.includes('|')) return false
  const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|')
  return cells.length >= 2
}

function looksLikeTableSep(line) {
  const t = String(line || '').trim()
  if (!t.includes('|') || !t.includes('-')) return false
  return /^[\s|:\-]+$/.test(t)
}

export function convertMarkdownTables(text) {
  const lines = String(text || '').split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    const row = lines[i]
    const next = lines[i + 1]
    if (looksLikeTableRow(row) && looksLikeTableSep(next)) {
      const table = []
      while (i < lines.length && looksLikeTableRow(lines[i])) {
        table.push(lines[i])
        i += 1
      }
      const pretty = table
        .filter((l) => !looksLikeTableSep(l))
        .map((l) =>
          l
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((c) => c.trim())
            .join('  ·  '),
        )
      out.push('```')
      out.push(...pretty)
      out.push('```')
      continue
    }
    out.push(row)
    i += 1
  }
  return out.join('\n')
}

/**
 * 剥离 markdown 图片引用。
 *
 * 飞书卡片的 markdown **不接受裸图片路径**：卡片里出现 `![](x.png)` 而没有
 * 随请求传 image_key，整张卡片会被 API 拒绝——
 *   `230099 / ErrCode 11310: the card contains images but no imagekey is passed in`
 * 流式卡同理（`200570 invalid image keys`）。
 *
 * 后果不是「图片显示不出来」而是**整条消息发不出去**：重试三次后降级纯文本，
 * 期间的入队提示卡、执行心跳卡一并消失，用户看到的是长时间死寂 + 突然一段
 * 文字（2026-07-27 路宁真机实锤，agent 回复里带了 qrcode.png 引用）。
 *
 * 所以这里把图片语法换成占位文字：信息保留（用户知道这儿本来有张图），
 * 卡片不再被毒死。真要发图得走上传拿 image_key 的独立链路。
 */
function stripInlineImages(s) {
  return s
    .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_m, alt, src) => {
      const label = String(alt || '').trim() || String(src || '').split('/').pop() || '图片'
      return `［图：${label}］`
    })
    .replace(/<img\b[^>]*>/gi, '［图片］')
}

export function normalizeForFeishuCard(text) {
  let s = String(text || '')
  if (s.includes('\\n') && !s.includes('\n')) {
    s = s.replace(/\\n/g, '\n')
  }
  s = stripInlineImages(s)
  s = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  s = s.replace(/^#{1,3}\s+(.+)$/gm, (_, title) => `**${title.trim()}**`)
  s = s.replace(/^<!--[\s\S]*?-->$/gm, '')
  s = s.replace(/^\s*display\s+render_inline_citation[\s\S]*$/gim, '')
  s = convertMarkdownTables(s)
  s = s.replace(/\n{3,}/g, '\n\n').trim()
  return s || '(空回复)'
}

export function preferCard(text) {
  const s = String(text || '')
  if (s.length < 80 && !/[`|*#\n]/.test(s)) return false
  return (
    s.length >= 60 ||
    /\n/.test(s) ||
    /```|^\s*#{1,6}\s|\*\*|^\s*[-*]\s|^\s*\d+\.\s/m.test(s)
  )
}

/** 卡片按钮只放行飞书自家域名和本平台控制面——防伪造报文把用户导去钓鱼站。 */
const TRUSTED_BUTTON_HOSTS = new Set(['open.feishu.cn', 'open.larksuite.com', 'ai.kidshub.cn'])

export function isTrustedButtonUrl(url) {
  try {
    const u = new URL(String(url))
    return u.protocol === 'https:' && TRUSTED_BUTTON_HOSTS.has(u.hostname)
  } catch {
    return false
  }
}

/**
 * 带按钮的交互卡片。按钮走 `url` 直接打开，不用 card.action.trigger 回调——
 * 用户一次点击就到位（回调式要「点按钮 → 机器人回链接 → 再点链接」两跳）。
 *
 * @param {{text:string,url:string,primary?:boolean}[]} buttons
 *   url 必须过 isTrustedButtonUrl；不可信的直接丢弃（宁可少个按钮不可乱跳）。
 */
export function buildActionCard({ title, body, template = 'blue', buttons = [] }) {
  const actions = buttons
    .filter((b) => b && b.text && isTrustedButtonUrl(b.url))
    .slice(0, 3)
    .map((b) => ({
      tag: 'button',
      text: { tag: 'plain_text', content: String(b.text).slice(0, 20) },
      type: b.primary ? 'primary' : 'default',
      url: String(b.url),
    }))
  const elements = [{ tag: 'markdown', content: normalizeForFeishuCard(body).slice(0, 8000) }]
  if (actions.length) elements.push({ tag: 'action', actions })
  return {
    config: { wide_screen_mode: true, enable_forward: true },
    header: {
      template,
      title: { tag: 'plain_text', content: String(title || 'H 平台').slice(0, 50) },
    },
    elements,
  }
}

/**
 * H-P4 · 常用命令按钮卡片（2026-07-25）。
 *
 * 为什么不用飞书「机器人自定义菜单」（2026-07-25 三路独立复核，结论未变）：
 *   ① 服务端 API 目录搜「菜单」只有**群菜单**，机器人下只有事件没有 CRUD；
 *   ② `application/v7` 更新应用能力配置的 `app_ability_bot` 实际字段只有
 *      `{ enable, message_card_callback_url, i18ns }` —— 没有 menu；
 *   ③ Node SDK 1.71.1（确认为最新版）全仓只有 `menu_tree`（群菜单）。
 * 权限点 `application:bot.menu:write` 确实存在于一键创建预置清单里，但没有
 * 配套公开 API，推测留给「机器人助手」等内部渠道。
 * 另：群菜单文档写死「仅支持群模式为 group」（错误码 232008），单聊无效。
 * → 卡片按钮 + 跟随气泡由网关运行时下发，改按钮零发版，且能按用户动态生成。
 *
 * 按钮走 `behaviors: [{ type: 'callback' }]`（新版卡片回调），点击后飞书推
 * `card.action.trigger` 事件到长连接；旧版 `value` 字段同时保留以兼容。
 *
 * `say` = 该命令对应的**纯文本命令词**。跟随气泡点击后会被飞书转成用户发出的
 * 一条消息，内容就是 `say` —— 所以它必须与 bridge 的文本命令识别严格对齐，
 * 三个词各自的落点：配置 → 配置命令正则；新会话 → role-identity isNewTopic；
 * 我的记忆 → 记忆面板命令正则。改这里必须同步改那三处，否则点了会被当任务。
 */
export const COMMANDS = [
  { key: 'config', text: '⚙️ 配置', say: '配置', desc: '打开我的后台（记忆 / 人格 / 订阅）' },
  { key: 'new_session', text: '🆕 新会话', say: '新会话', desc: '清空上下文重新开始' },
  { key: 'memory', text: '🧠 我的记忆', say: '我的记忆', desc: '看助手记住了什么' },
]

/** 跟随气泡文案（纯文本命令词，最多 3 个 —— 平台上限也是 3）。 */
export const FOLLOW_UP_CONTENTS = COMMANDS.map((c) => c.say)

/**
 * 常用命令按钮的**卡片 JSON 2.0** 版本，横向一排。
 *
 * 为什么要它：跟随气泡（push_follow_up）的字段只有 content 和 i18n_contents，
 * **没有任何布局参数**，客户端固定竖排 —— 想横排只能改用卡片内的按钮。
 * JSON 2.0 里没有 1.0 那种 `tag:"action"` 容器，多个 button 平铺在 body 下会
 * 各占一行；横排要靠**分栏**：column_set → column(direction:"horizontal")→ elements。
 *
 * 回调协议与 1.0 一致（behaviors[{type:'callback',value}]），bridge 的
 * card.action.trigger 处理器不用改。
 *
 * @param {string} sessionKey 发卡片时算好的真实 sessionKey，随按钮带走 —— 回调
 *   里重算要复现 chatType/role/cwd 三个来源，2026-07-25 真机验收正是栽在这。
 * @param {{configUrl?:string, memoryUrl?:string}} [links]
 *   给了链接就走 `open_url` **一次点击直达后台**；没给（控制面不可达 / owner
 *   没有用户后台）就退回 `callback`，由 bridge 异步补一张带按钮的卡（两跳）。
 *
 *   ⚠️ 两种 behavior 不能同时挂：都会触发，等于开链接的同时还多发一张卡。
 *   ⚠️ 链接是 7 天免登地址，等价于登录凭据 —— 带链接的卡必须禁转发，
 *      见 stream-card 的 enableForward。
 */
export function buildCommandButtonsV2(sessionKey = '', links = {}) {
  return {
    tag: 'column_set',
    horizontal_spacing: 'medium',
    margin: '8px 0px 0px 0px',
    columns: [
      {
        tag: 'column',
        width: 'auto',
        direction: 'horizontal', // ← 横排的关键
        horizontal_spacing: 'medium',
        vertical_align: 'center',
        elements: COMMANDS.map((c) => {
          const value = { cmd: c.key }
          if (sessionKey) value.sk = String(sessionKey).slice(0, 200)
          const url =
            c.key === 'config' ? links.configUrl : c.key === 'memory' ? links.memoryUrl : ''
          const behaviors =
            url && isTrustedButtonUrl(url)
              ? [{ type: 'open_url', default_url: url, pc_url: url, ios_url: url, android_url: url }]
              : [{ type: 'callback', value }]
          return {
            tag: 'button',
            text: { tag: 'plain_text', content: c.text },
            type: c.key === 'config' ? 'primary' : 'default',
            size: 'small',
            behaviors,
          }
        }),
      },
    ],
  }
}

/**
 * @param {{title?:string, body?:string, sessionKey?:string}} opts
 *   sessionKey：**发卡片时**当前会话的 sticky key。带上它，回调里就不必重算
 *   （重算要复现 chatType/role/cwd 三个来源，2026-07-25 真机验收时正是这里
 *   三处硬编码写错；发卡片的地方本来就知道真值，直接带走最可靠）。
 */
export function buildCommandCard({ title = '常用命令', body = '', sessionKey = '' } = {}) {
  const actions = COMMANDS.map((c) => {
    const value = { cmd: c.key }
    if (sessionKey) value.sk = String(sessionKey).slice(0, 200)
    return {
      tag: 'button',
      text: { tag: 'plain_text', content: c.text },
      type: c.key === 'config' ? 'primary' : 'default',
      // 新版回调协议
      behaviors: [{ type: 'callback', value }],
      // 旧版兼容（部分客户端只读 value）
      value,
    }
  })
  const elements = []
  if (body) {
    elements.push({ tag: 'markdown', content: normalizeForFeishuCard(body).slice(0, 4000) })
  }
  elements.push({ tag: 'action', actions })
  elements.push({
    tag: 'note',
    elements: [
      {
        tag: 'plain_text',
        content: COMMANDS.map((c) => `${c.text} ${c.desc}`).join('　·　').slice(0, 200),
      },
    ],
  })
  return {
    config: { wide_screen_mode: true, enable_forward: false, update_multi: true },
    header: {
      template: 'blue',
      title: { tag: 'plain_text', content: String(title).slice(0, 50) },
    },
    elements,
  }
}

/**
 * F4 · 配置快照列表卡。正文列最近几版，底部给最近 RESTORE_BUTTONS 版的恢复
 * 回调按钮（点了先回**确认卡**，不直接恢复——penguin 显式 confirm 的 H 形态）。
 * 恢复不做文字命令：版本号打错字=恢复错版本，按钮把版本号钉死在 value 里。
 */
export function buildSnapshotListCard({ headline = '', snapshots = [], owner = '' } = {}) {
  const RESTORE_BUTTONS = 3
  const LIST_ROWS = 5
  // meta.json 落在用户树里 = 沙箱内引擎可写。这些字段直接拼进平台身份下发的
  // 卡片 markdown，必须出站硬化：白名单查表（未命中回落固定字面量，绝不回落
  // 原值）、数字强转、时间格式先校验。normalizeForFeishuCard 不做转义，别指望它。
  const TRIG = { auto: '自动', manual: '手动', 'pre-restore': '恢复前备份', recovered: '磁盘恢复' }
  const fmt = (s) => {
    // meta 存 UTC ISO（正确），只在展示时转用户时区——否则所有版本时间早 8 小时，
    // 用户按时间选版本会选错。
    const d = new Date(String(s.at || ''))
    const at = Number.isNaN(d.getTime())
      ? '—'
      : d.toLocaleString('zh-CN', {
          timeZone: 'Asia/Shanghai',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
    const trig = Object.prototype.hasOwnProperty.call(TRIG, s.trigger) ? TRIG[s.trigger] : '未知'
    const files = Number.isFinite(Number(s.files)) ? Math.max(0, Math.trunc(Number(s.files))) : null
    return `**v${Number(s.v)}** · ${at} · ${trig}${files === null ? '' : ` · ${files} 文件`}`
  }
  const recent = snapshots.slice(-LIST_ROWS).reverse()
  const lines = [
    ...(headline ? [headline, ''] : []),
    ...(recent.length ? recent.map(fmt) : ['（还没有快照——配置一有变化会自动归档第一版）']),
  ]
  const elements = [{ tag: 'markdown', content: lines.join('\n').slice(0, 4000) }]
  const actions = snapshots.slice(-RESTORE_BUTTONS).reverse().map((s) => {
    const value = { cmd: 'snap_restore', v: s.v }
    if (owner) value.uid = String(owner).slice(0, 64)
    return {
      tag: 'button',
      text: { tag: 'plain_text', content: `⏪ 恢复 v${s.v}` },
      type: 'default',
      behaviors: [{ type: 'callback', value }],
      value,
    }
  })
  if (actions.length) elements.push({ tag: 'action', actions })
  elements.push({
    tag: 'note',
    elements: [
      {
        tag: 'plain_text',
        content: '快照只含配置（人格/托管块/技能），不含记忆与凭据。恢复前会自动备份当前配置，可再恢复回来。',
      },
    ],
  })
  return {
    config: { wide_screen_mode: true, enable_forward: false, update_multi: true },
    header: {
      template: 'blue',
      title: { tag: 'plain_text', content: '📦 配置快照' },
    },
    elements,
  }
}

/** F4 · 恢复确认卡（第二跳）：把版本号复述一遍，确认/取消都走回调。 */
export function buildSnapshotConfirmCard(version, owner = '') {
  const v = Number(version)
  const mk = (text, cmd, type) => {
    const value = { cmd, v }
    if (owner) value.uid = String(owner).slice(0, 64)
    return {
      tag: 'button',
      text: { tag: 'plain_text', content: text },
      type,
      behaviors: [{ type: 'callback', value }],
      value,
    }
  }
  return {
    config: { wide_screen_mode: true, enable_forward: false, update_multi: true },
    header: {
      template: 'orange',
      title: { tag: 'plain_text', content: `⏪ 确认恢复到 v${v}？` },
    },
    elements: [
      {
        tag: 'markdown',
        content: [
          `即将把**配置**（人格 / AGENTS 托管块 / 技能）恢复到快照 **v${v}**。`,
          '',
          '- 当前配置会先自动存为新快照，随时可以再恢复回来',
          '- 记忆、会话历史、订阅凭据**不受影响**',
          '- 技能目录里的大文件 / 软链等未收录内容会原样保留',
          '- 恢复期间请先别给助手派新任务',
        ].join('\n'),
      },
      {
        tag: 'action',
        actions: [mk('✅ 确认恢复', 'snap_confirm', 'danger'), mk('取消', 'snap_cancel', 'default')],
      },
    ],
  }
}

export function buildStatusCard({ title, body, template = 'blue' }) {
  const content = normalizeForFeishuCard(body)
  return {
    config: {
      wide_screen_mode: true,
      enable_forward: true,
    },
    header: {
      template,
      title: {
        tag: 'plain_text',
        content: String(title || 'Grok').slice(0, 50),
      },
    },
    elements: [
      {
        tag: 'markdown',
        content: content.slice(0, 10000),
      },
    ],
  }
}
