# penguin-harness 源码调研报告 —— 对 H 平台的完整借鉴评估

> 调研对象：https://github.com/Prism-Shadow/penguin-harness（Apache-2.0，LlamaFactory 作者 hiyouga 团队）
> 调研方式：全仓克隆本地精读。第一轮 cc 亲读 server 运行时全部核心模块 + core 状态层/轨迹层/上下文引擎 + docs；第二轮 5 个并行读者分块精读 智能体仓库 / 技能库 / 轨迹观测 / Web 管理台 / subagent 编排，全部结论带 `文件:行号` 证据（仓库快照在 session scratchpad，行号以 2026-07-26 main 分支 abd5b13 为准）。
> 组织方式：按川哥定的优先级轴 —— **① 功能扩展与完善 → ② 功能与性能优化 → ③ 排障维护与成本监控**。
>
> 署名：cc（Claude）| 2026-07-26

---

## 〇、penguin-harness 是什么（30 秒版）

TS monorepo：**core**（自有 agent 循环 SDK：ReAct/上下文压缩/轨迹）+ **server**（多用户 Hono 服务，SQLite 只做索引、文件即真源）+ **web**（九页面运营控制台）+ **skills**（内置技能库）+ CLI。主打「Agent 构建 Agent」与评估驱动自进化。

与 H 平台是同物种（多用户、多模型、带 Web 管理台的 agent 平台），核心差异一句话：**它自己拥有 agent 循环，H 包装第三方 CLI（grok/kimi/omp）**。因此它的 SDK 内环（压缩/恢复/流协议）我们抄不动也不必抄，但它的**平台层**（智能体仓库、技能库、轨迹观测、调度、审批、记账、错误库）几乎每一块都是 H 的缺口或弱项，且工程质量极高——每个文件头部写清设计取舍，可以当设计文档逐条搬。

六层运行模型：Project → Agent → Workspace → Session → Task → Request（`docs/sessions-and-traces.zh.md:10`）。H 的对应物：Person → Bot(Agent) → workspace → 飞书会话 → 单条消息任务 → 引擎一次调用——概念几乎一一映射，这是「能抄」的结构性原因。

---

## 一、总对照表：六大子系统 × H 现状

| 子系统 | penguin 的形态 | H 现状 | 差距定级 |
|---|---|---|---|
| 智能体仓库 | 文件即真相的 agent_state 目录树 + version/快照/导入导出 + DB∪目录扫描回填 | AGENTS.md 托管块（无版本、无快照、改坏无法回退） | **缺口** |
| 技能库 | SKILL.md 文件协议 + 元数据注入 prompt + 三入口 UI + outdated 提醒 + agent 自我改写闭环 | 无（kimi/skills 在待办） | **缺口** |
| 轨迹观测 | JSONL Trace 目录即索引 + 服务端单遍分析 + 泳道图/每轮 token/TPS + SSE 实时 | 无统一轨迹层，证据散在三方 agent 各自落盘 | **缺口** |
| 定时任务 | TOML 声明意图 + SQLite 状态 + 不补发 + 忙时排队 1 条 | 无 | **缺口** |
| 工具级审批 | 四档模式 + pending 注册表 + 队列穿透后台 + kill=deny | 无（整任务放行，bwrap 兜底） | **缺口** |
| 用量/错误/成本 | token 三桶记账+查询时计价+成功率 / expected-unexpected 错误库+2s 去重 / 成本中心页 | 无记账、错误只进 journald | **缺口** |
| 模型管理 | 硬编码目录+三桶定价+catalog-sync+speed-test | 动态发现+坏模型黑名单（**更适合订阅制**） | 互有胜负 |
| 凭据 vault | env 注入+键名进 prompt+8K 上限+0600 收敛 | FD 注入不落盘不上 argv（**更强**）+Person 级 | 我方更强，细节可补 |
| 沙箱隔离 | 无 OS 隔离，纯 prompt 软边界禁读 secret | bwrap OS 级隔离 | **我方更强** |

---

## 二、第一优先级：功能扩展与完善

> 排序原则：先做「一块地基养多个功能」的，再做独立功能。

### 1. 统一轨迹层（地基，建议最先做）⭐⭐⭐

