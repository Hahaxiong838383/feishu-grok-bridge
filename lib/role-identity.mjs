/**
 * 方案 L：身份通道（默认管理 + 产品/AI 短粘滞）
 *
 * 铁律：
 * 1. 无前缀且无有效粘滞 → leader（管理）
 * 2. 产品/AI 显式进入后粘滞 ROLE_STICKY_MS（默认 30min）
 * 3. 「换管理/回到管理」或「管理：」立即清除粘滞
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { stripWrapChars } from './command-probe.mjs'

/** @typedef {'leader'|'pm'|'ai'} RoleId */

export const ROLE_IDS = /** @type {const} */ (['leader', 'pm', 'ai'])

export const ROLE_META = {
  leader: {
    id: 'leader',
    label: '管理',
    aliases: ['管理', 'leader', 'mgr', 'manager', '部门', '绩效', '招聘'],
  },
  pm: {
    id: 'pm',
    label: '产品',
    aliases: ['产品', 'pm', '产品经理', 'prd', '规划'],
  },
  ai: {
    id: 'ai',
    label: 'AI',
    aliases: ['ai', 'AI', '技术', '工程', '研发', 'bridge'],
  },
}

export function stickyMs() {
  const n = Number(process.env.ROLE_STICKY_MS ?? 30 * 60 * 1000)
  return Number.isFinite(n) && n >= 0 ? n : 30 * 60_000
}

export function defaultRoleId() {
  const raw = String(process.env.ROLE_DEFAULT || 'leader').toLowerCase().trim()
  if (raw === 'pm' || raw === 'product' || raw === '产品') return 'pm'
  if (raw === 'ai' || raw === '技术') return 'ai'
  return 'leader'
}

/**
 * Sticky store key: 按人+会话，不含 role/cwd
 * @param {{ chatType?: string, chatId?: string, openId?: string }} p
 */
export function roleStickyKey(p) {
  const chatType = String(p.chatType || 'p2p').toLowerCase()
  const chatId = String(p.chatId || '').trim()
  const openId = String(p.openId || '').trim()
  const isDm =
    chatType === 'p2p' ||
    chatType === 'private' ||
    chatType === 'dm' ||
    chatType === 'direct'
  if (isDm) {
    return `role:dm:${openId || chatId || 'unknown'}`
  }
  return `role:group:${chatId || 'unknown'}:${openId || 'unknown'}`
}

/**
 * @param {string} filePath
 */
