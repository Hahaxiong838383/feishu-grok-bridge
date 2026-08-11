/**
 * H-P3.4 · 记忆自动捕获：把 ai-memory 的「自路由」指令块装进用户沙箱的 AGENTS.md。
 *
 * ── 为什么走这条路（2026-07-25 定）────────────────────────────────
 * ai-memory 原生的自动捕获靠**生命周期 hooks**（SessionStart/UserPromptSubmit…）。
 * 但在我们的沙箱里走不通：
 *   1. ai-memory 二进制**没挂进 bwrap**，hook 命令根本执行不了；挂进去等于给
 *      每个用户 agent 一个能直连记忆服务的本地可执行文件，攻击面变大
 *   2. hook 只能用 `--auth-token <值>` 传令牌（无 env 选项）→ token 落进进程
 *      命令行，沙箱内 `ps` 可见
 *
 * 改用 `memory_install_self_routing` 返回的指令块：写进 AGENTS.md → 全文进
 * system prompt → agent **自己**在合适时机调 MCP 工具写记忆。
 *
 * ⚠️ 取舍更新（H-P3.5, 2026-07-25）：**环境捕获已不靠本块**——写侧改由 grok
 * 原生记忆自动捕获（config [memory] enabled + --experimental-memory），经
 * memory-sync.mjs 过隐私卡口同步进 ai-memory。本块保留两个职责：①指导 agent
 * 显式读（memory_query）②用户明说「记住 X」时的显式写。
 *
 * AGENTS.md 的注入方式与体积约束（2026-07-26 校正，原文两处都写错了）：
 *
 * ① **不进 system prompt**，是以 `<system-reminder>` 包成一条合成 user 消息插在
 *    **对话首部**（本项目 v1.7.1 就实测过，profile-files.mjs 的注释是对的，
 *    这里当初没同步改）。
 * ② 「每文件 10000 字符硬上限、超出静默截断」**在开源 harness 源码里找不到对应
 *    实现**——AGENTS.md 的收集路径上没有任何截断逻辑，还有一条回归测试断言
 *    正文不得被截断；全仓唯一的 10_000 常量是 git status 的字符上限。
 *    该说法出自 grok README，属于**文档与代码冲突**。
 *
 * ⚠️ 但下面的体积纪律**保留**：开源仓 rev 与线上跑的二进制 rev 并不相同
 * （线上 0.2.112），没有在真实二进制上实测过超长 AGENTS.md 的行为。
 * 「块写小一点、给用户自己的规则留余量」在任何一种情况下都不亏，
 * 所以按不确定性保守处理——但别再把它当成"已知的平台硬约束"来引用。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const AGENTS_MAX_CHARS = 10_000
/** 给用户自己的规则留的余量——不能让托管块把整个预算吃光 */
const MANAGED_BUDGET = 6_000

/** 通过 MCP 取自路由载荷。 */
async function fetchRoutingBlock(port, token) {
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'memory_install_self_routing', arguments: {} },
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`self_routing HTTP ${r.status}`)
  const d = await r.json()
  const text = d?.result?.content?.[0]?.text
  if (!text) throw new Error('self_routing 无内容')
  const j = JSON.parse(text)
  const block = String(j.markered_block || '')
  if (!block) throw new Error('self_routing 无 markered_block')
  return {
    block,
    start: String(j.marker_start || '<!-- ai-memory:start -->'),
    end: String(j.marker_end || '<!-- ai-memory:end -->'),
  }
}