**为什么排第一**：它同时是 轨迹观测（功能）、会话回放（功能）、token 记账（成本）、三/四层排障（维护） 四件事的共同地基。今晚 M3/身份 cosplay 排障全靠人肉翻 omp 的 `.omp/agent/sessions/*.jsonl`——这一层把「判别性证据源」产品化。

**照抄的设计**（全部有证据）：
- append-only JSONL，`{sessionId}_{NNN}.jsonl` 按日期目录落盘，**目录树本身就是列表 API**——trace-service 全程只有 readdir+stat，不依赖 DB 表（`packages/server/src/services/trace-service.ts:635-664`）；
- 每条记录一个消息信封：注入的完整 prompt、引擎、模型对、agent 回复原文、耗时、退出码；子任务消息带 origin 链路标签，父轨迹只留指针事件（`packages/core/src/trace/writer.ts:54-66`）;
- **容错读取**：容忍截断尾行——agent 进程被 bwrap 杀掉时最后一行常是半截（trace-service 的 readTraceTolerant）；
- 会话来源（飞书消息/定时任务/子代理）写进首行 meta，白名单窄化 + 内存三态缓存，不加 DB 字段（`packages/server/src/runtime/session-sources.ts:1-41`）。

**H 落法**：bridge 每次任务顺手 append；控制面 dashboard 加只读浏览端点。与 H 的 JSON 文件哲学同构，零新存储组件。

### 2. 用户定时任务 ⭐⭐⭐

BYOS 场景天然增值功能：用户在 web 界面给自己的 bot 配早报/周报/提醒，到点从飞书主动推。penguin 的语义已把坑踩平（`packages/server/src/runtime/scheduler.ts` 全文 + `schedule-file.ts`）：
- **意图与状态分离**：每任务一个 TOML 文件=声明式意图、系统永不回写；运行状态（已触发/错过/失效）在库，`def_hash` 变了自动解除失效——改文件即生效；
- **绝不补发**（no-backfill）：注册前已过期的触发点跳过/标 missed，重启不重放（对应我们 launchd 教训的应用层版本）；
- **忙时排队每任务至多 1 条**，等待期间新到期只推进不堆积（`scheduler.ts:331-344`）；周期下限 5 分钟防失控；
- 触发消息带 `<scheduled_task>` 来源块（任务名+触发时间），渲染端折叠成一行通知（`scheduler.ts:58-68`）——飞书回执卡片照做；
- 定时任务指定模型必须给完整 (provider, model_id) 对、provider 永不推断，缺省回落默认（web schedules-tab 的纪律）。

### 3. 技能库 + 按用户安装 ⭐⭐⭐

直接解 H 的「kimi/skills 待办」，且对三引擎通吃——因为协议只依赖「能读文件」这一最低能力：
- **零工具协议**：库=一个 `skills/<name>/SKILL.md` 目录（文件即真源，每次现读零缓存，`packages/skills/src/index.ts:62-134`）；安装=verbatim 覆盖复制进用户 workspace 的 `skills/`，**重装即更新**（`packages/core/src/state/agent-state.ts:278-297`）；
- 元数据一行一条（`- \`name\` — description`）注入 prompt——H 已有 AGENTS.md 托管块 + `--append-system-prompt` 确定性注入链路，正好承载 # Skills 节；正文由 agent 用自己的 read 工具按需读全文，上下文预算友好；
- **目录名压倒 frontmatter name**（否则模型按注入名去读不存在的路径、也无法卸载——实测踩坑后的裁决规则，`agent-state.ts:360-364`）；
- outdated 判定：装的版本**严格小于**库版本才提醒（用户本地改大不误报），更新前弹窗列 v_old→v_new 并明示覆盖会丢本地编辑（`packages/web/src/features/skills/skills-page.tsx:60-86`）；
- 飞书侧入口可借 `<use_skills>` 消息头部约定块：构造/反解析一对纯函数、只认开头位置防正文误触、回执折叠成一行（`packages/web/src/features/chat/skill-use.ts:27-48`）；
- 远期：agent 把可复用方法写进自己 skills/ 目录=ai-memory 之外的结构化能力沉淀通道；**多租户硬门**：penguin 库技能明写「网上抓的技能必须全文读过审查才能装」——H 要做成硬校验不是提示。

### 4. Agent 配置版本化 + 快照导出导入 ⭐⭐

