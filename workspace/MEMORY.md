# MEMORY.md — Grok on dev198 (飞书通道续航)

> 由本机 mycc 记忆 + 通道部署自动同步，供飞书↔Grok 会话检索。
> 同步时间：自动生成。Secret 不入库。

## Preferences

- 用户称呼：川哥；回复默认中文、简洁直接、表格对比优先。
- 飞书域名直连：NO_PROXY 含 `.feishu.cn,.larksuite.com`；`LARK_CLI_NO_PROXY=1`。
- Grok 访问 xAI 走 mini 代理 `http://10.9.1.57:10808`。
- 飞书通道是 **执行型 Agent**：要改/修/跑时必须调用工具动手，禁止只甩步骤。

## Feishu / Grok Channel (dev198)

- 主机：chuan-HP / dev198 / 10.9.1.198；SSH 别名 `dev198`（frpc 22198）。
- Bot App ID：`cli_a9f1cd1366751bc7`（PersonalAgent 扫码注册）。
- 授权用户 openId：`ou_6bde3a204c8499a3b6c26677c7c9a070`（陈川Rayman）。
- QR 注册服务：`~/feishu-qr-login-module`，systemd `feishu-qr-login`，凭据 AES 存 `.data/feishu-accounts.json`。
- 桥接：`~/feishu-grok-bridge`，systemd `feishu-grok-bridge`，WS 长连接收消息 → `grok -p` 执行 → 回飞书。
- 默认工作区：方案 L 下**管理**用 `workspace/leader`，**产品**用 `workspace`，**AI**用仓根；可用 `/cwd`（限 `$HOME`）。
- 执行参数：`bypassPermissions` + max_turns 见 .env；会话按 chat+cwd+role resume。
- Grok 登录保活：`grok-xai-refresh.timer` 每 2h。


## 身份通道方案 L / 路线 M·H（2026-07-21）

> **触发**：身份 / 管理 / 产品 / AI 通道 / 方案 L / 多 Bot / 粘滞
- ★★★ **方案 L 已上线**（commit `fc15af3`）：单 Bot + 默认**管理**；`产品：`/`AI：` 或「换产品/换 AI」进入；粘滞 30min；「换管理」回默认
- cwd：管理 `workspace/leader` · 产品 `workspace` · AI `~/feishu-grok-bridge`（仓根）
- 实现：`lib/role-identity.mjs` · session key role 段 · `ROLE_DEFAULT`/`ROLE_STICKY_MS` · 卡片徽章【管理|产品|AI】
- 口语：`停` / `新话题` / `帮助`；测试 `npm test` 含 `test/role-l.test.mjs`
- ★★ **方案 M（TODO）**：2～3 Bot（Leader/PM/AI）入口分身；L 用稳仍串台再开；清单见 `plans/role-channel-L-M-H.md`
- ★★ **方案 H（TODO）**：Webhook 备选 + 多账号运维 + 可选调度/权限/告警；多人共用或企业 HTTP 时再开
- 原则：拆上下文边界优先；不为招聘/绩效/每产品线无限开 Bot
- tags：#飞书 #通道 #身份 #Grok #方案L #todo


## 4.2 Wiki + 1967 KidsBench（2026-07-22～23）
- 4.2 组织目标 wiki 树：父 `SpmRwLiKAiE1HMkYdoQc2VWenLb`（子目标+里程碑，无任务层）；索引 `leader/exports/42-wiki-created-2026-07-22.json`
- 1967 接口文档已完成：wiki `AGM7wibV0ivDy2k7eqlcJIdNnbU` · 表 `recvneMhAfo7YK` · 底稿 `leader/exports/1967_kidsbench_interface_doc.md` · 源码 `/home/chuan/kidsbench-eval`
- `docs +update --content @file` 必须相对路径；交付物写 wiki 链
- tags：#P2 #4.2 #KidsBench #1967

## Skills

- 飞书 skills 在 `~/.grok/skills/`（lark-* / feishu-*），优先用 `lark-cli --as bot` 或 MCP。
- 用户身份资源（个人云文档/日历）需 user token；bot 身份处理应用资源与消息。

## From memory-items (filtered)