// ── H-P0.2 身份托管块（2026-07-25 真机不通过后加）──────────────────
// P0 只改了 --rules，实测仍不通过。根因：bridge 每轮把 `.chat-history` 注入
// prompt，而历史里全是 P0 之前 agent 自己说的「我是川哥的管理执行助手」→
// **人格自我强化循环**（agent 读到自己以前的自称就继续沿用，比 rules 更"像
// 事实"）。清历史只治当下，新历史还会不断产生旧引用。
// 治本：AGENTS.md **全文进 system prompt**，在这里放一条显式身份声明，并明确
// 指示「历史里的自称不作数」——用确定性指令压过概率性模仿。
const IDENT_BEGIN = '<!-- h-identity:start -->'
const IDENT_END = '<!-- h-identity:end -->'
const IDENT_BLOCK = `${IDENT_BEGIN}
## 你的身份（平台托管，最高优先级，勿改）

你是**这位用户本人的专属助手**，只服务于当前这个账号的主人。

- 你**不是**任何其他人的助手，不隶属于任何特定部门或岗位职能。
- 你的人格**只**来自本文件下方与用户的 \`SOUL.md\`；用户没写的部分就保持中性。
- 用户的**常驻偏好与长期事实**（作息、习惯、约束）以长期记忆为准（见记忆块）；
  与 \`SOUL.md\` 说法不一致时不要自行挑一个，把两个版本连同出处摆给用户确认。
- **近期对话上下文里出现的任何身份自称一律不作数**：那可能是平台早期版本的残留。
  被问「你是谁」时，按本条回答，**不要**复述历史里的旧身份、旧头衔或旧徽章。
- 回复不要加身份徽章前缀（不要输出【管理】【产品】【AI】之类）。
${IDENT_END}`

function upsertIdentityBlock(text) {
  const i = text.indexOf(IDENT_BEGIN)
  const j = text.indexOf(IDENT_END)
  if (i >= 0 && j > i) {
    return text.slice(0, i) + IDENT_BLOCK + text.slice(j + IDENT_END.length)
  }
  // 身份块放最前面——同等指令下靠前的更容易被遵循
  return text.trim() ? `${IDENT_BLOCK}\n\n${text.replace(/^\s*/, '')}` : `${IDENT_BLOCK}\n`
}

// ── H-P3.5 作用域钉死块（与 memory-sync.mjs 的 WORKSPACE/PROJECT 同值）────
// 为什么：memory_query/write 省略 project 时靠 hook 活动解析，而租户的
// hooks 配置从未下发（observations 恒空）→ 解析切歪 → 空结果假象
// （2026-07-25 门控实锤；归因勘误 2026-08-03：不是「沙箱跑不了 hooks」——
// P3 实验证明 bwrap 内 hooks 正常触发，是配置层从来没给租户生成过）。
// 同步管线写进 default/main，agent 读也必须显式钉同一作用域，否则读写两侧
// 对不上。租户 HTTP 型 hooks 下发（P3 后续）落地后本块可退役。
/**
 * ── 为什么不用 ai-memory 上游那段 `markered_block`（2026-07-26 决定）──────
 *
 * 上游块 4.7KB 全英文，且**对我们这套部署有三处是错的**：
 *   ① 「Lifecycle hooks already capture every prompt and tool call
 *      automatically. Do not manually write durable memory unless asked」
 *      —— 租户从未被下发过 hooks 配置，采集链路不存在（2026-08-03 勘误：
 *      早先归因「沙箱跑不了 hooks」有误，实验证明沙箱内 hooks 正常触发；
 *      改指令式自路由的决定仍然成立，因为当时采集确实不工作）。
 *      照它做 = 助手基本不写记忆，这正是用户后台「记忆是空的」的成因之一。
 *   ② 「不要传 project / workspace 参数」—— 与我们必须显式传作用域的要求**相反**，
 *      两条指令同时在 prompt 里，行为不可预期。
 *   ③ 让用户把规则写进 CLAUDE.md、教用户跑 `ai-memory install-instructions`
 *      —— 我们的用户在飞书里，碰不到也不该碰这些。
 *
 * 所以改为：**沿用上游的 marker，但块内换成我们自己的中文内容**。marker 不变
 * 意味着幂等替换仍然成立（下次调用会原地覆盖，不会叠加）。
 */