解「改坏 AGENTS.md 托管块无法回退」的现实痛点（`packages/server/src/services/snapshot-service.ts:53-185`）：
- version 自然数（缺失/非法一律按 1 单点归一）；快照 `snapshots/v<N>.tar.gz`，同版本不重打包，tmp+rename 原子落盘；
- **凭据永不入包**；导入时先把现有凭据合入待换目录再做纯 rename swap——换入失败可回滚且绝不丢唯一凭据副本（`snapshot-service.ts:159-184`，这段可逐行抄）；
- 降版本导入须显式 confirm（409）；导入前自动快照当前版本。

### 5. 工具级审批（飞书卡片版）⭐⭐

把「沙箱兜底」升级为「操作前门控」。penguin 的方案几乎为 IM 异步通道量身定做：
- 四档模式 always-ask / read-only / allow-all / deny-all，**每次审批重读当前模式**（改设置立即生效，`packages/server/src/runtime/approvals.ts:101-115`）；
- 异步核心难点已解：审批方不在线时**请求入队不丢**，sink（对 H=飞书卡片）随下次访问窗口 attach，迟到决定经 settled guard 仍生效（first-to-arrive-wins），任务被杀时未决审批统一 deny 防子会话永久卡死（`packages/core/src/environment/tools/subagent/session.ts:253-297`）；
- **审批预览保真**：强制显示真实命令而非模型自己写的 description——专门有测试「`rm -rf build` 配上 Clean caches 描述」仍显示真命令（tool-call-preview.test）。让用户按模型描述批准=让被审对象自己写审批单，这是安全属性。

### 6. 跨引擎切换：handoff 模式替代历史注入 ⭐⭐（直击今晚战斗根因）

penguin 的 `/model` 与 @提及切换**都不搬历史**（`docs/sessions-and-traces.zh.md:84` + `packages/web/src/features/chat/agent-mentions.ts:146-214`）：开新会话、首条消息只带 `<model_switch_from>` 结构化来源块（源会话 id、最新轨迹文件绝对路径、共享 workspace、前模型对），**新模型需要上文时自己按路径读旧轨迹**。设计理由写得明白：部分模型要求历史回放时 thinking/fidelity 逐字一致，跨模型注入天然不可行。

**对 H 的意义**：这从根上消灭「历史 cosplay 身份中毒」——我们今晚用双重框定压住了它，但 handoff 模式是更彻底的解法：引擎切换点设边界，切换后只注入切换后历史 + 一段中性摘要/轨迹指针，旧引擎的自称、口癖、配置自述根本不进新引擎上下文。建议作为 v-next 的注入策略演进方向。

### 7. 长任务「两阶段 yield + 后台句柄」⭐⭐

H 现在 bridge 跑完才回，长任务用户在飞书端干等。penguin 统一范式（`packages/core/src/environment/tools/run-subagent.ts:94-161`）：固定窗口内流式收集，窗口到期仍在跑就注册进后台注册表、返回句柄；后续用 input 轮询/续写。对 H：窗口到期回一张「进行中」卡片附任务句柄，更新卡片=一次轮询。注意它的纪律：**中断一次轮询绝不杀后台任务**。

### 8. 多 bot 协作（@handoff）与 agent 编排（远期）

- @提及另一个 bot=为目标 bot 开新会话注入 `<handoff_from>` 来源块，不在当前会话插话（`agent-mentions.ts:1-110`）——对应 H「同一 Person 多助手」场景的助手间转办；
- 若未来允许 agent 派 agent：深度上限从 1 开始 + **装配期裁剪工具集**（叶子会话直接看不到派生工具，比运行时拒绝省轮次）+ prompt 明示「没有这个工具=你就是子 agent」三重保险（`packages/core/src/agent.ts:71,547-644`）；
- 评估中心/自进化闭环（评测→改配置→复测→分数不升就回滚，rubric 对被测 agent 隔离）：与 KidsBench 经验同型，远期做「租户 bot 效果评估」时回来抄 `docs/self-improvement.zh.md` 的三角色模型。

---

## 三、第二优先级：功能与性能优化

### 9. 配置生效语义显式化：generation 代际失效 ⭐⭐
penguin：vault 更新 bump 该 agent 的 generation，空闲运行时下次访问被丢弃重建（重读磁盘），在途任务不热切——可宣告的契约「**下一条消息生效**」（`packages/server/src/runtime/session-manager.ts:363-375,642-700`）。H 换引擎/换订阅后执行面长驻状态何时吃到新配置目前是模糊的，这正是「改了没生效」谜团的来源。附带学它的坑：penguin 里 system_config 编辑**不**触发失效（要等 30 分钟 idle 清扫）——H 设计时应把所有配置面挂进同一个 generation。