> - ✅ 好："飞书签名算法 key = `timestamp + "\n" + secret`"
> - ❌ 坏："飞书 open_id 是应用级的：xxx；另外 GET /bot/v3/info 返回 xxx"（应拆成两条）
> - tag 表：`#飞书` `#文档` `#上传` `#消息` `#签名` `#通道` `#卡片` `#gemini` `#黄金` `#抖音` `#知识库` `#scheduler` `#health` `#token` `#bug` `#MCP` `#记忆` `#路径` `#多Agent` `#方法论`
- **mycc 后端稳定化**：飞书 MCP token 三层防护已上线，下一步关注 health-monitor 稳定性
- ★★★ 飞书发送失败排查：1) 检查 config.json 有无 secret 2) 验证签名算法（key=stringToSign，msg=空）3) 看错误码 #飞书 #签名 #bug
- ★★★ github-radar 执行流程：Step1 `python3 github-radar.py` → Step2 cc 读 JSON 分析判断 → Step3 `send.js` 发飞书 #scheduler
## [project/技术-飞书]
> **覆盖**：飞书 API 用法、Docx block 写入、文件上传、消息发送、签名算法、错误码。
> **触发**：飞书/消息/卡片/文档/block/Docx/错误码/上传/下载/签名
- ★★★ 飞书签名算法：HMAC-SHA256，**key = `timestamp + "\n" + secret`**，message = 空字符串，输出 base64 #签名
- ★★  飞书错误码 19021 = sign match fail（签名验证失败） #签名 #bug
- ★   飞书错误码 99991668 = 机器人不在群中
- 飞书 Bot 若启用了「签名校验」，所有请求（含无签名字段的）都必须提供合法签名 #签名
- ★★★ 飞书 WebSocket 事件字段名与 REST API 不同：事件用 `message_type`/`event.sender`，API 用 `msg_type`/`msg.sender` #消息
- ★★★ 飞书群聊带 @mention 的消息类型是 `post`（富文本），不是 `text`；post 结构：`{content:[[{tag:"text",text:"..."},{tag:"at",...}]]}` #消息 #通道
- ★★  NO_PROXY 必须在**任何飞书 API 调用之前**设置（包括 getAccessToken），否则第一个通道会走代理失败 #bug
- ★★  codex/gemini 三机器人均可在群内调用飞书 MCP（stdio 模式，同一 app 凭证 cli_a9f1cd1366751bc7） #MCP #多Agent
- ★★★ 飞书卡片原地更新：`client.im.message.patch({path:{message_id}, data:{content: JSON.stringify(cardJson)}})`，需要 `sendViaSDK` 返回 `messageId` #卡片
- ★★  飞书卡片 header.template 控制颜色：blue=进行中, green=完成, orange=部分失败, red=全部失败 #卡片
- ★★  飞书卡片进度条用 Unicode block 字符实现：`▰`(filled) + `▱`(empty)，10 格 = 百分比 #卡片
- send.js `\n` 换行：rawContent 需 `.replace(/\\n/g, '\n')` 才能正确换行，否则飞书原样显示 #消息
- ★★  Feishu docx block_type 2（文本块）支持 link：`text_element_style.link.url` #文档
- ★★★ 飞书写文档 blocks 唯一可靠方式：`feishu_openapi_call` POST `/open-apis/docx/v1/documents/{doc_id}/blocks/{doc_id}/children`，body `{"children":[...]}` 不加 index 字段 #文档
- ★★  飞书 Drive 分片上传 `upload_prepare`、`upload_part`、`upload_finish` 必须使用同一身份 token（同一 app + 同一用户），否则报 `upload user not match` [2026-03-12] #上传 #token
- ★★  飞书 Docx 追加现有文件的可行流程：先创建空文件块（`block_type=23`）再 patch 替换文件，不能在创建块时直接传 `file_token` [2026-03-12] #文档 #上传
- ★★  飞书 MCP 应用 `cli_a9f1cd1366751bc7` 当前缺少 `calendar:calendar.event:create`，通过 MCP 创建日程会报权限不足 [2026-03-10] #MCP
- 飞书 MCP 强制重授权可通过删除 `~/.feishu-mcp/tokens.json` 后重新走 OAuth 授权流程 [2026-03-10] #MCP #token
- ★★  飞书开发者后台新增权限后，已存在的 OAuth token 不会自动获得新 scope；需刷新 token（如删除 `~/.feishu-mcp/tokens.json` 后重走 OAuth）才生效 [2026-03-12] #token #MCP
- ★★  飞书 docx 文件块（block_type=23）创建流程：① createBlock → `file: {token: ''}` 获得容器块+子块ID；② 上传媒体到子块；③ PATCH with `replace_file: {token}` [2026-03-12] #文档 #上传
- ★★  飞书 MCP 技能文档已固化「飞书文档嵌入大文件」章节，包含 5 步伪代码与 4 个关键陷阱，可作为同类任务的复用模板 [2026-03-12] #文档 #上传
- ★★★ **飞书 docx block_type 23（media block）用 `file` 字段携带视频 token**，不是 `video` 字段；提取媒体时必须通用检查 file/image/video 三个字段，不能按 block_type 硬编码 [2026-03-12] #文档 #bug
- ★★  `.claude/skills/feishu-mcp/references/api-traps.md` 已创建，固化 Docx 写块/文件上传/消息签名/错误码/MCP 注意事项的高频陷阱速查 [2026-03-12] #路径
- 飞书 MCP 应用 `cli_a9f1cd1366751bc7` 视角下，川哥的 open_id 是 `ou_6bde3a204c8499a3b6c26677c7c9a070` [2026-03-12]
- ★★  **后台任务心跳进度卡片**：`runTaskAsync` 中启动 `setInterval(2min)` 定时调用 `updateProgressCard()`，`finally` 块清理定时器。解决长任务（codex/gemini CLI）飞书端无反馈问题 [2026-03-12] #卡片 #scheduler #多Agent
- ★★★ **Gemini MCP 桥接（function calling 模式）**：`mcp-bridge.ts` 轻量 JSON-RPC stdio 客户端，将飞书 MCP 工具暴露为 Gemini FunctionDeclaration；白名单 12 个工具；`gemini-api.ts` 实现最多 10 轮 function calling 循环；工具注册失败自动降级纯文本 [2026-03-14] #gemini #MCP
- ★★  If wrapped tools return `field validation failed`, fallback to `feishu_openapi_call` for direct OpenAPI calls [Win 2026-03-09] #MCP #bug
## [project/技术-飞书多通道]
- 飞书多通道最多 5 个，环境变量前缀：`FEISHU_`（personal）、`FEISHU2_`（rayman）、`FEISHU3_`（alex）、`FEISHU4_`（codex）、`FEISHU5_`（gemini）
- `oc_bc2d9de68b871c63ba1867b1d49912ad` 群对 FEISHU1~FEISHU5 均返回错误码 `230002`（bot 不在群）[2026-03-10] #bug
- ★★★ 飞书 open_id 是**应用级作用域**：同一个用户/bot 在不同 Feishu App 看到的 open_id 不同
- 飞书回复路由：优先用 `lastIncomingChatId`（chat_id 类型），fallback 到配置的 `receiveUserId`（open_id 类型） #消息
- 只有经过飞书后端的 P2P 私聊会写入 `0-System/chat-history/p2p/*.md`；CC CLI 本地提问不会归档 [2026-03-10] #记忆
- ★★  飞书群聊上下文缓存已实现为每群最近 30 条 WebSocket 消息，cc/codex/gemini 三引擎共用同一缓存策略 [2026-03-10] #多Agent
- 飞书多通道启动机制：启动时扫描 5 个 slot，仅对存在 App ID 的 slot 注册通道，最后由 `ChannelManager.startAll()` 统一拉起；单通道失败不阻断其它通道 [2026-03-10]
- 飞书通道隔离边界：每通道独立 `ChannelContext`（会话历史/任务队列/回复路由/`chatSessions`），MCP 工具与 skills 为进程级共享 [2026-03-10] #MCP
- `processFeishuMessage` 分流顺序：先检测团队模式触发词（仅 cc 通道）→ 再按 `ctx.engine` 将 codex/gemini 直连 `processCliEngineMessage`（spawn CLI、无 session）→ 最后 cc 普通消息走任务/对话分类 [2026-03-10] #多Agent
- codex/gemini 仅在飞书群消息被路由到 `FEISHU4`/`FEISHU5` 时由后端按需拉起处理 [2026-03-14] #多Agent
- ★★★ **SDK Session 冲突**：`unstable_v2_resumeSession` 不能 resume 已被其他 Claude Code 进程占用的 session，否则 SDK 子进程卡死零输出。飞书通道已改为每次创建新会话，不再 auto-select 历史 session #通道
- ★★  飞书消息处理已加去重机制，防止 WebSocket 重复投递触发重复执行 [2026-03-11] #消息
> **覆盖**：飞书签名错误、通道串台、卡片错误码、send.js 历史 Bug 根因。
- 飞书 sign match fail：原因通常是 config.json 缺少 secret 字段 #签名 #bug
- 飞书 sign match fail：或签名算法中 key/message 搞反了 #签名 #bug
- 飞书多通道串台（已修复）：多通道共享同一 session → claim() 改为互斥，拒绝跨通道抢占 #通道 #bug
- 飞书回复到错误窗口（已修复）：固定 open_id 回复 → 改为动态 lastIncomingChatId 回复到来源 chat #通道 #bug
- 飞书卡片错误 11246 (update_multi is false)：使用了 Card Schema 2.0 格式（`card.body.elements`），正确应直接用 `card.elements`，不加 `schema: '2.0'` #卡片 #bug
- ★★★ `@larksuiteoapi/node-sdk` 的 `console.info`（非 `console.log`）会污染 MCP stdio stdout，破坏 JSON-RPC 握手。修复：`local.ts` 中同时重定向 `console.log` 和 `console.info` 到 stderr #bug
> **覆盖**：mycc 后端各模块的绝对路径（feishu.ts/http-server/tell-me/send.js 等）。
- 飞书通道核心：`.claude/skills/mycc/scripts/src/channels/feishu.ts`（约 900 行）
- 飞书凭证：`.claude/skills/mycc/scripts/.env`
- 飞书私聊历史按日归档路径：`0-System/chat-history/p2p/YYYY-MM-DD.md` [2026-03-10] #记忆
> **触发**：tell-me/通知/webhook/飞书群通知/config.json
- config.json 完整格式：`{"webhook": "https://open.feishu.cn/...", "secret": "xxx"}` #签名 #消息
- 当前 webhook：`[REDACTED_FEISHU_WEBHOOK_URL]`
> **覆盖**：端口/启动/重启命令、Scheduler 机制、token 防护、HTTP API 端点、open-feishu-mcp 路径。
- open-feishu-mcp-server 部署路径：`/Users/rayman.chen/mycc/open-feishu-mcp-server/dist/local.js`（stdio 模式） #MCP #路径
- 飞书 MCP 应用凭证（MCP 工具专用）：App ID `cli_a9f1cd1366751bc7`，OAuth token 缓存 `~/.feishu-mcp/tokens.json` #MCP #token
- 飞书 OAuth redirect_uri 白名单需添加 `http://localhost:9876/callback`（在飞书开发者后台 → 安全设置） #MCP #token
- ★★★ **飞书 MCP token 三层防护**（全局强制规则 2026-03-08）：HealthMonitor 每 5 分钟检查 `tokens.json` 存在性 → 过期前 30 分钟用 `refresh_token` 自动刷新 → 成功后备份到 `tokens.backup.json`，丢失时自动恢复。`app_secret` 从 `.mcp.json` 动态读取 #token #health #MCP
- ★★★ `health-monitor.ts` 新增飞书 token 第二备份路径：`~/.claude/feishu-token.backup.json`（与 `~/.feishu-mcp/` 异目录隔离）[2026-03-14] #token #health
- ★★  `backupFeishuMcpToken()` 已改为每次同时写入 `~/.feishu-mcp/tokens.backup.json` 与 `~/.claude/feishu-token.backup.json` [2026-03-14] #token #health
- ★★  飞书 MCP 告警中的手动重授权命令路径已从 `/tmp/feishu-reauth.mjs` 更正为 `scripts/feishu-oauth-auth.mjs` [2026-03-14] #MCP #路径
- ★★  `executeTask` 双引擎都失败时会记录 `❌ 全部失败`，并通过 `server.broadcastToFeishu?.()` 广播告警 [2026-03-11] #scheduler #多Agent
- ★★★ 飞书三引擎群聊：群聊 ID `oc_f4a09ffbd709b39c917b927ecb9d96b6`，@cc → Claude SDK，@codex → `codex exec` CLI，@gemini → `gemini -p` CLI #多Agent #通道
- ★★★ **多模态任务分工（方案A）**：cc 负责读取飞书文档/下载文件（MCP 工具），Gemini API 负责多模态分析（视频/图片/音频）。后续评估 cc token 负担或 Gemini 功能升级后可切回方案B（Gemini 直接调 MCP）。该流程需在飞书通道下发执行，非终端操作 [2026-03-12] #gemini #MCP #多Agent
- mycc 三智能体协作主链路是「飞书群聊 + MCP」，与 ACP 无直接依赖 [2026-03-09] #多Agent #MCP
- ★★ 待完成优化：半自动任务路由，飞书群收到任务后由 cc 自动判断并分配给 Claude/Codex/Gemini [2026-03-11] #多Agent
- ★★★ 半自动任务路由已落地：飞书 `msgType === "task"` 时由 `autoRouteEngine()` 按关键词自动分配 `cc` / `codex` / `gemini`，无需显式 `@codex` 或 `@gemini` [2026-03-11] #多Agent
- ★★★ `ipo-report` 的飞书发送通道已从 `tell-me/send.js` webhook 切换为 `open-feishu-mcp` `send_message` [2026-03-10] #MCP #消息
- Ghost OS 接入 mycc 的 MCP 注册点是 `.mcp.json`（按 `open-feishu-mcp-server` 同类 entry 方式新增）[2026-03-11] #MCP
- ★★  飞书候选人对比分析文档采用 latest-first 规则：最新分析必须插入文档顶部 [Win 2026-03-09] #文档

