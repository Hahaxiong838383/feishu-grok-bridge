/**
 * H 平台 · 任务级要求注入（task hints）。
 *
 * ## 为什么要有这个（2026-07-31 取证结论）
 * 「日程描述要写成完整骨架」这条规矩，此前只存在于 skill 和 AGENTS.md 托管块里——
 * 都是**软约束**。四轮真机验证下来结论很清楚：
 *   - prompt 里**带要求**时，Bot 每次都写对（07-30 两次验收成功，trace 可查）
 *   - prompt 里**不带要求**时，Bot 反复写成一行流水账（07-31 川哥四次实测）
 * 而我当时的验收 prompt 恰好都带着「描述必须是完整分段结构」「要有详细议程」，
 * 等于**考试时把答案印在卷子上**，所以一直没测出缺省行为其实没建立。
 *
 * 既然已知「有要求就写得对」，就别再指望 Bot 自己记得——**由平台在分发任务时补上**。
 *
 * ## 为什么不做成拦截门
 * 2026-07-31 试过 PreToolUse 拦截，判据反复出错（惩罚正确行为、正确传参姿势反而
 * 成了绕过路径），而且**拦下之后 Bot 并不改**，只是绕两圈再放行。已整体回滚。
 * 注入不拦任何东西：不会误伤、不会把任务卡死，且每次必然生效。
 *
 * ## 边界
 * 这仍然是**给信息**，不是强制——它把命中率从「靠记忆」提到「每次都被提醒」，
 * 但不保证 100%。真要 100% 得靠出口侧校验，那是另一个量级的工程。
 */

/** 写类日程意图：动词 + 对象 同时命中才算。查询类不含这些动词，天然不命中。 */
const WRITE_VERB =
  /(约|建|创建|新建|安排|预约|发起|加个|加一个|添加|定个|定一个|排个|排一个|改|修改|更新|调整|挪|改期|重新安排)/
const CAL_OBJECT = /(日程|会议|例会|周会|站会|约会|面谈|评审会|沟通会|会面|日历)/

/**
 * 名词短语归一：「日程安排 / 会议安排 / 工作安排」里的「安排」是名词不是动词。
 * 不先剔掉它，「看看我今天的日程安排」会被误判成写任务（真实用例，测试②抓到）。
 */
const NOUN_PHRASE = /(日程|会议|工作|时间|行程)安排/g

/** 该任务是否是「创建或修改日程」。写动词 + 日程对象 同时命中才算。 */
export function isCalendarWriteTask(text) {
  const raw = String(text || '')
  if (!raw) return false
  const s = raw.replace(NOUN_PHRASE, '$1')
  return WRITE_VERB.test(s) && CAL_OBJECT.test(s)
}

/**
 * 日程描述的要求。刻意写得**可直接照抄**——只说「要有结构」而不给写法时，
 * Bot 会卡在「多行怎么传」上，然后退回一行流水账（真机实证）。
 */
export const CALENDAR_HINT = [
  '',
  '---',
  '【平台要求 · 本次涉及创建或修改日程】',
  '动手前**先加载 skill `lark-schedule-collab`**，并读它的',
  '`references/description-bro-p2.md`（骨架细则与完整范例都在里面，不要凭记忆写）。',
  '描述（description）必须写成完整分段骨架，**即使用户没有提「要议程」也照样这么写**：',
  '  【模式】→ B 背景 → R 诉求 → O1 目标（Why）→ O2 原则（Why）',
  '  → P2 计划卡（主责·协作/地点/时段/步骤/交付物/验收/风险）→ C 小检',
  '段与段之间空一行。',
  '',
  '多行文本**不能直接内联**——字符串里的 \\n 不会变成换行，会被原样存进去，',
  '用户看到的是一串字面的 \\n。必须两步走：',
  '  第1步  cat > /tmp/h-desc.md <<\'EOF\'  ...骨架正文...  EOF',
  '  第2步  lark-cli calendar +create ... --description "$(cat /tmp/h-desc.md)"',
  '写完用 +get 回读，确认存进去的是真换行（grep 字面 \\n 应为 0 条）。',
].join('\n')

