/**
 * 纯文本命令探针（无副作用，可单测）。
 *
 * 为什么单独成文件：bridge.mjs 是入口，import 它会把整个网关跑起来 —— 命令
 * 识别是最该被单测覆盖的一环（2026-07-25 栽过一次），必须能独立引入。
 *
 * ⚠️ 与 feishu-card.mjs 的 `COMMANDS[].say` 严格耦合：跟随气泡点击后飞书会以
 * 用户身份发出 `say` 那段文本，这里认不出来就会被当普通任务丢给 agent
 * （静默降级，不报错不告警）。改任一侧都要跑 test/command-probe.test.mjs。
 */

/**
 * 剥掉命令词外面的包裹符号（引号/书名号/括号/反引号…）。
 *
 * 真机教训（2026-07-25）：帮助文案里命令是用反引号包着的（`菜单`），川哥照着
 * 发成了「菜单」——带书名号 4 个字符，完全匹配落空。命令识别不该输在标点上。
 */
const WRAP_CHARS =
  /^[\s`'"「」『』《》〈〉“”‘’()（）\[\]【】]+|[\s`'"「」『』《》〈〉“”‘’()（）\[\]【】]+$/g

export function stripWrapChars(s) {
  return String(s || '').trim().replace(WRAP_CHARS, '').trim()
}

/** 尾随的语气标点（「配置！」「菜单。」）一并容忍。 */
const TRAIL = '[\\s!！.。~～]*'

export const CONFIG_RE = new RegExp(
  `^(?:/config|配置|绑定|绑定订阅|登录|设置订阅|配置中心|控制台|面板)${TRAIL}$`,
  'i',
)
export const MEMORY_RE = new RegExp(
  `^(?:/memory|我的记忆|记忆|记忆面板|查看记忆|我的记忆面板)${TRAIL}$`,
  'i',
)
export const SKILL_RE = new RegExp(
  `^(?:/skill|/skills|创建[ ]?skill|优化[ ]?skill|创建技能|优化技能|沉淀为[ ]?skill|技能建议)${TRAIL}$`,
  'i',
)
/**
 * 权限对账：网关代答（**纯读**，只跑一次 lark-cli 探测）。
 *
 * 为什么要给用户一个主动入口：「后台开了 ≠ Bot 能用」这个差异今天在真机上
 * 解释了三轮才说清。用户随时能自查，比每次撞墙再解释省事得多。
 */
export const SCOPES_RE = new RegExp(
  `^(?:/scopes|/permissions|权限|我的权限|权限对账|权限状态|权限检查|看权限|查权限)${TRAIL}$`,
  'i',
)
export const MENU_RE = new RegExp(`^(?:/?menu|/?菜单|常用命令|命令面板)${TRAIL}$`, 'i')
/** F5 后台任务面板：网关代答（列注册表），**纯读**——查进度绝不影响任务本身。 */
export const PROGRESS_RE = new RegExp(
  `^(?:/tasks|/progress|进度|任务进度|后台任务|查进度|进度呢|任务列表|任务历史|会话历史|历史任务|任务面板)${TRAIL}$`,
  'i',
)
const PROGRESS_MAX_LEN = 28
const PROGRESS_ACTION_RE = /^(?:请)?(?:帮我|替我|给我|把|整理|分析|导出|写|生成|做|设计|实现|修改|修复|开发|创建)/
const PROGRESS_NOUN_RE = /后台|长任务|任务/
const PROGRESS_STATUS_RE =
  /有没有|是否有|还有|还在|正在|在跑|在执行|运行|进度|状态|情况|怎么样|跑完|完成|结束/
// 「飞书任务 / 飞书日程 / 待办」是用户业务数据，不是 Bridge 后台任务。
// 这类请求即使很短、同时出现「任务」「完成」，也必须交给 Runner 调 lark-task /
// lark-calendar；否则会被任务面板抢走，用户看到的是完全无关的平台账本。
const BUSINESS_TASK_RE = /飞书(?:任务|日程|待办)|日程|待办|清单|lark[- ]?(?:task|calendar)/i

/** 短句问「后台还有任务吗」必须读平台注册表，禁止交给 Runner 用 ps/旧日志猜。 */
export function looksLikeProgressAsk(probe) {
  const source = String(probe || '').trim()
  if (/^(?:后台\s*)?#[a-f0-9]{4}\b/i.test(source)) {
    const question = source.replace(/^(?:后台\s*)?#[a-f0-9]{4}(?:\s*·\s*已跑\s*(?:\d+\s*分(?:\s*\d+s)?|\d+s)\s*·)?[\s，,]*/i, '')
    const parts = question.split(/[，,。？！?!\s]+/).filter(Boolean)
    return parts.length > 0 && parts.every(s =>
      /^(?:(?:这个|该)?任务)?(?:什么情况|进度(?:呢|如何|怎么样)?|状态(?:如何)?|完成到哪[里儿]?了?|完成了[吗么]|跑完了[吗么]|怎么(?:还)?没(?:有)?输出)$/.test(s))
  }
  if (!source || Array.from(source).length > PROGRESS_MAX_LEN) return false
  if (PROGRESS_ACTION_RE.test(source)) return false
  if (BUSINESS_TASK_RE.test(source)) return false
  return PROGRESS_NOUN_RE.test(source) && PROGRESS_STATUS_RE.test(source)
}
/** F4 配置快照：打一张 + 列版本（恢复走卡片按钮，不做文字「恢复 vN」——版本号打错=恢复错版本）。 */
export const SNAPSHOT_RE = new RegExp(
  `^(?:/snapshot|快照|配置快照|备份配置|配置备份|快照列表)${TRAIL}$`,
  'i',
)

/**
 * 「授权」类问法（2026-07-26 加）。
 *
 * 起因：平台推了补授权卡片，川哥在手机上授权完，回来对 bot 说
 * 「我刚刚已经完成授权了，你检查一下」——助手看不到控制面的用户记录，答不了；
 * 而它的技能库里唯一认识的「授权」是 lark-cli 登录，于是跑去 `lark-cli config
 * init --new`，给了一条**完全无关**的授权链接，还挂了两个等 stdin 的进程。
 *
 * 所以这类问法必须在网关层截住、拿控制面真值回答，**不能交给 LLM 猜**。
 *
 * 匹配分两档：
 *   1) 短命令词精确匹配（授权状态 / 补授权 …）
 *   2) **整条消息 ≤ AUTH_MAX_LEN 且含「授权」** —— 上面那句 16 字正属此档。
 *      短消息里提「授权」几乎不可能是别的意思；长消息是真任务，不拦。
 * 例外：带 lark / cli / skill 字样的一律放行 —— 那是在说别的系统的授权。
 */
const AUTH_MAX_LEN = 20
const AUTH_OTHER_SYSTEM_RE = /lark|cli|skill|github|gitlab|npm/i
export const AUTH_RE = new RegExp(
  `^(?:/auth|授权|授权状态|补授权|重新授权|授权好了|授权完成|检查授权|查授权)${TRAIL}$`,
  'i',
)

/**
 * 「什么模型」类问法（2026-08-03 川哥拍板：网关代答拿真值）。
 *
 * 起因：模型对「你是什么模型」没有版本认知——租户答「Grok 4」、答「看不到
 * build 名」，owner 答的是订阅通道品牌展示，四种回答都不是证据；而同一天刚
 * 发生 resume 粘旧模型事故（观测全绿、实际在 4.20 上跑了大半天）。这类问题
 * 必须在网关层截住、拿 config 钉定值 + unified.jsonl 实际调用值回答，
 * 两值并示——不一致本身就是排障信号。
 *
 * 匹配两档（与 auth 同构）：精确命令词；短消息（≤20 字）含「模型」+ 问句
 * 特征词。带训练/部署/生成等任务动词的一律放行——那是真任务。
 */
export const MODEL_RE = new RegExp(
  `^(?:/model|模型|当前模型|什么模型|模型型号|模型版本|查模型|看模型|模型信息)${TRAIL}$`,
  'i',
)
const MODEL_MAX_LEN = 20
const MODEL_TASK_RE = /训练|微调|部署|下载|评估|测试|对比|生成|画|图片|文件|表格|文档|代码|价格|收费|api|调用|接口|数据/i
export function looksLikeModelAsk(probe) {
  const s = String(probe || '')
  if (!s.includes('模型')) return false
  if (MODEL_TASK_RE.test(s)) return false
  if (!/什么|啥|哪个|哪种|型号|版本|当前|现在|是谁/.test(s)) return false
  return Array.from(s).length <= MODEL_MAX_LEN
}

/** 第二档：短消息含「授权」。单独导出便于单测锁边界。 */
export function looksLikeAuthAsk(probe) {
  const s = String(probe || '')
  if (!s.includes('授权')) return false
  if (AUTH_OTHER_SYSTEM_RE.test(s)) return false
  // 用 Array.from 数字符：中文按码点算，别用 UTF-16 length 误判
  return Array.from(s).length <= AUTH_MAX_LEN
}

/**
 * @param {string} raw 用户原文
 * @returns {'config'|'memory'|'skill'|'menu'|'snapshot'|'progress'|'scopes'|'model'|'auth'|''} 命中的命令；'' 表示按任务处理
 */
export function matchCommand(raw) {
  const probe = stripWrapChars(raw)
  if (!probe) return ''
  if (CONFIG_RE.test(probe)) return 'config'
  if (MEMORY_RE.test(probe)) return 'memory'
  if (SKILL_RE.test(probe)) return 'skill'
  if (MENU_RE.test(probe)) return 'menu'
  if (SNAPSHOT_RE.test(probe)) return 'snapshot'
  if (PROGRESS_RE.test(probe) || looksLikeProgressAsk(probe)) return 'progress'
  // 「权限」（看对账表）与「授权」（走发卡流程）是两件事，词面也不重叠：
  // looksLikeAuthAsk 要求含「授权」二字，"权限" 不含，抢不走。
  if (SCOPES_RE.test(probe)) return 'scopes'
  // 「模型」与「授权/权限」词面不重叠，互不抢；放 auth 之前（auth 第二档最宽）
  if (MODEL_RE.test(probe) || looksLikeModelAsk(probe)) return 'model'
  // 授权放最后：前面几个是精确命令词，别被这条较宽的规则抢走
  if (AUTH_RE.test(probe) || looksLikeAuthAsk(probe)) return 'auth'
  return ''
}