### 10. speed-probe：坏模型黑名单从人工升级为自动探测 ⭐⭐
penguin 的组级测速（`packages/web/src/features/models/speed-test.ts` + `project-config-service.ts:241-310`）：每模型一条真实流式请求（maxTokens=64+持续生成 prompt，流窗口长到能测解码）、**严格串行**（并发探测互相污染限速）、TTFT=首内容时间、TPS=output/流窗口、不写轨迹不记用量、错误折叠永不 throw。H 已有 /models 动态发现+人工黑名单（M3 事件），加此探针=「坏模型」从事后拉黑变成事前检测，三色粗粒度（<1s/≤3s）够运维用。

### 11. 动态发现落地用户配置的合并语义：catalog-sync 三分法 ⭐
目录独有→追加；两边都有→目录拥有的字段整体重置为目录值；本地自有项原样保留；**凭据字段在合并里根本不出现**（PUT 空 key=保留原值）（`packages/web/src/features/models/catalog-sync.ts:1-77`）。把「同步会不会弄丢我的 key」从机制上排除。

### 12. 执行面输出限容与环境注入顺序 ⭐
- bridge 收 CLI agent stdout/stderr 加 CappedTextBuffer 式限容：1MiB 丢最旧留最新+**丢弃量标记**「[... N chars dropped ...]」（`packages/core/src/environment/tools/background/capped-buffer.ts:23-43`）——消费方永远知道输出不完整（对应我们 placeholder_looks_real 教训）；退出码/错误原因放截断之外带外传递；
- env 组装三层顺序：宿主 env ← 用户凭据 ← **硬化项**（GIT_TERMINAL_PROMPT=0、PAGER=cat、TERM=dumb），硬化项永不可被用户凭据覆盖（`packages/core/src/environment/tools/command/session-manager.ts:26-59`）——否则某用户 vault 塞个 GIT_TERMINAL_PROMPT=1，他的 agent 就静默挂在 git 提示上，表象「无响应」极难查。

### 13. 多租户并发准入的双策略 ⭐
在跑的 agent 会话**绝不驱逐**（满了拒新 spawn，代价留给发起方）；纯进程型任务才允许 LRU 驱逐（`packages/core/src/environment/tools/background/registry.ts:13-17`）。H 多租户若用统一 LRU，高峰期会出现 A 用户新消息把 B 用户跑一半的任务挤掉的事故。

### 14. workspace 搭建 crash-safe：标记文件最后写 ⭐
penguin 初始化把 system_config.yaml 刻意放最后写，它的存在=「初始化完成」，中途崩溃下次自动重走 init 自愈（`packages/core/src/state/agent-state.ts:183-186`）。H 搭 workspace（托管块+MCP+凭据）是多步写盘，同样挑一个 marker 最后落盘——「搭了一半」从排障项变成不可能态。

### 15. 机器合成消息统一标记约定 ⭐
`<turn_aborted>`/`<turn_retried>`/`<context_summary>`/`<scheduled_task>`/`<use_skills>`/`<handoff_from>` 一族标记统一声明「系统合成、非用户原话」（`default-config.ts:110-114`）。H 的注入（历史/记忆/定时触发）收敛成同一族标签+system append 一次性声明语义，比每处单写框定文案稳且省 token。

---

## 四、第三优先级：排障维护与成本监控

### 16. 结构化错误库：expected/unexpected 二分 + 短窗去重 ⭐⭐⭐（排障轴第一）
- 分类标准=「**需不需要人介入**」而非错误来源（`packages/server/src/runtime/error-recorder.ts` 文件头）：expected（业务 4xx/LLM 超时已自动重试/工具失败已反馈模型自愈）、unexpected（500/崩溃/鉴权失败）；用户主动中断不算错误不记录；
- 同 `(source, code, project)` 2 秒窗口去重——错误风暴只留一条，防写放大防刷屏；去重表有界，超限先清过期再整清；
- **recorder 自身永不 throw**（挂 onError 上，抛出=无限递归）；
- 面板最小形态：四个小统计（总数/unexpected/expected/最高频错误码）+ 最近 20 条明细表，unexpected 玫红（errors-panel）；
- **H 落法**：飞书告警只发 unexpected；H 的三层排障（路由/身份/模型）直接做成错误的维度字段。

