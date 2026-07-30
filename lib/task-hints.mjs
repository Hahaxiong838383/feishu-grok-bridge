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

/**
 * 给任务 prompt 追加平台要求。
 * 放在**用户指令之后**：越靠近末尾的内容权重越高，放前面会被长指令稀释。
 *
 * @param {string} prompt 用户原始任务
 * @param {object} env
 * @returns {{prompt: string, hints: string[]}} hints 为本次命中的提示 id，供 trace 记录
 */
export function applyTaskHints(prompt, env = process.env) {
  const text = String(prompt || '')
  if (String(env.H_TASK_HINTS || '') === '0') return { prompt: text, hints: [] }
  if (!text.trim()) return { prompt: text, hints: [] }
  const hints = []
  let out = text
  if (isCalendarWriteTask(text)) {
    // 幂等：同一段提示不重复追加（resume / 续跑会带着上一轮的 prompt 再进来）
    if (!out.includes('【平台要求 · 本次涉及创建或修改日程】')) {
      out += `\n${CALENDAR_HINT}`
    }
    hints.push('calendar-description')
  }
  return { prompt: out, hints }
}