export function createRoleStickyStore(filePath, opts = {}) {
  const log = opts.log || (() => {})
  let cache = null
  let chain = Promise.resolve()

  async function read() {
    if (cache) return cache
    try {
      cache = JSON.parse(await fs.readFile(filePath, 'utf8'))
    } catch {
      cache = {}
    }
    return cache
  }

  async function write(map) {
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.tmp`
    await fs.writeFile(tmp, `${JSON.stringify(map, null, 2)}\n`, 'utf8')
    await fs.rename(tmp, filePath)
    cache = map
  }

  function update(fn) {
    const run = chain.then(async () => {
      const map = await read()
      const result = await fn(map)
      await write(map)
      return result
    })
    chain = run.then(
      () => {},
      () => {},
    )
    return run
  }

  return {
    async get(key, now = Date.now()) {
      const map = await read()
      const entry = map[key]
      if (!entry?.role) return null
      if (entry.expiresAt && entry.expiresAt <= now) {
        // lazy expire
        await update((m) => {
          if (m[key]?.expiresAt && m[key].expiresAt <= now) delete m[key]
        }).catch(() => {})
        return null
      }
      return entry
    },
    async set(key, role, now = Date.now()) {
      const ms = stickyMs()
      // leader 不写粘滞（始终是默认）
      if (role === 'leader' || ms <= 0) {
        return update((m) => {
          delete m[key]
          return null
        })
      }
      const entry = {
        role,
        setAt: now,
        expiresAt: now + ms,
      }
      return update((m) => {
        m[key] = entry
        log('role sticky set', key.slice(0, 36), role, `exp=${ms}ms`)
        return entry
      })
    },
    async clear(key) {
      return update((m) => {
        delete m[key]
        log('role sticky clear', key.slice(0, 36))
        return null
      })
    },
  }
}

/**
 * Match role id from a token string.
 * @param {string} token
 * @returns {RoleId|null}
 */
export function matchRoleToken(token) {
  const t = String(token || '').trim().toLowerCase()
  if (!t) return null
  if (
    t === '管理' ||
    t === 'leader' ||
    t === 'mgr' ||
    t === 'manager' ||
    t === '部门管理'
  ) {
    return 'leader'
  }
  if (
    t === '产品' ||
    t === 'pm' ||
    t === '产品经理' ||
    t === 'product'
  ) {
    return 'pm'
  }
  if (t === 'ai' || t === '技术' || t === '工程' || t === '研发') {
    return 'ai'
  }
  return null
}

/**
 * Parse leading role prefix / switch phrase / soft controls.
 * Does not consume /cwd (handled separately).
 *
 * @param {string} text
 * @returns {{
 *   body: string,
 *   explicitRole: RoleId|null,
 *   clearSticky: boolean,
 *   switchOnly: boolean,
 *   isNewTopic: boolean,
 *   isStop: boolean,
 *   isHelp: boolean,
 *   matched: string|null,
 * }}
 */
export function parseRoleDirectives(text) {
  let body = String(text || '').replace(/^\uFEFF/, '')
  // \u63A7\u5236\u8BCD\u63A2\u9488\uFF1A\u5265\u5305\u88F9\u7B26\u53F7\u540E\u7684\u526F\u672C\u2014\u2014\u300C\u505C\u300D\u300E\u65B0\u8BDD\u9898\u300F\u201C\u505C #7076\u201D\u90FD\u8981\u8BA4\u3002
  // \u771F\u673A\u5B9E\u9524\uFF082026-07-27\uFF09\uFF1A\u5DDD\u54E5\u7167\u9A8C\u6536\u5267\u672C\u539F\u6837\u7C98\u8D34\uFF0C\u300C\u505C #7076\u300D\u5E26\u7740\u4E66\u540D\u53F7\uFF0C
  // ^\u951A\u5B9A\u7684\u6B63\u5219\u6574\u4E2A\u6F0F\u8FC7\u3001\u505C\u6B62\u547D\u4EE4\u88AB\u5F53\u4EFB\u52A1\u5582\u7ED9\u5F15\u64CE\u3002command-probe 2026-07-25
  // \u5C31\u5403\u8FC7\u540C\u6B3E\u4E8F\uFF08stripWrapChars \u7684\u7531\u6765\uFF09\uFF0C\u8FD9\u6761\u89E3\u6790\u7EBF\u5F53\u65F6\u6F0F\u6539\u3002
  // \u53EA\u7528\u4E8E**\u6307\u4EE4\u8BC6\u522B**\uFF1B\u4EFB\u52A1\u6B63\u6587\u4ECD\u7528\u539F body\uFF0C\u4E0D\u52A8\u7528\u6237\u5185\u5BB9\u3002
  const probe = stripWrapChars(body)
  let explicitRole = null
  let clearSticky = false
  let switchOnly = false
  let isNewTopic = false
  let isStop = false
  let isHelp = false
  let matched = null

  const take = (m, role, opts = {}) => {
    matched = m[0]
    if (role) explicitRole = role
    if (opts.clearSticky) clearSticky = true
    if (opts.switchOnly) switchOnly = true
    // m[1] may be undefined when phrase-only (e.g. 「换管理」)
    body = String(m[1] ?? '').trim()
  }

  // help
  if (/^(help|帮助|\/help)$/i.test(probe)) {
    return {
      body: '',
      explicitRole: null,
      clearSticky: false,
      switchOnly: false,
      isNewTopic: false,
      isStop: false,
      isHelp: true,
      matched: body.trim(),
    }
  }

  // stop（认 probe：包裹符号剥掉后再匹配）
  {
    const m = probe.match(/^(?:\/(?:stop|取消|中止|停)\b|(?:stop|取消|中止|停))(?:\s+([\s\S]*))?$/i)
    if (m && (!m[1] || !m[1].trim())) {
      return {
        body: '',
        explicitRole: null,
        clearSticky: false,
        switchOnly: false,
        isNewTopic: false,
        isStop: true,
        isHelp: false,
        matched: body.trim(),
      }
    }
    // F5：「停 #ab12」按句柄停后台任务。不加这条，这句会漏过停止解析、
    // 被当成任务原文喂给引擎（实测 regex 带尾串就不算 isStop）。
    // 宽到「任何像 id 的 token」（含 UUID）：真机实锤（2026-07-27）grok 用
    // **自己的** background 工具接管长任务后教用户「停 #<36位UUID>」——用户照
    // 发被当成任务还排了队。停止类消息绝不能入队：是不是平台句柄由 bridge
    // 分流（不是就停当前前台任务），这里只负责别放走。自然语言尾串仍按任务。
    if (m && m[1]) {
      // 全角＃也认（中文输入法直出）
      const hm = m[1].trim().match(/^[#＃]?([0-9a-f][0-9a-f-]{3,42})$/i)
      if (hm) {
        return {
          body: '',
          explicitRole: null,
          clearSticky: false,
          switchOnly: false,
          isNewTopic: false,
          isStop: true,
          stopHandle: hm[1].toLowerCase(),
          isHelp: false,
          matched: body.trim(),
        }
      }
    }
  }

  // new topic /new（同样认 probe）
  {
    const m = probe.match(
      /^(?:\/(?:new|reset|新会话)\b|(?:new|reset|新会话|新话题|换个话题|新开一话题))(?:\s+([\s\S]*))?$/i,
    )
    if (m) {
      const rest = (m[1] || '').trim()
      return {
        body: rest,
        explicitRole: null,
        clearSticky: false,
        switchOnly: false,
        isNewTopic: true,
        isStop: false,
        isHelp: false,
        matched: m[0],
      }
    }
  }

  // switch phrases (line start)
  // 支持「换产品 / 换产品身份 / 切到产品身份：任务…」等口语
  // 注意：必须先吃可选「身份」再吃正文分隔，否则「换产品身份」整句匹配失败 → 落回默认管理
  {
    const m = body.match(
      /^(?:换(?:回)?管理|回到管理|切到管理|切回管理|用管理|进入管理)(?:\s*身份)?(?:[：:\s]+([\s\S]*))?$/i,
    )
    if (m) {
      take(m, 'leader', {
        clearSticky: true,
        switchOnly: !(m[1] && m[1].trim()),
      })
      return {
        body,
        explicitRole,
        clearSticky,
        switchOnly,
        isNewTopic: false,
        isStop: false,
        isHelp: false,
        matched,
      }
    }
  }
  {
    const m = body.match(
      /^(?:换(?:到)?产品|切到产品|切换到产品|用产品|用产品经理|切产品|进入产品)(?:\s*身份)?(?:[：:\s]+([\s\S]*))?$/i,
    )
    if (m) {
      take(m, 'pm', { switchOnly: !(m[1] && m[1].trim()) })
      return {
        body,
        explicitRole,
        clearSticky: false,
        switchOnly,
        isNewTopic: false,
        isStop: false,
        isHelp: false,
        matched,
      }
    }
  }
  {
    // AI / 技术 / 工程 / 研发 同义；「换AI身份」「换技术身份」「AI身份」均进 ai
    // 注意：用AI通道 / 技术通道 须写在「用 AI」之前，否则会被短匹配截断
    const m = body.match(
      /^(?:换\s*(?:AI|技术|工程|研发)|切到\s*(?:AI|技术|工程|研发)|切换到\s*(?:AI|技术|工程|研发)|用AI通道|技术通道|用\s*(?:AI|技术|工程|研发)|进入\s*(?:AI|技术|工程|研发)|(?:AI|技术|工程|研发)\s*身份)(?:\s*身份)?(?:[：:\s]+([\s\S]*))?$/i,
    )
    if (m) {
      take(m, 'ai', { switchOnly: !(m[1] && m[1].trim()) })
      return {
        body,
        explicitRole,
        clearSticky: false,
        switchOnly,
        isNewTopic: false,
        isStop: false,
        isHelp: false,
        matched,
      }
    }
  }

  // bare 「产品身份 / 管理身份」无冒号（与 AI身份 对齐）
  {
    const m = body.match(
      /^(?:产品\s*身份|管理\s*身份)(?:[：:\s]+([\s\S]*))?$/i,
    )
    if (m) {
      const isLeader = /^管理/.test(m[0])
      take(m, isLeader ? 'leader' : 'pm', {
        clearSticky: isLeader,
        switchOnly: !(m[1] && m[1].trim()),
      })
      return {
        body,
        explicitRole,
        clearSticky,
        switchOnly,
        isNewTopic: false,
        isStop: false,
        isHelp: false,
        matched,
      }
    }
  }

  // prefixes: 管理： / 【产品】 / 产品: / 产品身份： / AI： / 工程身份：
  {
    const m = body.match(
      /^(?:【\s*(管理|产品|AI|ai|技术|工程|研发)(?:\s*身份)?\s*】|(管理|产品|AI|ai|技术|工程|研发|leader|pm|product)(?:\s*身份)?\s*[:：])\s*([\s\S]*)$/i,
    )
    if (m) {
      const token = m[1] || m[2]
      const role = matchRoleToken(token)
      const rest = (m[3] || '').trim()
      if (role) {
        return {
          body: rest,
          explicitRole: role,
          clearSticky: role === 'leader',
          switchOnly: !rest,
          isNewTopic: false,
          isStop: false,
          isHelp: false,
          matched: m[0].slice(0, 16),
        }
      }
    }
  }

  return {
    body: body.trim(),
    explicitRole: null,
    clearSticky: false,
    switchOnly: false,
    isNewTopic: false,
    isStop: false,
    isHelp: false,
    matched: null,
  }
}

/**
 * Resolve effective role for an inbound message.
 *
 * @param {{
 *   text: string,
 *   stickyEntry?: { role?: string, expiresAt?: number }|null,
 *   now?: number,
 * }} p
 */
export function resolveRole(p) {
  const now = p.now ?? Date.now()
  const parsed = parseRoleDirectives(p.text)
  const def = defaultRoleId()

  // help 用默认；stop / new 优先粘滞身份，确保打到正确 session
  if (parsed.isHelp) {
    return {
      ...parsed,
      role: def,
      fromSticky: false,
      stickyRemainingMs: 0,
    }
  }
  if (parsed.isStop || parsed.isNewTopic) {
    const st = p.stickyEntry
    if (
      st?.role &&
      (st.role === 'pm' || st.role === 'ai') &&
      (!st.expiresAt || st.expiresAt > now)
    ) {
      return {
        ...parsed,
        role: st.role,
        fromSticky: true,
        stickyRemainingMs: st.expiresAt
          ? Math.max(0, st.expiresAt - now)
          : stickyMs(),
      }
    }
    return {
      ...parsed,
      role: def,
      fromSticky: false,
      stickyRemainingMs: 0,
    }
  }

  if (parsed.explicitRole) {
    const role = parsed.explicitRole
    const stickyRemainingMs =
      role === 'leader' ? 0 : stickyMs()
    return {
      ...parsed,
      role,
      fromSticky: false,
      stickyRemainingMs,
    }
  }

  // sticky only for pm/ai
  const st = p.stickyEntry
  if (
    st?.role &&
    (st.role === 'pm' || st.role === 'ai') &&
    (!st.expiresAt || st.expiresAt > now)
  ) {
    const remaining = st.expiresAt ? Math.max(0, st.expiresAt - now) : stickyMs()
    return {
      ...parsed,
      role: st.role,
      fromSticky: true,
      stickyRemainingMs: remaining,
    }
  }

  return {
    ...parsed,
    role: def,
    fromSticky: false,
    stickyRemainingMs: 0,
  }
}

/**
 * @param {RoleId} role
 * @param {{ root: string, defaultCwd?: string }} opts
 */
export function cwdForRole(role, opts) {
  const home = process.env.HOME || '/home/chuan'
  const root = opts.root
  const defaultCwd =
    opts.defaultCwd ||
    path.join(root, 'workspace')

  const expand = (v) =>
    path.resolve(
      String(v).replace(/^~(?=$|\/)/, home),
    )

  if (role === 'pm') {
    if (process.env.GROK_CWD_PM) return expand(process.env.GROK_CWD_PM)
    return expand(defaultCwd) // 现有 workspace = 产品知识库
  }
  if (role === 'ai') {
    if (process.env.GROK_CWD_AI) return expand(process.env.GROK_CWD_AI)
    return expand(path.join(root)) // bridge 仓本身
  }
  // leader
  if (process.env.GROK_CWD_LEADER) return expand(process.env.GROK_CWD_LEADER)
  return expand(path.join(root, 'workspace', 'leader'))
}

/**
 * Human badge for cards.
 * @param {RoleId} role
 * @param {{ fromSticky?: boolean, stickyRemainingMs?: number }} [extra]
 */
export function roleBadge(role, extra = {}) {
  const label = ROLE_META[role]?.label || role
  if (
    (role === 'pm' || role === 'ai') &&
    extra.fromSticky &&
    extra.stickyRemainingMs > 0
  ) {
    const min = Math.max(1, Math.ceil(extra.stickyRemainingMs / 60000))
    return `【${label} · 粘滞 ${min}min】`
  }
  if ((role === 'pm' || role === 'ai') && !extra.fromSticky) {
    return `【${label}】`
  }
  return `【${label}】`
}

/**
 * Role-specific agent rule bullets (appended after core rules).
 * @param {RoleId} role
 */
export function roleRuleExtras(role) {
  if (role === 'leader') {
    return [
      '【当前身份：管理】',
      '- 视角：目标对齐、优先级、人/协作、绩效、招聘、风险与决策；结论可上会。',
      '- 默认可读产品/工程材料作决策输入，但不要擅自改产品 wiki/BOM/工艺或 bridge 代码，除非用户明确要求落地修改。',
      '- 产出优先：清单、决策建议、周报口径、待办与负责人；少写长代码。',
      '- 工作区以管理目录为主；跨身份材料只读引用并标明来源。',
    ].join('\n')
  }
  if (role === 'pm') {
    return [
      '【当前身份：产品】',
      '- 视角：产品定义、规划、PRD、工艺/BOM、画板与多维表同步、可验收交付物。',
      '- 优先改 workspace 内产品文档/计划；改飞书 wiki 前先读现状再写，升版要有版本与日期。',
      '- 涉及部门目标/绩效时只取作输入，默认不改管理侧结论文档，除非用户要求两边都更新。',
    ].join('\n')
  }
  return [
    '【当前身份：AI】',
    '- 视角：研究、Agent/桥接工程、创新落地、可运行实验与改造方案。',
    '- 可改 bridge 与工程代码；改前读现状，改后尽量跑测试/自检。',
    '- 产品文档与管理清单默认只读，除非用户要求同步改写。',
  ].join('\n')
}