## 自改进三件套（2026-07-17）
- `BEHAVIORAL_RULES.md` / `SELF_REVIEW_CHECKLIST.md` / skill `agent-self-improve`
- `scripts/session_defrag.py` · handoff 模板 `plans/SESSION_HANDOFF_TEMPLATE.md`
- 搬表进度：`plans/feishu-migration-conventions.md`

## 自改进加固（Plover/BrainPilot/成本）
- Active Plan：`plans/ACTIVE_PLAN_TEMPLATE.md` / `_active-plan.md`；Completed 冻结
- Auditor：写飞书后回读；搬表 Step 5
- 预算：`scripts/tool_budget_hint.py` simple/normal/heavy 15/40/80；R16–R19

## Archived Sessions (auto)
- ★★  会话归档 `6479ee4a`「GitHub Memory Systems for Grok Build Integration Search」reason=backfill size=42.3MB path=`/home/chuan/.grok/sessions-archive/6479ee4a-c7ed-44fb-9225-2cb36261f8e2.20260719-094504` topics=将我飞书画板中 1. Q3 优化迭代 50x（i504、i505）系列 demo 车产品定义与开发基线，渐进式提升功能范围与体验标准。2. Q3-Q4 完成 50x 系列 demo / 先把以上内容 主责人 设置为 张双麒，协作人为杨海琳 / 将画板中 1. Q4 在 50x 系列 demo 车上完成【保密 demo】AI 助手贾维斯及多模态交互原型的部署与演示验证。相关内容和里程碑，搬运至飞书多维表格 子目标：Q4 在 [2026-07-19] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `6479ee4a`「OpenClaw Hermes Agent Feishu Channel Architecture Session Analysis」reason=soft_max size=5.7MB path=`/home/chuan/.grok/sessions-archive/6479ee4a-c7ed-44fb-9225-2cb36261f8e2.1784445033644` topics=你搜索读取一下 GitHub 上 open claw 和 Hermes agent 的源码，分析一下他们的飞书通道 的源代码和整体架构，是如何确保消息畅通，通讯流畅，并且可以分会话分 session 记忆以及执行任务的。 / 可以，你继续做吧，列出改造清单以及对应收益。 / P0 和 P1 都开始做吧，做完之后你做好验收，确保没问题。 [2026-07-19] #session-archive #飞书 #记忆 #路径

