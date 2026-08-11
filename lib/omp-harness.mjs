/**
 * omp（zhipu/minimax）引擎的平台 harness 注入 —— 川哥真机抓出的欠账
 * （2026-07-26：问「你的方法论是什么」，M3 报的是 omp 自带 coding prompt，
 * SOUL 人格 / 平台方法论 / 记忆能力全都不在）。
 *
 * 设计主轴：**平台能力落在引擎无关层，不给每个引擎各接一遍。**
 *  - 人格（SOUL.md 正文）/ 方法论 / 记忆指引 → workspace/AGENTS.md 托管块。
 *    AGENTS.md 是行业约定，omp 实测在读（截图证据）；grok 走自己的
 *    ~/.grok/AGENTS.md 不受影响；kimi 2026-07-27 起同法接入（ensureAgentsBlocks
 *    与 kimi-runner 每任务保鲜共用本模块——「引擎无关层」承诺兑现）。
 *  - 记忆检索 → `<userRoot>/.omp/agent/mcp.json` 注入 ai-memory（写入侧
 *    早已引擎无关：网关层 captureExchange 对所有 user 任务生效）。
 *    kimi 同法：`<userRoot>/.kimi-code/mcp.json`（kimi-code 官方
 *    customization/mcp 文档的 $KIMI_CODE_HOME/mcp.json 用户级标准位）。
 *
 * 托管块规则与 memory-routing.mjs 同款：marker 对幂等替换、**用户自写内容
 * 永远保留**；SOUL 是用户可编辑文件，每次任务前 ensure 一次（几 KB IO），
 * 后台改完 SOUL 下一条消息就生效，与 grok 的每 spawn 读 rules 对齐。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { atomicWriteFile, enqueueFileMutation } from './file-mutation-queue.mjs'
import {
  SANDBOX_GROK_HOME,
  SANDBOX_HOME,
  SANDBOX_ORG,
  SANDBOX_SHARED,
} from './sandbox.mjs'
import {
  ensureProfileIndexes,
  readProfileSources,
  renderProfileRuntimeContext,
} from './profile-topology.mjs'

/**
 * 该用户任一引擎的 ai-memory MCP 配置是否已落盘（omp 或 kimi 位）。
 * h-mem 托管块与 system 追加都以此决定要不要教模型用记忆工具。
 */
async function hasAnyMemoryMcp(userRootHost) {
  for (const rel of [['.omp', 'agent', 'mcp.json'], ['.kimi-code', 'mcp.json']]) {
    // 认内容不认存在：摘除 ai-memory 后文件还在（空 mcpServers），
    // 只看存在会让 h-mem 块继续教一个不存在的工具（2026-07-27 止血后实况）
    const text = await fs.readFile(path.join(userRootHost, ...rel), 'utf8').catch(() => '')
    if (text.includes('"ai-memory"')) return true
  }
  return false
}

