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
 * AGENTS.md 约束（grok README 实测）：全文追加进 system prompt，**每文件 10000
 * 字符硬上限，超出静默截断**。所以写入前必须算长度并留余量给用户自己的规则。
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
- 你的人格与偏好**只**来自本文件下方与用户的 \`SOUL.md\`；用户没写的部分就保持中性。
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
// 为什么：memory_query/write 省略 project 时靠 hook 活动解析，沙箱内没有
// hooks → 解析切歪 → 空结果假象（2026-07-25 门控实锤）。同步管线写进
// default/main，agent 读也必须显式钉同一作用域，否则读写两侧对不上。
/**
 * ── 为什么不用 ai-memory 上游那段 `markered_block`（2026-07-26 决定）──────
 *
 * 上游块 4.7KB 全英文，且**对我们这套部署有三处是错的**：
 *   ① 「Lifecycle hooks already capture every prompt and tool call
 *      automatically. Do not manually write durable memory unless asked」
 *      —— 沙箱内**根本跑不了 hooks**（当初正因如此才改成指令式自路由）。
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
const SCOPE_BLOCK = `${SCOPE_BEGIN}
## 记忆作用域（平台托管，勿改）

调用 ai-memory 的任何 MCP 工具（memory_query / memory_write_page /
memory_read_page / memory_recent 等）时，**必须显式传**：
\`workspace: "default"\`、\`project: "main"\`。
省略会解析到错误作用域，查询返回空不代表没有记忆。
${SCOPE_END}`

function upsertScopeBlock(text) {
  const i = text.indexOf(SCOPE_BEGIN)
  const j = text.indexOf(SCOPE_END)
  if (i >= 0 && j > i) {
    return text.slice(0, i) + SCOPE_BLOCK + text.slice(j + SCOPE_END.length)
  }
  return `${text.replace(/\s*$/, '')}\n\n${SCOPE_BLOCK}\n`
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