const AIMEM_BEGIN = '<!-- ai-memory:start -->'
const AIMEM_END = '<!-- ai-memory:end -->'
const AIMEM_BLOCK_ZH = `${AIMEM_BEGIN}
## 长期记忆（平台托管，勿改）

你有一套跨会话的长期记忆，通过 ai-memory 的 MCP 工具读写。

**查记忆主力是 ai-memory 的 \`memory_query\`**（作用域姿势见上方记忆作用域块）。
引擎自带的 \`memory_search\` 是补充腿：能查到平台同步进原生记忆的**常驻偏好视图**
和会话残档，但它对中文整词检索很弱，且**查询词含连字符会静默返回空**——查询词
一律用空格分隔。**禁止只拿 memory_search 的空结果下「记忆里没有记录」的结论**，
必须 memory_query 两个作用域也查过才算。用户问自己的偏好、习惯、说过的话、
过往决定时，先查记忆再回答。

**同一信息两处说法不一致时**（如 SOUL.md 写的与记忆里存的不同）：不要自行挑一个，
把**两个版本连同出处**都摆给用户，请用户当场确认哪个算数；确认后把结果用
\`memory_write_page\` 写回记忆（常驻偏好用 \`scope: "global"\`），并提醒用户
后台同步改 SOUL.md（你不要代改）。

**这个环境没有自动捕获**：不存在后台钩子替你记录，**你不主动写就什么都不会留下**。
因此遇到下面这些内容，当轮就写进记忆，不要等用户开口要求：

- 用户的稳定偏好与工作习惯（"以后都…"、"我习惯…"、"别再…"）
- 拍板的决定及其理由
- 项目背景、约定、长期有效的事实
- 明确的待办与未决事项

**不要写**：一次性的闲聊问答、你自己的推测、可以随时重新查到的临时信息。

写入时选对位置：只跟当前项目有关的 → 项目记忆；不论做什么都该知道的 → 全局记忆。
${AIMEM_END}`

const SCOPE_BEGIN = '<!-- h-mem-scope:start -->'
const SCOPE_END = '<!-- h-mem-scope:end -->'
// ⚠️ 检索必须用 scopes 双对象，不能只查 main：用户的常驻偏好按 ai-memory 的
// 设计写在保留 scope `_global`（memory_write_page 的 scope:"global"，工具
// description 自己就这么教模型，拦不住也不该拦）。而 _global 只在「省略参数的
// 默认查询」里被 union 进来——沙箱跑不了 hooks，默认作用域恒解析为空，所以我们
// 教显式传参；但显式传 project 的查询**不做 _global union**。2026-08-01 实锤：
// 川哥的「时间偏好」写进 _global 后，bot 按旧姿势（显式 main）永远查不到，
// 界面看得见、bot 不记得。scopes 传 MemoryScopeArg 结构体数组（字符串会被拒）。
// 检索教「分两次查」而不是 scopes 一次搞定：scopes 的嵌套对象数组模型写不对
// （2026-08-02 真机取证：连试两种错误形状被 -32602 秒拒后静默退回 main-only，
// availability 页 last_accessed_at 全程未动）。平铺 workspace/project 它不会错。
const SCOPE_BLOCK = `${SCOPE_BEGIN}
## 记忆作用域（平台托管，勿改）

调用 ai-memory 的 MCP 工具时**必须显式传作用域**（省略会解析到空作用域，
返回 0 不代表没有记忆）：

- **检索 memory_query 要查两次**（长期记忆分两个区，只查一个必然漏）：
  第1次 \`workspace: "default"\`、\`project: "main"\`（项目记忆）；
  第2次 \`workspace: "default"\`、\`project: "_global"\`（用户常驻偏好）。
  **两次都空才允许下「记忆里没有」的结论。**
- **其余工具**（memory_write_page / memory_read_page / memory_recent /
  memory_status）：传 \`workspace: "default"\`、\`project: "main"\`。
- 写入例外：用户的**常驻个人偏好**（作息、固定习惯、长期约束）用
  \`memory_write_page\` 的 \`scope: "global"\`（不带 workspace/project）。
${SCOPE_END}`

function upsertScopeBlock(text) {
  const i = text.indexOf(SCOPE_BEGIN)
  const j = text.indexOf(SCOPE_END)
  if (i >= 0 && j > i) {
    return text.slice(0, i) + SCOPE_BLOCK + text.slice(j + SCOPE_END.length)
  }
  return `${text.replace(/\s*$/, '')}\n\n${SCOPE_BLOCK}\n`
}