### 17. token 记账 + 成本中心（成本监控主体）⭐⭐⭐
- 库设计：**只存原始 token 三桶不存成本**，查询时按当前定价换算（定价调整不回填历史）；**失败请求也插行（0 token+status）**直接喂出 per-provider/模型成功率（`packages/server/src/db/schema.ts:53-69` + `usage-recorder.ts`）；归因键永远 (provider, model_id) 成对；
- 页面信息架构照抄：Person×引擎×模型×日期过滤，三摘要卡（今日/近7天/累计），Agent 饼图 + 模型成功率条 + 日 token 三段堆叠柱 + 日成本线，**未配定价显示「—」不显示 0**（防假精确）；图表全手绘 SVG 零依赖，与 H 的 SSR dashboard 同构；
- 分析口径三铁律（`trace-service.ts:229-633` + trace-file-view 注释）：token 永远分桶不给 lump sum；context 是覆盖式快照、tokens 是累计吞吐，两概念不混；**所有数值服务端整文件算好，分页数据禁止做聚合**（必少算）；
- 审批等待从生成时长扣除（否则 TPS 失真 10 倍）；压缩自成一轮不污染用户轮口径；
- ⚠️ 前提待验：omp/grok/kimi 各自会话落盘里 token usage 字段的可得性，落地前先各 grep 一条真实会话。

### 18. 轨迹即免费排障信号源 ⭐⭐
数 request_end status=timeout/malformed 就得 reconnect 计数、数 compaction 事件就得上下文压力——零额外埋点（trace-service.analyze）。轨迹层落地后，「这个用户的 grok 今天重试了几次」= 一条 jq。

### 19. 多租户安全/卫生清单（每条对应一类真实事故面）⭐⭐
1. 所有从用户输入拼路径的 id（userId/personId/引擎名/技能名）在**拼路径前**过 `^[A-Za-z0-9_-]+$` 白名单，core 层+路由层双重、不依赖「鉴权中间件一定先跑」；
2. (provider, model_id) 全线成对引用、禁拼接、provider 绝不反查猜测（猜错=把用户的 key 发给他们没选的厂商）；旧格式不静默迁移、读到即清晰报错；
3. 凭据卫生三件套：0600 写入且对已存在文件补 chmod 收敛；接口层统一掩码且 **≤12 字符全掩**（first4…last4 会泄短 secret 一半以上）；prompt 禁读凭据文件只当纵深不当真隔离（与 agent_fs_isolation 教训同型，H 真隔离靠 bwrap）；
4. 浏览器端缓存 key 必须带用户维度（penguin #68 实锤：同浏览器换号恢复前一用户草稿/模型选择=跨账号泄漏）；
5. 用户注销/切引擎加 deleting 标记窗口：新消息 409、限时等在途任务收敛再删目录（防删除与新消息重建目录赛跑复活半删除态）；
6. 用户上传的 SVG/富内容用「宁误杀」纯文本规则清洗才 inline（skill-icon 的 XSS 最小防线）；
7. 值长度上限进写入侧校验（超长 env=E2BIG 全体 exec 失败）。

### 20. 进程生命周期统一层 ⭐
detached 进程组+组信号 kill -pgid、SIGTERM→1s 宽限→SIGKILL 分级、**以前台进程 exit（waitpid）判终止而非等管道 EOF**（继承管道的后台子进程不拖住任务）、idle TTL 兜底回收、进程退出钩子硬杀全部存活任务（`packages/core/src/environment/tools/command/session.ts:74-218`）。消掉「上一代 bridge 留下孤儿 agent」整类工单；组信号方案同时规避我们的 pkill -f 自杀坑。

### 21. 「文件即真源、目录扫描回填」哲学 ⭐
列表=DB∪目录扫描，含标记文件的目录自动回填进索引——手工在执行面开的用户自动被收编而不是变幽灵（`agent-service.ts:59-112`）；运维=vim 改文件即热更新，排障=看文件。与 H 的 JSON store 哲学天然同构。

---

## 五、不抄清单（诚实对照）