// Feishu's native seat books via a typed calendar tool. Keep the agenda contract
// here so the dispatcher gives this engine one complete, executable instruction.
const SEAT_CALENDAR_HINT = [
  '',
  '---',
  '【平台要求 · 本次涉及创建或修改日程】',
  '本人单次日程并预订会议室：直接调用 h-private-file 的 book_my_room，传 title、start、end 和 description。用户说任选时由工具实时选择空闲会议室，不需要指定房间。仅查询空闲用 find_free_rooms。',
  '日程说明已在此展开：按【模式】、B 背景、R 诉求、O1 目标、O2 原则、P2 安排、C 验收组织简短描述，段间用真正的换行。只写用户提供或能确认的信息。测试日程可用简短测试目的和验收标准。',
  '时间使用北京时间和明确的时区。实际会议室、日程及描述由工具写入并回读，只有 reservation=accepted 才可报告预订成功。',
  '该席位已经提供本项操作的调度规则。本轮直接使用上述工具，无需读取额外的 Skill 文件或运行终端命令。多人邀请、修改现有日程等超出此工具的请求，应说明支持范围。',
].join('\n')

/**
 * 记忆回忆类问题：用户在问「我的偏好 / 我说过什么 / 你记得吗」。
 *
 * 为什么值得单独一类（2026-08-02 产品专家真机翻车）：grok 有**两套记忆工具并存**
 * ——引擎自带 memory_search（只搜本地会话残档）和平台 ai-memory 的 memory_query
 * （长期记忆与用户偏好在这）。川哥问「我的时间偏好是什么」，Bot 调了 memory_search
 * → 原生目录里本来就没有 → 回答「记忆中也无相关记录」，而正主就躺在 ai-memory
 * 的 _global 里。托管块教了参数姿势，但**工具选择**这步就走岔了。
 */
const RECALL_SIGNAL =
  /(我的(时间|工作|沟通|会议)?(偏好|习惯|作息|约束)|记得|记住过|记过|上次说|之前说过?|我说过|有没有记|记忆里|你还记)/

/** 该任务是否在回忆用户的偏好/过往。 */
export function isMemoryRecallTask(text) {
  const raw = String(text || '')
  if (!raw) return false
  return RECALL_SIGNAL.test(raw)
}

// ⚠️ 教法刻意用「分两次查」而不是 scopes 一次搞定：scopes 要嵌套对象数组
// （[{workspace,project},…]），真机取证（2026-08-02 00:11 任务）里 grok 连试
// 两种错误形状被 -32602 秒拒（unified.jsonl 两个 7ms 失败），然后静默退回
// main-only 查空——availability 页的 last_accessed_at 全程没动，坐实从未命中。
// workspace/project 平铺形状它天天在用，不会写错。两次查询语义与 scopes 等价。
export const MEMORY_RECALL_HINT = [
  '',
  '---',
  '【平台要求 · 本次在回忆用户的偏好或过往】',
  '回答前**必须先查 ai-memory**：调 MCP 工具 `memory_query` **两次**（长期记忆分两个区）：',
  '  第1次  workspace: "default", project: "main"      （项目记忆）',
  '  第2次  workspace: "default", project: "_global"   （常驻偏好——作息/习惯/长期约束多半在这）',
  '**两次都空才允许说「记忆里没有」。**',
  '引擎自带的 memory_search 只覆盖本地会话残档，查不到长期记忆——它查不到不算数。',
].join('\n')

/**
 * 飞书资源链接的范围参数（P2c+ · 2026-08-03 双 bot 同题分歧事故）。
 *
 * 为什么：任务 URL 带 `&view=vewX` 时，view 是任务范围的一部分，但模型自由
 * 发挥时最先丢的就是它——真机同题两个 bot：一个无视 view 读了全表（不忠实但
 * 读全对了数），一个声称「按视图全量」实际读到全表 ~27% 碎片就收尾（范围错+
 * 数据残缺+来源标注错误）。读全量护栏（has_more 判定）对范围错误全盲：offset
 * 翻过头的空页 has_more 照样 false。所以由平台把 URL 参数原文抠出来、连同读取
 * 纪律一起注入任务；出口侧配 Stop hook 判定⑤（范围披露门）成闭环。
 */