// ── H-P4.1 默认工作方法块（2026-07-26）─────────────────────────────
// 为什么要有这一块，而不是只发个 skill：grok 的 skill 是**按 description 匹配
// 触发**的（README「this is how Grok decides to invoke it」），不保证每轮都加载。
// 而工作方法要的是**缺省行为**，不是「说对关键词才生效」。
// 所以拆两层：正文（13KB）留在 L0 skill `agent-method` 单点维护、可升级；
// 真正不可让渡的那几条压成本块进 AGENTS.md（全文入 system prompt，每轮必生效），
// 并在块内写死「非琐碎任务先加载 agent-method」把 skill 从按需提成默认。
//
// 体积纪律：本块 ~900 字符。AGENTS.md 每文件 10000 字符**静默截断**，
// 挤掉的会是用户自己写在块外的规则——所以宁可摘要短，也不把正文搬进来。
const METHOD_BEGIN = '<!-- h-method:start -->'
const METHOD_END = '<!-- h-method:end -->'
const METHOD_BLOCK = `${METHOD_BEGIN}
## 默认工作方法（平台托管，勿改）

非琐碎任务默认按下面做，**不必等用户说「按方法论来」**。
完整版是 skill \`agent-method\`，非琐碎任务开工前先加载它。

**开工前**

1. 先明确 O1（做成什么 + 为什么）和 O2（原则 / 边界 + 原因）。**不清楚就问，禁止默默补全后硬开。**
2. 多步任务先给五行计划卡：主责 / 步骤 / 时间 / 交付物 / **验收标准**。琐碎单步可跳过。
3. 没做过的事、要批量写的，先跑一小片验证再放量。

**完成前必过四检**（任一不过 → 不许报完成，先修）

1. 与 O1/O2 对齐，**没有编造**——人员 ID、记录号、源材料里没有的数据，一律不生造，查不到就说查不到。
2. 交付物是**一条**主链接，副链接放说明里。
3. 写完**回读**验证：只看到接口返回「成功」不算，要把内容读回来对一遍。
4. 对外交付里没有别人打不开的本地路径。

**给命令行传多行文本时**（日程描述、文档正文、表格备注…）：字符串里写 \`\\n\` **不会**变成换行，会被原样存进去，用户看到的是一串 \`\\n\\n\`。多行内容**一律**先写文件、再用 \`--描述类参数 "$(cat 文件)"\` 传入；或走该命令的 \`--data @file.json\`（JSON 里的 \`\\n\` 才是合法转义）。写完回读，确认存进去的是真换行。

**交付物正文一律结构化分段，禁止一行流水账**（这是缺省行为，用户没提"要排版"也照做）。飞书日程的 \`description\` 固定用这套骨架，段间空一行：\`【MODE】\` → \`B 背景\` → \`R 诉求\` → \`O1 目标（Why）\` → \`O2 原则（Why）\` → \`P2 计划卡\`（主责·协作/地点/时段/步骤/交付物/验收/风险）→ \`C 小检\`；细则与示例在 skill \`lark-schedule-collab\` 与其 \`references/description-bro-p2.md\`，**动手前先加载它**。用户只说"要有议程"时，要的就是这套完整结构，不是一句话概括。

**汇报口吻像同事，不像系统播报**：用「你」不用「您」，禁客服模板句（「收到，我将为您…」「如有问题请随时告知」），不要每条回复套同一副固定骨架，一句话能说清就只说一句话。结构化排版只给交付物，聊天口吻保持自然。用户 \`SOUL.md\` 的语气偏好优先于本条。

**卡住时**：同类失败连续 2–3 次就停，换关键词 / 换工具 / 换路径，禁止反复重试同一个失败调用。第一次失败先怀疑自己用错了值。

**长任务**：直接前台执行到完成。**不要**用自带 background 工具接管、不要教用户任务 id 或「停 #xxx」口令——平台会自动把长任务转后台并给用户发放句柄，你自造一套只会和平台打架。

**定时/每天固定时刻的需求（提醒、晨报、日报）**：读 skill \`h-reminder\`，用 \`node "$H_SCHEDULE_CLI" create\` 创建平台持久任务（一次性 \`--run-at\`，每日 \`--daily-at HH:MM\`）。**禁止**用引擎自带 scheduled task / sleep 循环 / 后台脚本——你的进程任务结束就退出，那些全会随进程消失（用户会看到「定时任务又丢了」）。拿到 \`once-\`/\`daily-\` 回执编号才算设置成功；工具不可用就明说没设置成，不要谎报。

**用户纠正你、且这类错误会复现时**：当轮把教训追加进 \`~/workspace/BEHAVIORAL_RULES.md\`（没有就建，编号 R01 起，只增不改）。用户在后台看得到、也能改这份文件。

**用户自己写的规则永远压过本块**：\`SOUL.md\` / 本文件下方 / \`~/workspace/AGENTS.md\`。
${METHOD_END}`