| 它的方案 | 不抄理由 |
|---|---|
| core 的 agent 循环/上下文压缩/会话恢复（resume 回放） | 循环归第三方 CLI 所有，H 没有落点 |
| 模型目录硬编码+人工维护定价 | H 动态发现更适合订阅制；只抄「定价字段」支撑成本展示 |
| vault env 明文注入 | H 的 FD 注入更强，保持；只补它的卫生细节（§19.3、§19.7） |
| scrypt 密码登录体系 | H 走飞书免登 |
| SQLite 索引层 | H JSON store 规模下够用；只抄「目录扫描回填」思想 |
| 无 OS 隔离的纯 prompt 软边界 | H 已有 bwrap，是我方优势项，别倒退 |
| SSE 实时流三件套（epoch-seq+环形缓冲+resync） | 飞书异步通道暂不需要；dashboard 未来要实时看 agent 输出时回来抄 `channel.ts`（关键洞察：epoch 随机前缀防进程重启后 seq 假命中静默丢事件） |

---

## 六、落地路线图建议

**Phase F（功能扩展，按依赖排）**
1. 统一轨迹层（§1）——地基，后面 §17/§18 全挂在它上面
2. 技能库+按用户安装（§3）——顺手解 kimi/skills 待办
3. 用户定时任务（§2）——第一个用户可感知新功能
4. Agent 配置版本化快照（§4）
5. 长任务后台句柄（§7）→ 工具级审批（§5）→ 跨引擎 handoff 注入演进（§6）

**Phase O（优化）**
6. generation 生效语义（§9）+ workspace crash-safe marker（§14）+ 注入标记统一（§15）——三个都小
7. speed-probe（§10）+ 输出限容/env 硬化顺序（§12）

**Phase M（排障/成本）**
8. 错误库+unexpected 告警（§16）——虽排第三轴但实现最小，可与 Phase F 并行塞进任意一次部署
9. token 记账+成本中心页（§17，先验三引擎 usage 字段可得性）
10. 安全卫生清单（§19）逐条过一遍现有代码——审计型任务，一次下午茶

**待验清单 → 已于 2026-07-27 凌晨真机验证（dev198 实测，字段级证据）**
- [x] **usage 字段可得性（§17 前提）——成立**：
  - omp ✅ 最完整：assistant 消息自带 `usage{input, output, cacheRead, cacheWrite, totalTokens, reasoningTokens}` + `cost` + `ttft` + `duration` + `stopReason` + `model/provider`（实测 `/srv/h-platform/users/<uid>/.omp/agent/sessions/<cwd>/*.jsonl`）——penguin 三桶口径直接对齐，连 speed-probe 要的 TTFT 都是现成的；
  - grok ✅：`.grok/logs/unified.jsonl` 的 `shell.turn.inference_done` 事件携带 `prompt_tokens/completion_tokens/cached_prompt_tokens/reasoning_tokens/tokens_per_sec`，记录带 `sid` 可归因到会话（实测 187 条）；会话转录本身无用量，取数走 unified.jsonl；
  - kimi ⚠️ 小豁口：二进制内 usage 字段全套存在（input_tokens/output_tokens/cached_tokens 等），且 print 模式有 `--output-format stream-json` 可结构化直取；因平台尚无真实 kimi 会话，落盘位置未实测——首个真实会话后一条 jq 收尾。
- [x] **三引擎 skills/AGENTS.md 支持（§3 前提）——超预期成立**：
  - kimi ✅✅ 原生完整：系统 prompt 模板含 `{{ KIMI_AGENTS_MD }}`（收集 `~/.kimi-code/AGENTS.md` + 项目层 `.kimi-code/AGENTS.md`，32KB 建议上限）与 `{{ KIMI_SKILLS }}` 节；skills 四作用域 Project>User>Extra>Built-in、`~/.kimi-code/skills/`、`--skills-dir` 可重复传、SKILL.md 目录协议——与 penguin/H 的文件协议完全同构（binary strings 实证）；
  - grok ✅：`.grok/AGENTS.md` 本就是 H 在写的注入点；`.grok/skills/` 目录已存在于用户树且二进制含 SKILL.md 处理逻辑；
  - omp ✅（此前已探明）：AGENTS.md 注入时机不可控 → H 已走 `--append-system-prompt` 确定性注入；skills 走 `skills.customDirectories` + 标准 SKILL.md。
  - 结论：**技能库功能（§3）三引擎全绿灯**，唯一残留是「模型真读真照做」的动态遵循度，随下次各引擎冒烟顺带验。