const BLOCKS = [
  {
    begin: '<!-- h-soul:begin -->',
    end: '<!-- h-soul:end -->',
    render: ({ sources }) =>
      sources.soul
        ? [
            '## 助手人格运行镜像（只读；唯一真源：`~/SOUL.md`）',
            sources.soul,
          ].join('\n')
        : null,
  },
  {
    begin: '<!-- h-global:begin -->',
    end: '<!-- h-global:end -->',
    render: ({ sources }) =>
      sources.global
        ? [
            '## 全局约定运行镜像（只读；唯一真源：`~/.grok/AGENTS.md`）',
            sources.global,
          ].join('\n')
        : null,
  },
  {
    begin: '<!-- h-method:begin -->',
    end: '<!-- h-method:end -->',
    // 与 L0 skill `agent-method` / grok 侧 h-method 托管块同一套话的精简版。
    // 改这里记得同步那两处（单一方法论，三个投放面）。
    render: () =>
      [
        '## 平台默认工作方法（缺省行为，用户自写规则优先于本节）',
        '- 开工前先对齐目标：做成什么、为什么、边界在哪；不清楚就问，不猜着做。',
        '- 多步任务先给计划（主责/步骤/交付物/验收标准），再动手。',
        '- 写完回读再报完成：接口返回「成功」不算数，读回来核对，核不过先修。',
        '- 不编造：ID、记录、原始材料里没有的数据不生造，查不到就说查不到。',
        '- 同类失败连续 2-3 次就停下换思路，不反复重试同一个失败调用。',
        '- 被用户纠正的做法，当轮记下来，下次不再犯。',
        // 2026-07-30 真机事故：日程描述里内联字面 \n，飞书原样显示成一坨。
        // grok 侧同款铁律在 memory-routing.mjs 的 METHOD_BLOCK（三个投放面之一）。
        '- 给命令行传多行文本时（日程描述、文档正文、表格备注…）：字符串里写 \\n 不会变成换行，会被原样存进去，用户看到的是一串 \\n\\n。多行内容一律先写文件、再用 --描述类参数 "$(cat 文件)" 传入；或走该命令的 --data @file.json（JSON 里的 \\n 才是合法转义）。写完回读，确认存进去的是真换行。',
        // 2026-07-30 真机：Bot 能答出骨架但真实任务只写一行流水账——知识≠缺省行为
        '- 交付物正文一律结构化分段，禁止一行流水账（缺省行为，用户没提"要排版"也照做）。飞书日程 description 固定骨架、段间空行：【MODE】→ B 背景 → R 诉求 → O1 目标（Why）→ O2 原则（Why）→ P2 计划卡（主责·协作/地点/时段/步骤/交付物/验收/风险）→ C 小检。用户只说"要有议程"时，要的就是这套完整结构，不是一句话概括。',
        // 2026-08-11 用户反馈：回复太像机器/模板。结构化只管交付物，聊天要像人。
        '- 汇报口吻像同事不像系统播报：用「你」不用「您」，禁客服模板句（「收到，我将为您…」「如有问题请随时告知」），不要每条回复套同一副固定骨架，一句话能说清就只说一句话；结构化排版只给交付物，聊天口吻保持自然。用户 SOUL.md 的语气偏好优先于本条。',
        '- 平台机制缺陷禁止只给当前账号打补丁：不得按 uid、App、姓名或 Bot 名称做永久绕过；应由 Bridge、共享 Runner 或共享 lib 统一修复，并对全部 Bot 验收。修复或优化完成后，禁止等待用户重发测试；每个登记 Bot 都必须通过真实 Runner 主动向其绑定用户发送完成结果。',
        // 2026-07-27 真机事故：grok 用自带 background 工具接管长任务并教用户
        // 停一个 36 位 UUID——与平台的转后台/句柄体系打架，用户照发被排队
        '- 长任务直接前台执行到完成，不要用自带后台工具接管、不要教用户任务 id 或停止口令——平台会自动转后台并发放句柄。',
        // 2026-08-12 H-0094：租户 bot 用引擎自带 scheduled task 挂晨报，进程退出
        // 任务即灭，「定时任务又丢了」死循环。定时需求唯一正道是平台 h-schedule。
        '- 定时/每天固定时刻的需求（提醒、晨报、日报）：读 skill h-reminder，用 `node "$H_SCHEDULE_CLI" create` 创建平台持久任务（一次性 --run-at，每日 --daily-at HH:MM）。禁止用引擎自带 scheduled task / sleep 循环 / 后台脚本——进程退出它们就消失。拿到 once-/daily- 回执编号才算设置成功；工具不可用就明说没设置成。',
      ].join('\n'),
  },
  {
    begin: '<!-- h-mem:begin -->',
    end: '<!-- h-mem:end -->',
    render: ({ hasMemoryMcp }) =>
      hasMemoryMcp
        ? [
            '## 长期记忆（ai-memory MCP 工具）',
            '- 你有跨会话长期记忆：用 `memory_query` 检索（用户偏好/既往决定/项目背景先查再答）。',
            // 检索姿势与 grok 侧 SCOPE_BLOCK 同一套话（lib/memory-routing.mjs）：
            // 分两次查——scopes 的嵌套对象数组模型写不对（真机 -32602 秒拒后静默
            // 退回 main-only），平铺 workspace/project 形状不会错
            '- 检索 `memory_query` 查两次：第1次 `workspace:"default"`+`project:"main"`（项目记忆），第2次 `workspace:"default"`+`project:"_global"`（用户常驻偏好）。两次都空才允许说「记忆里没有」。',
            '- 值得长期记住的事实用 `memory_write_page` 写入 `workspace:"default"`、`project:"main"`；用户**常驻个人偏好**（作息/固定习惯/长期约束）改用 `scope:"global"`（不带 workspace/project）。',
            '- 平台也会在每轮任务后自动沉淀记忆，你的手动写入与它互为补充。',
          ].join('\n')
        : null,
  },
  {
    begin: '<!-- h-rules:begin -->',
    end: '<!-- h-rules:end -->',
    render: ({ sources }) =>
      sources.rules
        ? [
            '## 积累规则运行镜像（只读；唯一真源：`~/workspace/BEHAVIORAL_RULES.md`）',
            sources.rules,
          ].join('\n')
        : null,
  },
  {
    begin: '<!-- h-feishu-docs:begin -->',
    end: '<!-- h-feishu-docs:end -->',
    render: () =>
      [
        '## 飞书开放接口查证（平台规则）',
        '- 官方开发文档入口：`https://open.feishu.cn/document/home/index`。遇到接口、字段、scope 或参数不确定时，先查证再调用，禁止凭印象猜。',
        '- 优先用用户身份查看官方 schema：`lark-cli schema <service.resource.method> --as user`；它会返回参数、类型、权限范围和示例。',
        '- 没有 typed command 时，先在官方文档定位对应板块，再用 `lark-cli api ... --as user --dry-run` 核对请求，确认后执行只读调用。',
        '- 用户数据默认 `--as user`；若权限不足，保留飞书返回的精确 scope/官方链接并结束当前尝试，平台会发送权限申请卡并在授权后自动续跑。不要要求用户重发任务。',
      ].join('\n'),
  },
]