const FEISHU_RES_URL_RE =
  /https?:\/\/[a-z0-9-]+\.(?:feishu\.cn|larksuite\.com)\/(?:wiki|base|sheets|docx|docs|file)\/[A-Za-z0-9]+\?[^\s'"）)】>]+/g

/** 从消息里抠飞书资源链接的范围参数（table/view/sheet；值必须是纯字母数字 id 形态）。 */
export function extractFeishuUrlScopes(text) {
  const raw = String(text || '')
  if (!raw) return []
  const out = []
  for (const m of raw.matchAll(FEISHU_RES_URL_RE)) {
    const q = m[0].split('?')[1] || ''
    const params = {}
    for (const kv of q.split('&')) {
      const [k, v = ''] = kv.split('=')
      if (['table', 'view', 'sheet'].includes(k) && /^[A-Za-z0-9]{4,}$/.test(v)) params[k] = v
    }
    if (Object.keys(params).length) out.push(params)
  }
  return out
}

/** 范围 hint：把 URL 里的实际参数值写进要求（具名比泛称约束力强）。 */
export function buildUrlScopeHint(scopes) {
  const parts = []
  for (const s of scopes) {
    const seg = []
    if (s.table) seg.push(`table=${s.table}`)
    if (s.view) seg.push(`view=${s.view}`)
    if (s.sheet) seg.push(`sheet=${s.sheet}`)
    if (seg.length) parts.push(seg.join('、'))
  }
  const spec = [...new Set(parts)].join('；')
  return [
    '',
    '---',
    '【平台要求 · 任务链接带范围参数】',
    `链接里指定了 ${spec} —— 这些参数是任务范围的一部分：`,
    '- 每次读取调用都必须带上它们（如 record-list 加 --table-id/--view-id），',
    '  不得漂移到其他视图或全表；确需超出该范围（如范围内没有结果想扩大搜索），',
    '  必须在结论里明确写出「已超出链接指定范围，实际读取了 XX」。',
    '- 读视图内容用封装命令（base +record-list --view-id 等）按 Meta 的',
    '  has_more 翻页到底；**禁用裸 api GET /records?view_id= 当视图数据**',
    '  ——那只按视图排序、不应用视图筛选，是假全量。读全表（链接无 view',
    '  参数）才可用裸 api --page-all。出现返回 0 条的页说明分页参数写错',
    '  了，停下检查参数，不能当作「已读完」。',
    '- 最终结论必须披露：实际读取范围（表/视图 id）+ 累计读取条数。',
    '  基于不完整读取给出的数字是错误答案。',
  ].join('\n')
}

/**
 * 给任务 prompt 追加平台要求。
 * 放在**用户指令之后**：越靠近末尾的内容权重越高，放前面会被长指令稀释。
 *
 * @param {string} prompt 用户原始任务
 * @param {object} env
 * @returns {{prompt: string, hints: string[]}} hints 为本次命中的提示 id，供 trace 记录
 */
export function applyTaskHints(prompt, env = process.env, engine = 'grok') {
  const text = String(prompt || '')
  if (String(env.H_TASK_HINTS || '') === '0') return { prompt: text, hints: [] }
  if (!text.trim()) return { prompt: text, hints: [] }
  const hints = []
  let out = text
  if (isCalendarWriteTask(text)) {
    // 幂等：同一段提示不重复追加（resume / 续跑会带着上一轮的 prompt 再进来）
    const calendarHint = engine === 'antigravity' ? SEAT_CALENDAR_HINT : CALENDAR_HINT
    if (engine === 'antigravity') out = out.replace('\n' + CALENDAR_HINT, '\n' + calendarHint)
    if (!out.includes('【平台要求 · 本次涉及创建或修改日程】')) {
      out += `\n${calendarHint}`
    }
    hints.push('calendar-description')
  }
  if (isMemoryRecallTask(text)) {
    if (!out.includes('【平台要求 · 本次在回忆用户的偏好或过往】')) {
      out += `\n${MEMORY_RECALL_HINT}`
    }
    hints.push('memory-recall')
  }
  const urlScopes = extractFeishuUrlScopes(text)
  const officeLink = /https:\/\/[a-z0-9-]+\.(?:feishu\.cn|larksuite\.com)\/(?:docx|docs|sheets|wiki|base)\//i.test(text)
  const linkedBase = /https:\/\/[a-z0-9-]+\.(?:feishu\.cn|larksuite\.com)\/(?:wiki|base)\//i.test(text) && /多维表格|销售进展|仪表盘|[?&]table=(?:tbl|blk)/.test(text)
  if (engine === 'antigravity' && officeLink) {
    const previous = buildUrlScopeHint(urlScopes)
    out = out.replace('\n' + previous, '')
    if (!out.includes('【席位飞书资料读取】')) {
      out += '\n【席位飞书资料读取】读取本条消息的飞书文档、电子表格、多维表格或知识库请直接调用 h-private-file 的 read_linked_office，link 和 page 从字符串 "0" 开始。按链接限定的文档、工作表、范围或仪表盘读取。more 为真才继续翻页。报告实际读取范围和数量；组件清单不能作为销售额。无需运行 lark-cli 或读取 Skill。'
    }
    hints.push(linkedBase?'linked-base':'linked-office')
  } else if (urlScopes.length) {
    if (!out.includes('【平台要求 · 任务链接带范围参数】')) {
      out += `\n${buildUrlScopeHint(urlScopes)}`
    }
    hints.push('url-scope')
  }
  return { prompt: out, hints }
}