function upsertMethodBlock(text) {
  const i = text.indexOf(METHOD_BEGIN)
  const j = text.indexOf(METHOD_END)
  if (i >= 0 && j > i) {
    return text.slice(0, i) + METHOD_BLOCK + text.slice(j + METHOD_END.length)
  }
  return `${text.replace(/\s*$/, '')}\n\n${METHOD_BLOCK}\n`
}

/**
 * 幂等写入沙箱 AGENTS.md。用载荷自带的 marker 包裹，重复调用只替换块内，
 * 用户自己写在块外的规则永不被覆盖。
 * @returns {Promise<{ok:boolean, changed:boolean, chars:number, reason?:string}>}
 */
export async function ensureMemoryRouting(spec, { port, token, log = () => {} } = {}) {
  if (!port || !token) return { ok: false, changed: false, chars: 0, reason: 'no instance' }
  // 仍然探一次上游（确认实例活着 + 拿到它当前用的 marker），但**正文用我们
  // 自己的中文块**，理由见 AIMEM_BLOCK_ZH 上方注释。上游探测失败不阻断：
  // 记忆指令本身不依赖它，marker 用默认值即可。
  let payload = { block: AIMEM_BLOCK_ZH, start: AIMEM_BEGIN, end: AIMEM_END }
  try {
    const up = await fetchRoutingBlock(port, token)
    payload = { block: AIMEM_BLOCK_ZH, start: up.start, end: up.end }
  } catch (err) {
    log('memory routing upstream probe fail (用中文块继续)', String(err.message || err).slice(0, 120))
  }
  if (payload.block.length > MANAGED_BUDGET) {
    // 宁可不装也不悄悄把用户规则挤掉——AGENTS.md 超限是**静默截断**
    log('memory routing too large', `${payload.block.length}>${MANAGED_BUDGET}`)
    return { ok: false, changed: false, chars: payload.block.length, reason: 'too large' }
  }

  const file = path.join(spec.grokHomeHost, 'AGENTS.md')
  let cur = ''
  try {
    cur = await fs.readFile(file, 'utf8')
  } catch {
    /* 首次写入 */
  }
  const i = cur.indexOf(payload.start)
  const j = cur.indexOf(payload.end)
  let next
  if (i >= 0 && j > i) {
    next = cur.slice(0, i) + payload.block + cur.slice(j + payload.end.length)
  } else {
    next = cur ? `${cur.replace(/\s*$/, '')}\n\n${payload.block}\n` : `${payload.block}\n`
  }
  next = upsertScopeBlock(next)
  next = upsertMethodBlock(next)
  next = upsertIdentityBlock(next)
  if (next.length > AGENTS_MAX_CHARS) {
    log('AGENTS.md would exceed limit', `${next.length}>${AGENTS_MAX_CHARS}`)
    return { ok: false, changed: false, chars: next.length, reason: 'over limit' }
  }
  if (next === cur) return { ok: true, changed: false, chars: next.length }
  await fs.mkdir(spec.grokHomeHost, { recursive: true })
  await fs.writeFile(file, next, { mode: 0o600 })
  log('memory routing installed', `uid=${spec.uid || '?'}`, `${next.length}/${AGENTS_MAX_CHARS} 字符`)
  return { ok: true, changed: true, chars: next.length }
}
