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
export const MENU_RE = new RegExp(`^(?:/?menu|/?菜单|常用命令|命令面板)${TRAIL}$`, 'i')

/**
 * @param {string} raw 用户原文
 * @returns {'config'|'memory'|'menu'|''} 命中的命令；'' 表示不是命令，按任务处理
 */
export function matchCommand(raw) {
  const probe = stripWrapChars(raw)
  if (!probe) return ''
  if (CONFIG_RE.test(probe)) return 'config'
  if (MEMORY_RE.test(probe)) return 'memory'
  if (MENU_RE.test(probe)) return 'menu'
  return ''
}