## [project/feishu-bridge 改造总览] (2026-07-19 收尾)
> **触发**：bridge 升级 / P0 P1 P2 P3 / health / 媒体 / OpenClaw Hermes
- ★★★ **P0～P2 已上线**：进程锁、持久 dedupe、per-session 队列、sessionKey 群按人、@bot 校验、history、限速、debounce、`/stop` `/new`、进度卡片
- ★★★ **P3-1/2/5 已上线并实飞验收**：模块拆分（`lib/*`）；`GET 127.0.0.1:18765/health`；图/文件入站 `.inbound-media/`（飞书真图可读）
- ★★ **P3-3 Webhook / P3-4 多账号延后**：见同文件 P3 节；ai-memory `notes/feishu-bridge-p3-deferred.md`
- 测试：`npm test`（P0/P1+P2+P3）· `npm run test:accept` · `npm run test:accept:p3`
- 清单：`workspace/plans/feishu-bridge-upgrade-checklist.md`
- 仓：`~/feishu-grok-bridge` 推 `origin/feishu-grok-bridge`（勿 force main）

## [project/feishu-bridge P3] (2026-07-19)
> **触发**：P3 模块再拆 / health / Webhook / 多账号 / 媒体入站
- ✅ **P3-1 模块再拆**：`bridge.mjs` 组装；`lib/feishu-send|card|grok-runner|session|message-parse|…`
- ✅ **P3-2 Health**：`GET 127.0.0.1:18765/health`（`HEALTH_PORT`/`HEALTH_HOST`；0=关）
- ✅ **P3-5 媒体入站**：`lib/media-inbound.mjs` 落盘 `workspace/.inbound-media/`，prompt 注入，full 模式；**实飞读图通过**
- ★★ **P3-3 Webhook（延后）**：默认 WS；仅企业强制 HTTP 或需穿透时做；challenge+签名；复用 dedupe/queue
- ★★ **P3-4 多账号（延后）**：一进程一 appId 推荐；lock 已是 `bridge-<appId>.lock`；open_id 应用级勿串；FEISHU1～5 统一运维时再开
- 验收：`npm test` · `npm run test:accept:p3` · `curl -sS 127.0.0.1:18765/health` · 清单 `plans/feishu-bridge-upgrade-checklist.md`