- [x] **飞书卡片按钮回调（§5 前提）——链路已在生产**：bridge.mjs:1088 已有 `card.action.trigger` 长连接事件处理，feishu-card.mjs 用新版 `behaviors:[{type:'callback'}]` 协议，近 7 天 14 次真实按钮点击事件（cmd=config/new_session/memory）。审批交互零新设施；「点击→事件到达」精确延迟日志侧无点击时间戳无法回算，待做审批功能时加一次带回执时间的实测（长连接推送，预期亚秒—秒级）。

---

# 二轮加订（2026-07-27 川哥点名）：自我提升循环 + Agent 构建 Agent

> 三读者并行深读实证（penguin 两个官方 example + skills 三件套 + H 现有 evolve 管线全盘），全部结论带 path:line。
> 与首轮 §8 的「远期回来抄」不同，本轮盘完发现：**两块地基（轨迹=F1、快照=F4）今晚已在 H 落地**，自提升循环从「远期」升格为「有地基待起楼」。

## §22 自我提升循环（Optimizer × Evaluator × Target）

### penguin 怎么做的（机制骨架）

1. **三角色=Skill 约束下的普通 agent，不是引擎硬编码**（`packages/docs/content/self-improvement.zh.md:8-21`）：Optimizer=持有 run_subagent 的顶层 Session（遵循 agent-optimization SKILL）→ 同一并行组一次发出 N Cases × R runs 的 Evaluator 子代理（遵循 agent-evaluation SKILL，深度封顶 MAX_SUBAGENT_DEPTH=1、后台会话上限 8）→ Evaluator 是叶子，经 `penguin run` CLI 拉起 Target 的全新顶层 Session。
2. **评分最小协议**（agent-evaluation/SKILL.md:86-123）：Evaluator 只回 YAML：`score/cost/duration_ms/session_id`，或 7 个稳定失败码；**基础设施失败≠0 分**；cost=token×公开定价，不可计价=null 不装零。scoreboard v2 逐级聚合。
3. **失分归因靠轨迹**：每 run 的 session_id 链接 append-only JSONL Trace；重复 runs 区分稳定失败 vs 波动；Optimizer 必须提出**可证伪的行为假设**连接证据与最小 State 改动，明令「不得把 State 变异当随机搜索」（agent-optimization/SKILL.md:120-121）。
4. **版本演进 N→N+1**：编辑面=agent_state 全套（AGENTS.md / skills / system_config.yaml）；**改前 snapshots/v<N>.tar.gz 必须已存在，缺失即停**；**总分严格更高才保留，否则按记录的原始字节回滚**、不留任何记录（agent-optimization/SKILL.md:41-57,140-144）。
5. **rubric 隔离四道墙**（防被测 agent 作弊+防 Optimizer 过拟合）：statement/ 与 rubric/ 目录分离；Evaluator 工作区只拷题面；协议输出净化（禁序列化 rubric/期望值）；**Optimizer 也被明令禁读 rubric 与 Evaluator 痕迹**，改进必须泛化。
6. **终止与基线纪律**：无可信假设即停；失败 cell 整组只重试一次；换模型必须重建基线序列（不跨模型比较）；benchmark 校准目标≈60/100 留 headroom。

### H 现状对照（dev198 实测，evolve 六件套全读）

H 已有一条「摩擦→挖掘→提案→人工裁决→append 应用」的 suggest-only 管线（friction.jsonl 底账 + mine 两桶正则聚类 + propose 模板提案 + advisor 就绪分/冷却/飞书卡 + apply --yes + curator 生命周期），**采集层与裁决层成熟可复用，评估层与版本层缺失**：