/**
 * workspace/AGENTS.md 托管块 ensure（幂等；保留用户内容）。
 * @returns {boolean} 是否发生写入
 */
export async function ensureAgentsBlocks(spec, { log = () => {} } = {}) {
  const file = path.join(spec.userRootHost, 'workspace', 'AGENTS.md')
  await ensureProfileIndexes(spec.userRootHost, { log })
  return enqueueFileMutation(file, async () => {
    let cur = ''
    try {
      cur = await fs.readFile(file, 'utf8')
    } catch {
      cur = [
        '# AGENTS.md — 当前工作区约定',
        '',
        '> 平台托管块（h-*）由系统维护会自动复原；其余内容可自由增改。',
        '',
      ].join('\n')
    }
    const sources = await readProfileSources(spec.userRootHost)
    const hasMemoryMcp = await hasAnyMemoryMcp(spec.userRootHost)

    let next = cur
    for (const b of BLOCKS) {
      const body = b.render({ sources, hasMemoryMcp })
      const block = body == null ? null : `${b.begin}\n${body}\n${b.end}`
      const re = new RegExp(
        `${b.begin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${b.end.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
      )
      if (re.test(next)) {
        next = block ? next.replace(re, block) : next.replace(re, '').replace(/\n{3,}/g, '\n\n')
      } else if (block) {
        next = `${next.trimEnd()}\n\n${block}\n`
      }
    }
    if (next === cur) return false
    await atomicWriteFile(file, next, { mode: 0o600 })
    log('omp harness agents blocks updated', spec.uid)
    return true
  })
}

/**
 * 关键上下文的**确定性注入**（--append-system-prompt 用）。
 *
 * 为什么不只靠 AGENTS.md：生产 session 实锤（2026-07-26 21:52）——托管块
 * 写进文件了，但那次任务的 prompt 里没有它（omp 对 AGENTS.md 的注入
 * 时机/形态我们控制不了）。人格与方法论是产品承诺，必须走我们自己拼的
 * system 追加；AGENTS.md 托管块保留（模型 read 时可见，双保险）。
 */
export async function buildSystemAppend(spec) {
  const sources = await readProfileSources(spec.userRootHost)
  const parts = [renderProfileRuntimeContext(sources)]
  parts.push(
    '【平台默认工作方法（用户自写规则优先）】\n' +
      '开工前对齐目标不猜着做；多步任务先给计划再动手；写完回读核对再报完成；' +
      '不编造查不到就说查不到；同类失败连续两三次就换思路；被纠正的做法记下来不再犯。',
  )
  parts.push(
    '【说话风格（用户 SOUL.md 优先）】像靠谱同事在飞书里回消息，不是系统播报：' +
      '用「你」不用「您」，直接说事；禁止「收到，我将为您…」「以下是为您整理的…」' +
      '「如有问题请随时告知」这类客服模板句；不要每条回复套同一副固定骨架，' +
      '一句话能说清就只说一句话；正式交付物（文档/日程/表格）照旧结构化，聊天口吻保持自然。',
  )
  parts.push(
    '【飞书开放接口查证】接口、字段、scope 或参数不确定时，先用用户身份运行 ' +
      '`lark-cli schema <service.resource.method> --as user` 查官方 schema；无 typed command 再查 ' +
      '`https://open.feishu.cn/document/home/index` 对应板块，并用 `lark-cli api ... --as user --dry-run` 核对。' +
      '缺权限时保留精确 scope/官方链接，平台会发申请卡并在授权后自动续跑，不要要求用户重发。',
  )
  const hasMcp = await hasAnyMemoryMcp(spec.userRootHost)
  if (hasMcp) {
    parts.push(
      '【长期记忆】你有 ai-memory MCP 工具：涉及用户偏好/既往决定先用 memory_query 检索；' +
        '值得长期记住的事实用 memory_write_page 写入（scope 固定 default/main）。',
    )
  }
  return parts.join('\n\n')
}

/**
 * ai-memory MCP 注入（`<userRoot>/.omp/agent/mcp.json`，omp 用户级标准位）。
 * 合并写：保留用户/将来其它来源自配的 server，只钉 ai-memory 一项。
 * token 属敏感值落盘——与 grok 侧 config.toml 注入同一姿态（0600，用户树内，
 * bwrap 下其他用户物理不可达）。
 */
export async function ensureOmpMemoryMcp(spec, { port, token, log = () => {} } = {}) {
  if (!port || !token) return false
  const dir = path.join(spec.userRootHost, '.omp', 'agent')
  const file = path.join(dir, 'mcp.json')
  let cfg = {}
  try {
    cfg = JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    /* 新建 */
  }
  if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) cfg = {}
  cfg.mcpServers = cfg.mcpServers && typeof cfg.mcpServers === 'object' ? cfg.mcpServers : {}
  const want = {
    url: `http://127.0.0.1:${port}/mcp`,
    headers: { Authorization: `Bearer ${token}` },
    enabled: true,
  }
  if (JSON.stringify(cfg.mcpServers['ai-memory']) === JSON.stringify(want)) return false
  cfg.mcpServers['ai-memory'] = want
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp.${process.pid}`
  await fs.writeFile(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 })
  await fs.rename(tmp, file)
  log('omp harness memory mcp injected', spec.uid, `port=${port}`)
  return true
}

/**
 * kimi 版 ai-memory MCP 注入（② 2026-07-27）：`<userRoot>/.kimi-code/mcp.json`
 * —— kimi-code 官方 customization/mcp 的 `$KIMI_CODE_HOME/mcp.json` 用户级
 * 标准位（沙箱 KIMI_CODE_HOME 正指向用户树 .kimi-code）。
 * 与 omp 版同一姿态：合并写保留其它 server、tmp+rename 原子落盘、0600。
 *
 * ⚠️ enabledTools 白名单是**生产事故换来的**（2026-07-27 尉鸿轩）：kimi 把
 * MCP 工具 schema 原样交给 Moonshot API，其校验是严格版——ai-memory 1.14.0
 * 的 memory_read_page 在 root 层 anyOf 与 type 同级，一个工具 400 拒掉
 * **整包 tools**，用户每个任务都失败。白名单只放「教给模型的 + schema 实测
 * 干净」的四个工具；比拉黑坏工具稳——上游将来新增坏 schema 工具也不炸。
 * 改这份名单前先跑 /tmp/schema-evidence.py 同款检查（h-platform-ops skill 有）。
 */
export const KIMI_MEMORY_TOOLS = ['memory_query', 'memory_write_page', 'memory_recent', 'memory_status']

export async function ensureKimiMemoryMcp(spec, { port, token, log = () => {} } = {}) {
  if (!port || !token) return false
  const dir = path.join(spec.userRootHost, '.kimi-code')
  const file = path.join(dir, 'mcp.json')
  let cfg = {}
  try {
    cfg = JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    /* 新建 */
  }
  if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) cfg = {}
  cfg.mcpServers = cfg.mcpServers && typeof cfg.mcpServers === 'object' ? cfg.mcpServers : {}
  const want = {
    url: `http://127.0.0.1:${port}/mcp`,
    headers: { Authorization: `Bearer ${token}` },
    enabledTools: KIMI_MEMORY_TOOLS,
  }
  if (JSON.stringify(cfg.mcpServers['ai-memory']) === JSON.stringify(want)) return false
  cfg.mcpServers['ai-memory'] = want
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp.${process.pid}`
  await fs.writeFile(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 })
  await fs.rename(tmp, file)
  log('kimi harness memory mcp injected', spec.uid, `port=${port}`)
  return true
}

/** 沙箱内 overlay 路径（omp `--config` 用）；宿主侧落 `<userRoot>/.omp/h-skills.yml`。 */
export const OMP_SKILLS_OVERLAY = `${SANDBOX_HOME}/.omp/h-skills.yml`

/**
 * F2 · omp 接平台三层 skills（bridge 托管 overlay，绝不碰用户自己的
 * `~/.omp/agent/config.yml`——overlay 走 `--config` 每次显式叠加）。
 * 三层目录本就都在沙箱挂载矩阵里（用户树整棵 bind + /shared ro +
 * /org ro-bind-try），这里只是告诉 omp 去哪找：
 *   L2 个人 `.grok/skills`（与 grok 引擎共用同一落盘点——skills-sync 的
 *   user 层落这，一份安装三引擎生效）→ L1 /org/skills → L0 /shared/skills。
 * 顺序按「个人覆盖共享」的意图排；omp 对同名 skill 的去重语义未文档化，
 * 同名 shadow 行为以 E2E 观察为准（grok 侧 sandbox-smoke 同款 TODO）。
 */
export async function ensureOmpSkillsConfig(spec, { log = () => {} } = {}) {
  const dir = path.join(spec.userRootHost, '.omp')
  const file = path.join(dir, 'h-skills.yml')
  const want = [
    '# H 平台三层 skills 接入（bridge 托管，每任务前校验；手改会被覆盖）',
    'skills:',
    '  customDirectories:',
    `    - ${SANDBOX_GROK_HOME}/skills`,
    `    - ${SANDBOX_ORG}/skills`,
    `    - ${SANDBOX_SHARED}/skills`,
    '',
  ].join('\n')
  try {
    if ((await fs.readFile(file, 'utf8')) === want) return false
  } catch {
    /* 新建 */
  }
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp.${process.pid}`
  await fs.writeFile(tmp, want)
  await fs.rename(tmp, file)
  log('omp skills overlay written', spec.uid)
  return true
}