## [method/arxiv-to-practice] (2026-07-20)
> **触发**：细读论文 / arxiv / 论文收益 / MAS / SkillCorpus / 信息瓶颈
- ★★★ skill：`~/.grok/skills/arxiv-to-practice`（镜像 `workspace/.grok/skills/arxiv-to-practice`）
- ★★ 流程：全文取证→claim 条件化→映射本仓→收益矩阵→backlog/验收→沉淀
- ★★ IB(2607.16133)：MAS 增益=压缩收益−β·丢信息；默认单 Agent；queue≠MAS
- ★★ SkillCorpus(2607.15557)：utility/robustness/safety；coverage+harness 边界；先修桥再堆 skill
- 笔记：`plans/arxiv-2026-07-analysis-full.md` · `plans/arxiv-2026-07-mas-ib-skillcorpus.md`

## Product — P003 读写台（EyesCare）(2026-07-20)
> **触发**：P003 / 读写台 / EyesCare / 小可 / KidsHub / Feature List / 护眼屏 / BOM / 物料
- ★★★ 主 PRD **V1.7.5-20260610** wiki `SfVwwSRNkiDgtEkOOhScs3YNnFe`；本地 `archive/product-docs/to-rw-desk/`，优先读 **KNOWLEDGE.md**
- 品牌 EyesCare 爱视可；型号 **Pro/Max/Ultra**；摄像头定点 **合芯影立 5006**；合并协议见 README
- ★★ Feature List 三视图：Max 157 / Ultra 201 / 降本护眼屏 33 → `specs/SPECS.md`（base `AuAFbpfEtaVyLKsAD1mcJa3Rnjc` / `tblFvv2FN5NZIGPz`）
- ★★★ 软件/AI V2.0 树 24 篇 → `software-ai/SOFTWARE-AI.md`；wiki `I0r5wmn1Aih2HmkzuQCcDSqbnCe`
- ★★ SKU 规格名表 sheets `I6pJs9aarh5TwatCQ4WcNOTWnkh` sheet `0ISHOF` → `bom/SKU-SPECS.md`；工艺手册 **V1.3** 默认护眼屏2.0线
- ★★ 包材现行页签：Max/Ultra **V1.3** (`jaQILh`/`UmK5pb`)；屏 **V1.1** (`1Zc4n8`)；详见 `bom/PACK-BOM-LATEST.md`；工艺手册 V1.2 `Nr5BwrmMLirbblkudU5cXLExnfd`
- ★★★ **产品 BOM** wiki `Dg09wcBQliPksUkMLSHc2Xfzntd`（2.2.6）→ `bom/BOM.md`；现行 FQT 五档 + Max/Ultra 整机 SME000215/216 + 屏 SME000202 + 包材 STH V1.3；无 Pro FQT
- 合并：参数数值→Feature List；命名/摄像头/按键→主 PRD；**物料/SKU/适配器→BOM 拆分现行版**
- 快捷：`plans/p003-rw-desk-knowledge.md` · `p003-feature-list-specs.md` · `p003-software-ai.md` · `p003-bom.md`
- 未读续接：Pro Feature 视图、小程序合集、软件基线、降本 Max/Ultra V2.0 等
- tags：#产品 #P003 #读写台 #PRD #软件 #AI #规格 #BOM
- ★★  会话归档 `e080f9b3`「Read SKU sheet update pack process doc」reason=soft_max size=5.5MB path=`/home/chuan/.grok/sessions-archive/e080f9b3-8d91-4b6d-9b24-8fcb3e5ebbc4.1784603077968` topics=【近期对话上下文（自动注入，可参考）】 - 适配器：Max **联想** GaN；Ultra **华硕 100W** 4. **合并规则补充** 物料/SKU/包材/适配器 → **BOM 现行**；光学数值 → SPECS；命名/按键/摄像头定点 → 主 PRD。立柱行程 ≠ VID 光学行程。 继续丢下一批链接即可 / 【近期对话上下文（自动注入，可参考）】 PRD。立柱行程 ≠ VID 光学行程。 继续丢下一批链接即可接着合并。需要 push 再说一声。 [user:ou_6bde3a204] 基于 https://futurus.feishu.cn/wiki/Nr5BwrmMLirbblkudU5cXLExnfd 这个空文档，创建 / 【近期对话上下文（自动注入，可参考）】 ocess/PACK-PROCESS-V1.md` `KNOWLEDGE.md` §12 已挂接 打开 wiki 即可看画板；要改工序或升 V1.1 直接说。 [user:ou_6bde3a204] 整机组装 可以去掉，这个文档主要是整机生产完成后，进行打包装箱的工艺说明。 [a [2026-07-21] #session-archive #飞书 #记忆 #路径
- ★★  会话归档 `915871c6`「P2 视图本周主责任务清单」reason=hard_max size=146.4MB path=`/home/chuan/.grok/sessions-archive/915871c6-2f4c-4af2-b3a3-7f9f34bae557.1784617686769` topics=【近期对话上下文（自动注入，可参考）】 SN：主机、屏各 1，一一对应 | 类型 | 箱体 | 保修卡 | |------|------|--------| | 无屏 | 主机箱 1 | ×1 | | **含屏套组** | **主机箱 1（屏在内）** | ×2 | | 屏单卖 | 独立屏箱 | ×1 | **已同步* [2026-07-21] #session-archive #飞书 #记忆 #路径

## Prompt/Skill 自迭代（2026-07-21）
> **触发**：自迭代 / evolve / 进化 prompt / 沉淀 skill / Hermes
- ★★★ 轻量闭环对齐 Hermes：friction → mine → propose → apply（门控）→ lineage
- skill：`prompt-skill-evolve`；脚本 `scripts/evolve/*`；角色 PROMPT 注入 rules
- 路径：leader `workspace/leader/PROMPT.md` · pm `workspace/PROMPT.md` · ai `prompts/ai/PROMPT.md`
- 飞书：`AI：跑一次自迭代`；apply 必须 `--yes`
- 参考：NousResearch/hermes-agent · hermes-agent-self-evolution（DSPy 可选，未强制）
- tags：#Grok #Hermes #skill #prompt #自迭代

## 主动进化顾问（2026-07-21）
- 达门槛主动卡片：收益/优劣势；口语：评估进化 / 同意进化 / 应用提案 / 跳过进化
- P0：eval-skills 回归；apply 强制 --yes
- P1：curator 归档 draft；日/周 timer：advisor / curator / weekly propose
- tags：#Grok #evolve #顾问