| penguin 件 | H 现状 | 差距 |
|---|---|---|
| 真 Evaluator（真跑打分） | eval-skills.mjs=纯静态 lint（8 项存在性/关键词检查，头注释自认 no network） | **核心缺件** |
| 多 Evaluator 并行 | 无（advisor 就绪分是触发时机分，非质量分） | 缺 |
| 轨迹归因 | 摩擦 summary 截 200-500 字、两桶正则聚类 | F1 轨迹层已落地=原料就绪 |
| Optimizer 假设迭代 | propose 硬编码模板 A/B/C 清单（--llm 仅附加草案） | 缺 |
| 版本 N+1 | 无版本号，append-only 叠补丁——**已实证同一提案被重复 apply 两次**（applied/ 6 文件=3 角色×2 轮） | F4 快照已落地=版本化地基就绪 |
| 每轮快照+不升即回滚 | lineage/*.bak 单文件备份；eval 失败仅打印提示 fail-soft | F4 restoreSnapshot 直接可用 |

**顺手抓出的两个现患**（与借鉴无关但该修）：①「应用提案」按 status 去重不按内容 → 同内容提案叠加两次、PROMPT 单调膨胀；②propose --llm 以 bypassPermissions 起 grok headless（propose.mjs:139）。

### 落地路径（Phase F6 候选，按依赖排）

1. **F6a（小，修现患+接地基）**：apply 环节改「F4 快照 → 应用 → eval → 不过自动回滚（restoreSnapshot）」+ 提案按内容 hash 去重。零新概念，纯接线。
2. **F6b（中）**：eval-skills 换真跑评估器——benchmark 目录协议照抄（statement/ 与 rubric/ 分离），跑真任务链路（F3 定时任务的 runScheduledTask 同款入口），结果绑 F1 轨迹（session_id→trace 归因链与 penguin 同构）。
3. **F6c（大，评估中心）**：Optimizer 循环（假设→最小编辑→版本 N+1→并行评分→严格升分才保留）+ scoreboard + 成本聚合（F1 usage 三桶现成）。**人工裁决门保留**——H 的 suggest-only 是 by design 铁律，penguin 的全自动循环在 H 收敛为「自动跑完评估、把 N vs N+1 分数呈给川哥拍板」。

## §23 Agent 构建 Agent（一句话需求端到端交付）

### penguin 怎么做的

核心洞察：**「配置即 Agent」，不是代码生成器**。builder=预装全库 15 skills 的 default_agent，在普通 ReAct 循环里按 agent-creation SKILL.md 的**文字配方**用通用文件工具写出目标 agent 目录：system_config.yaml 从 base 整份复制只改 name/description；**需求→行为的唯一载体是 AGENTS.md**（经占位符注入 system prompt）；skills 从库里整目录拷贝，带三套场景 bundle 查表（App builder / Knowledge expert / Evaluation loop）防装备不足。需求澄清纪律在 skill 文字层：「只点名 skill 没具体需求→问用户；**哪怕一句话已具体→禁止追问**，直接推导并在结尾列出假设」（agent-creation/SKILL.md:16）。验证=二阶段冒烟：createAgent 重新加载刚造的 agent 跑一条真实任务，非空输出即过；重评分/迭代环是可选接入的技能库设施。交付=agent 目录本身+口头汇报文件清单，无打包步骤。

### 对 H 的映射

H 的同构物已经存在：**租户 bot 的「配置面」正是 F4 白名单那几件**（SOUL.md / AGENTS.md 托管块 / L2 skills / h-skills.yml）——penguin 的「Agent=目录」在 H 就是「租户 bot=用户树配置面」。借鉴落点：

1. **一句话开 bot / 一句话改人格（F7 候选）**：用户在飞书对 bot 说「把你变成一个每天帮我盯 AWS 账单的助手」→ builder 流程（平台侧 agent 或用户自己引擎跑）产出配置面变更（SOUL/AGENTS 托管块重写 + 按需从 L0/L1 技能库选装 bundle）→ **F4 先快照再应用**（改坏一键回退）→ 真任务链路冒烟一条 → 结果卡呈现「改了什么+假设清单」。开通新租户的自助化是同一流程的特例。
2. **场景 bundle 查表**：D2 技能市场加「bundle」概念（几个 skill 一键成组装），照抄 agent-creation 的查表法。
3. **「需求具体则禁止追问+列假设」纪律**：直接抄进 H 未来 builder prompt——这是防「一句话需求被追问三轮」的关键交互设计。

### 队列定位

- **F6a 立即可做**（现患修复+F4/F1 接线，半天量级）；F6b 中期（需设计 H 版 benchmark 目录与首批 case）；F6c/F7 远期（F7 依赖 F6b 的冒烟评估做质量门）。
- 更新后的 Phase F 队列：F5 长任务后台句柄 → **F6a 进化管线接快照回滚** → 工具级审批 → F6b 真跑评估器 → handoff 注入 → F6c 评估中心 / F7 一句话建 bot。
