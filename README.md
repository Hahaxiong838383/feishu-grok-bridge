# feishu-grok-bridge

飞书 PersonalAgent Bot（WS 长连接）↔ Grok Build / Kimi Code / OMP 多引擎 headless 网关。

## 依赖

1. 已用 `feishu-qr-login-module` 扫码注册，凭据在加密 `accounts.json`
2. dev198 已装 Grok Build 且 `grok login` 有效
3. mini xray 代理可用（Grok 访问 xAI）
4. Kimi 用户需在控制面绑定自己的 Kimi Code 订阅；Kimi 直连，不走 xray

## 未完成任务的交付

分段长任务的开通条件、飞书私聊验收及如何退回上一批名单，见[运维 Skill](ops/skills/segmented-task-release/SKILL.md)；[发布记录](docs/rollbacks/2026-11-27-long-task-pilot.md)区分已上线能力与尚未实测的场景。

| Runner 错误码 | TaskSessionLog 终态 | 用户回执 |
|---|---|---|
| `GROK_PARTIAL` | `task_partial` | 任务未完成，展示已产出的部分 |
| `H_AWAITING_CONFIRMATION` | `task_awaiting_confirmation` | 结果待确认，先核对实际执行情况 |

这两种状态都结束本轮执行，不是成功，也不是自动续跑信号。RPC 重放保留错误码、原因和片段；飞书消息 ACK 只记录送达。重启后 Outbox 补发原回执或补记 ACK，不重新执行任务。普通异常即使携带输出片段，也不会因此被归类为部分成果。

### Antigravity 飞书私聊分片

H 为同一席位、应用、本人、私聊和入站消息保留独立的工具回执索引。Grok 的文档分段入口处理特定文档任务。Antigravity 在私聊执行器内分片，可以覆盖通过 H 工具逐项处理的飞书批量任务。

- 单片最多 20 分钟。累计 100 个不同的成功操作后，工具提示模型保存游标和剩余清单。模型需要主动交接时，在最后单独一行返回 `[[H_CONTINUE]]`。
- 本片有新回执并遇到交接标记、执行超时或官方轮数、输出上限时，重新核验席位与执行模式，恢复原 ACP 会话、目录和消息身份。整个任务最多 96 片、5 小时，网关另留回传时间。
- 同一消息的相同写请求沿用原幂等记录。成功回执数不等于完成文件数。恢复时按实际对象回读，跳过已生效项。结果待查的写入先核实，审批未完成、主动停止、无新进展和一般异常都不会触发自动重试。
- 回执索引存放在执行器用户的 `~/.local/state/h-agy-execution/checkpoints/<uid>/`。不要将回执、会话或令牌复制到其他席位。服务重启不会自动复活旧终态任务。只有原生 Shell 活动而无 H 工具回执时，不自动重放。

验收命令为 `node --test test/antigravity-slices.test.mjs`。参见[分片实机验收和回滚记录](docs/rollbacks/2026-12-19-agy-slices.json)。

### Antigravity 模型连接恢复

初次连接和恢复分片时，执行器都会核对官方席位返回的模型、思考档位与执行模式。目录暂空、选项缺失、握手断线或初始化内部错误时，在本片剩余时间内分别等待 1、3、8、20、40 秒后重试。拿到会话 ID 后始终恢复该会话。用户停止会中止等待。

日志中的 `antigravity seat setup` 只记录尝试次数、原因、是否恢复旧会话和能否重试。持续缺少模型列表与偏好不可用分别报错，不自动降档。进入 `onReady` 后不再走握手重试，避免断线重发提示词。

验收命令为 `node --test test/antigravity-model-recovery.test.mjs`。参见[实机模型重连与回滚记录](docs/rollbacks/2026-12-19-agy-model-recovery.json)。

## 运行（dev198）

```bash
cd ~/feishu-grok-bridge
node bridge.mjs --check   # 验凭据解密 + tenant token
systemctl --user status feishu-grok-bridge
journalctl --user -u feishu-grok-bridge -f
```

## 关键环境变量

| 变量 | 默认 | 含义 |
|------|------|------|
| `GROK_TIMEOUT_MS` | `600000` | **单次** grok 进程墙钟上限（10min）。不是空闲切 session |
| `GROK_MAX_TURNS` | `40` | 执行型 max_turns |
| `GROK_SHORT_MAX_TURNS` | `8` | 简单问答 max_turns |
| `GROK_SESSION_MAX_BYTES` | `20971520` | ≥20MB 归档并换新 session |
| `GROK_SESSION_RESUME_MAX_BYTES` | `5242880` | ≥5MB 跳过 `-r` 换新 id |
| `GROK_EXTRA_ARGS` | — | 仅 **full** 模式附加（如 `--experimental-memory`） |
| `H_GROK_DISABLE_NATIVE_MEMORY_TOOLS_UIDS` | — | 沙箱租户关掉 grok 自带 `memory_search/memory_get`（`--disallowed-tools`）；空=关、`all`、或逗号 uid 名单。只动工具面，`[memory]`/首轮注入不变；owner 不受影响 |
| `H_MEMORY_RECALL_INJECT_UIDS` | — | 服务端确定性召回注入：任务 spawn 前用租户自己的 ai-memory 检索 top-k 拼进 prompt（历史块之后、当前任务之前）。空=关、`all`、或逗号 uid 名单；只对沙箱租户，owner 不注入 |
| `H_MEMORY_RECALL_INJECT_GROUP` | `0` | 群聊是否注入（默认不注入：群里回复可能复述个人记忆） |
| `H_MEMORY_RECALL_MAX_ITEMS_SHORT` / `_FULL` | `2` / `5` | 注入条数上限（按任务模式） |
| `H_MEMORY_RECALL_MAX_CHARS_SHORT` / `_FULL` | `300` / `1200` | 注入总字数上限（按任务模式） |
| `H_MEMORY_RECALL_TIMEOUT_MS` | `3500` | 检索超时兜底（热路径 120–180 ms；本机 ollama 卸载查询向量模型后首查 ~3.5 s，已用 keep_alive=-1 常驻）；超时/异常一律跳过注入，绝不阻断任务 |
| `H_ENV_HOT_RELOAD` / `H_ENV_HOT_RELOAD_MS` | `1` / `15000` | `.env` 热加载（09-06 重启机制 Phase 0）：bridge 与 runner-worker 每 15 s 看 mtime（或 `SIGHUP`），**只热应用调用时读的白名单键**（`H_*_UIDS` 族、`H_MEMORY_RECALL_*`、`H_MEMORY_MIRROR/CONFLICT/DIGEST`、`H_CONFLICT_RETRY_MS`、`CHAT_HISTORY_*`，清单见 `lib/env-hot-reload.mjs`）；其它键变化只记一行 `env changed (needs restart)` |
| `H_STARTUP_CONNECT_CONCURRENCY` | `6` | 开机建连并发（此前 18 个 App 串行 ≈ 30 s 无人接消息） |
| `H_STARTUP_CONNECT_DELAY_MS` | `0` | **仅受控实验用**：开机后先等 N ms 再建连，人为拉长断连窗口测飞书补推语义；生产保持 0 |
| `H_BOOT_JOBS_DELAY_MS` / `H_BOOT_JOBS_STAGGER_MS` | `30000` / `1500` | 开机 digest / mirror / context 推送延后 N ms 开始、逐租户间隔 M ms（此前全连上那一秒 17 租户齐发，召回从 120 ms 变 2 s）；镜像已推哈希落盘 `workspace/.state/memory-mirror-sent.json`，内容没变不重推 |
| `WORKER_RESTART_NOW` / `FORCE_WORKER_RESTART` / `WORKER_WAIT_SEC`（部署机 env） | `0` / `0` / `180` | **worker 重启策略（09-06 Phase 0 第 4a 项）**：deploy 用 `scripts/worker-deps.mjs` 算 worker 依赖树，变更没碰 → 不重启；碰到协议文件 `lib/runner-worker-ipc.mjs`/`lib/runner-rpc.mjs` → 立即走 `ops/worker-restart.sh`（等在途归零 + 派发保持 + 等连回）；其它 → 记 `workspace/.state/worker-restart-pending.json`，**每天 03:30 的 `feishu-grok-worker-nightly.timer` 在零任务窗口重启**（安装：`ops/install-worker-nightly-timer.sh`）。`healthz.workerRestart` 暴露 deployedCommit / pending / nightlyLast / dispatchHold。**重启 worker 只准走 `ops/worker-restart.sh`** |
| `H_DISPATCH_HOLD_MAX_WAIT_MS` | `180000` | **派发保持上限（09-06 Phase 0 第 4b 项）**：`ops/worker-restart.sh` 重启 worker 前落 `workspace/.state/runner-dispatch-hold.json`，bridge 只收消息不派任务（开始卡照发，任务晚几秒开始）；文件带 until、bridge 再设此上限，超过照常派发并记 `forcedThrough`。`healthz.dispatchHold` 看 active/waiting/holdsSeen |
| `H_EGRESS_TARGET_HOSTPORT` | `cli-chat-proxy.grok.com:443` | 出口探针的目标（对本机代理发 CONNECT，复刻模型调用这条路） |
| `H_EGRESS_PROBE_INTERVAL_MS` | `60000` | 探测间隔，最小 10 s |
| `H_EGRESS_PROBE_TIMEOUT_MS` | `12000` | 单次探测超时 |
| `H_EGRESS_FAIL_THRESHOLD` | `2` | 连续失败几次才判死（单次抖动不拉闸） |
| `H_EGRESS_GATE` | 非 `0` 即开 | 判死后是否在派发前拦住任务（`0` = 只观测不拦截）；未配代理时探针自动关闭 |
| `H_SANDBOX_SELFTEST_HOUR` | `3` | 沙箱自检的夜间触发小时（本地时区），每天在该小时内跑一次 |
| `H_SANDBOX_SELFTEST_WATCH_MS` | `600000` | 检查引擎二进制是否变化的轮询间隔（变化即触发一次自检），最小 60 s |
| `H_SANDBOX_SELFTEST_TIMEOUT_MS` | `20000` | 单次自检超时 |
| `H_RPC_ORPHAN_EXPIRE_MS` / `H_RPC_ORPHAN_SWEEP_MS` / `H_RPC_ORPHAN_EXPIRE` | `86400000` / `600000` / `1` | **孤儿 RPC 过期回收（09-11）**：ACK 后超时的请求按「结果不确定」留 `running` 等 worker 终态；终态一直不来（真机：09-05 定时任务、09-09 跑满 2 h 超时的任务）就永久卡住，巡检把裸计数当 critical。超过 EXPIRE_MS 仍无终态即补 `rpc_error(RUNNER_RPC_EXPIRED)` 收口，每 SWEEP_MS 扫一次（开机 90 s 后首扫），`H_RPC_ORPHAN_EXPIRE=0` 关闭。`/health.runnerRpc.orphans[]` 给明细（uid / botName / method / taskId 前缀 / ageMs，不带 prompt），`.expiry` 给回收运行态；`/health.apps[*].lastErrorAt` 给每个 Bot 最近一次 lastError 的时间（此前只有正文，巡检无法判新旧）。操作员手动处置仍走控制面「孤儿恢复」。 |
| `GROK_MAX_PARALLEL` | `3` | 不同 session 并行上限 |
| `GROK_QUEUE_INTAKE_PARALLEL` | `max(16, parallel×8)` | 进入公平调度器前的接单容量，避免 FIFO 遮住其他 App |
| `H_SCHEDULER_APP_WEIGHTS` | — | 可选 App 权重，格式 `appId:weight,...` |
| `H_SCHEDULER_ENGINE_WEIGHTS` | — | 可选引擎权重，格式 `grok:1,kimi:1,...` |
| `H_SCHEDULES` | `1` | 用户每日任务与一次性本人提醒总开关；设为 `0` 关闭 |
| `H_ONCE_REMINDERS` | `1` | 一次性本人提醒独立熔断；设为 `0` 时保留每日任务 |
| `H_ONCE_REMINDER_UIDS` | — | 可选租户 UID 灰度名单；空值表示全部登记租户 |
| `H_SKILL_PROPOSALS` | `1` | 对话式 Skill 分析与确认入口总开关；关闭后不分析、不发建议卡 |
| `H_SKILL_PROPOSAL_UIDS` | — | 可选租户 UID 灰度名单；测试期建议只放测试 Bot |
| `H_SKILL_REPEAT_DAYS` | `7` | 重复成功任务分析窗口 |
| `H_SKILL_REPEAT_MIN` | `3` | 主动建议所需相似成功任务数；用户主动发 `/skill` 不受此下限限制 |
| `H_SKILL_SUGGEST_COOLDOWN_DAYS` | `7` | 同一任务模式主动建议冷却期 |
| `H_FEEDBACK_FORM_URL` | — | 完成/失败卡“吐槽”直达的飞书 Base 表单；仅接受可信飞书表单 URL，空值隐藏按钮 |
| `H_RELEASE_ANNOUNCEMENTS` | `1` | 事件驱动的新功能上线卡；设为 `0` 停止拉取和发送新公告 |
| `H_RELEASE_ANNOUNCEMENT_INTERVAL_MS` | `60000` | 公告待发送列表轮询间隔；内容为结构化短卡，不调用模型 |
| `H_SCHEDULE_TICK_MS` | `60000` | 调度器拉取与触发周期；一次性提醒支持 30 分钟迟到窗口 |
| `GROUP_SESSIONS_PER_USER` | `true` | 群内按发送者隔离会话 |
| `CHAT_HISTORY_LIMIT` | `12` | 注入 prompt 的近期对话条数 |
| `HEALTH_PORT` | `18765` | 本机 health 探针端口（`0` 关闭） |
| `MEDIA_MAX_BYTES` | `26214400` | 入站单附件大小上限 |
| `H_DURABLE_STORE` | `sqlite` | Node 22+ 使用 SQLite 事务主存；`jsonl` 回退；`sqlite-required` 不可用即拒绝启动 |
| `H_SQLITE_STATE_FILE` | `workspace/.state/h-state.v1.sqlite` | Task/Outbox/follow-up/RPC 共用事务库 |
| `H_SQLITE_MAINT_STATUS_FILE` | `workspace/.state/maintenance-status.v1.json` | SQLite 运维匿名状态，管理台只读该摘要 |
| `H_SQLITE_BACKUP_DIR` | `workspace/.state/backups` | `VACUUM INTO` 在线压缩备份目录 |
| `H_DELIVERY_OUTBOX_RETRY_MS` | `15000` | 待送达结果重放周期 |
| `H_ORPHAN_RECOVERY_INTERVAL_MS` | `15000` | 匿名 orphan 上报与管理员操作轮询周期 |
| `H_RUNNER_RPC_MAX_PENDING` | `max(8, parallel×4)` | Runner RPC 背压上限 |
| `H_KIMI_NATIVE_SHADOW` | `0` | Native Kimi 影子流量开关；默认关闭且永不送达飞书 |
| `H_BASE_INTAKE` | `0` | Base Intake Worker 总开关；仅认领配置了 Grok/Kimi/OMP 真实 Bot 映射的“已排期”记录 |
| `H_BASE_INTAKE_TARGETS` | — | 执行引擎到目标 Bot 的私有 JSON 映射；只放生产 `.env`，禁止入 Git |
| `H_PROACTIVE_ACCEPTANCE` | `0` | 本机 0600 一次性公平调度真机验收入口；不开放公网 |
| `H_MEMORY_LIFECYCLE` | `1` | 短/中/长期、情景/语义分类及用户显式到期清理；固定和未授权过期的内容不自动删除 |

见 `.env.example`。配套 `session-gc.sh` / `grok-session-gc.timer` 做日扫。

## 执行站点的 Grok CLI 版本

打开[管理员后台 → 系统架构](https://ai.kidshub.cn/admin#architecture)，在架构图上方展开「执行站点 · Grok CLI 更新」。这不是独立 Tab。先点「检查更新」：它只查版本，不安装。看到本次任务「完成」和新的上游检查时间，再对照宿主、沙箱与上游三个版本。当前接入 dev198；Mini 的占位行不代表已经接入。

准备切换或回退版本时，见[发布、验收与回滚手册](docs/rollbacks/2026-11-23-grok-cli-releases.md)。

## 运维入口与隧道监测

- 管理员 Air 的 `dev198` 默认走独立 Mesh；`dev198-jump` 走 `mini-mesh` 再到执行机有线地址；公网旧入口保留为 `dev198-frp`。
- 现场只读验收：`node ops/check-maintenance-access.mjs --expected-host chuan-HP`。默认只认证 Mesh 及 Mini 有线跳板，不依赖或连接香港 FRP；需要检查旧入口时显式加 `--include-legacy-frp`。SSH 可用与 Bot 健康分别输出，不关闭主机密钥校验，不调用模型或修改远端状态。
- 控制面探测默认每 60 秒一次、连续 3 次失败确认断开、连续 2 次成功确认恢复；分别暴露最新样本、防抖状态、数据新鲜度与首次失败时间。
- 控制面配置：`H_TUNNEL_PROBE_INTERVAL_MS=60000`、`H_TUNNEL_PROBE_FAILS=3`、`H_TUNNEL_PROBE_RECOVERIES=2`、`H_TUNNEL_PROBE_STALE_MS=180000`。配置在构造探针时读取，非法配置报告未知而不启动误配置探测。
- 执行面通知周期为 `TUNNEL_ALERT_INTERVAL_MS=60000`；连续 3 次取不到可靠数据另报“运维监测暂不可用”，不冒充 SSH 已断开或健康。
- 云端探针只验证香港侧反向 SSH 协议握手，不能实时证明管理员 Mesh/跳板登录成功；备用状态明确为未核实，需外部真实登录验收。
- 两端配置 `H_MAINTENANCE_TRANSPORT=mesh` 后，专门的旧 FRP SSH 探针/告警逻辑退役，回读为 `status=retired`、`ok=null`，不会伪报恢复或 Mesh 已健康；不关闭其他平台告警。恢复旧策略改回 `frp` 并走安全部署窗口。
- 去依赖不等于物理关闭共享进程：dev198 的 SSH、语音和 LiveKit 共用 frpc，未开启热重载。本轮保留四项转发及旧端口，禁止为了去掉 SSH 而重启整个 frpc。
- 本轮待发布版本为 `v1.69.2`，租户对话行为契约保持 `2026-10-10.1`；源码更新不代表生产已部署。

## Kimi Code 模型契约

- Native 开放平台 API 与 Kimi Code 订阅不是同一套模型命名：截至 2026-07-28，Native API 文档列出的最新模型是 `kimi-k2.6`；本项目正式订阅通道仍使用 CLI alias `kimi-code/k3`，映射服务端模型 `k3`。
- managed provider 固定为 `https://api.kimi.com/coding/v1`，上下文 `1048576`。
- 模型常量只在 `lib/kimi-model.mjs` 定义；配置生成和 Runner 共用，禁止各写一份字符串。
- Runner 每次显式传 `--model kimi-code/k3`，不依赖 CLI 的历史默认模型。
- 每次 spawn 前先从控制面同步最新 access token；手工冒烟跳过同步时，旧 token 的 `401` 不能证明模型不可用。
- 任务轨迹必须同时记录 `engine=kimi`、`model=kimi-code/k3`、`providerModel=k3`。

Kimi 变更的最小验收链：

```bash
node --test test/kimi-k3.test.mjs test/trace.test.mjs test/omp-engine.test.mjs
curl -fsS http://127.0.0.1:18765/health | jq '.apps'
# 再用目标用户真实凭据经 createKimiRunner 发一个无工具短请求，核对 trace + 飞书送达
```

## 全 Bot 运行机制契约

- owner 与全部登记用户共用 Bridge 的任务分类、队列、后台移交、完成/失败送达、权限恢复、
  TaskSessionLog、记忆触发与错误脱敏机制。
- Grok/Kimi/OMP 只允许在 Runner 内保留协议、模型、凭据刷新与 session 适配差异；Runner
  之后必须回到同一共享链路。
- 禁止根据用户、App、测试账号或 Bot 名称写长期行为补丁。
- 同一私聊的新任务会在容量允许时把当前任务立即转后台并并发执行；达到
  `GROK_MAX_PARALLEL` 后才进入队列。
- `/health` 顶层和每个 App 都暴露 `behaviorContractVersion`；全量一致才算发布完成。
- 每日执行型任务、Base Intake、运维验收等主动任务统一经过公平容量、TaskSessionLog、Delivery Outbox 与飞书 ACK；固定正文的一次性本人提醒不唤起 LLM，使用持久状态、稳定请求 UUID、重试和飞书 `message_id` 闭环。
- 用户对话中的一次性提醒通过租户专属 Unix Socket Tool Gateway 持久化；默认提醒本人，跨用户只允许控制面显式授权的收件人，禁止用 `sleep/nohup` 模拟。
- Base Intake 在成功送达前还会校验验收码、控制面可信运行状态、敏感信息与 lark-cli 调用审计；不合格结果只发失败卡，不回填成功。
- 记忆的生命周期与认知类型是两个独立维度；生命周期映射 ai-memory 原生 tier，扩展元数据按用户私有 sidecar 保存。
- 详细规则与验收门禁见 `docs/all-bot-behavior-contract.md`。
- 基于 Pi 源码对照得到的可靠性路线、收益与不采用项见 `docs/pi-inspired-roadmap.md`。

## Pi 路线可靠性链

- **Delivery Outbox**：最终结果先持久入队，飞书 ACK 后才写任务终态；请求 UUID 稳定复用，重启可补发 pending。
- **Recovery Planner**：聚合 TaskSessionLog、Outbox、follow-up、后台孤儿和 RPC 状态；自动恢复安全的待送达与未开跑 follow-up，已 ACK 计算只标 orphan，不盲目重放副作用。
- **RunnerAdapter + RPC**：三引擎共享 `run/resume/cancel/status` 契约；RPC 具备 request ID、ACK、结果、超时、取消、背压和坏尾恢复。目前 worker 与 Bridge 同进程，独立进程仍是后续项。
- **SQLite + JSONL 回滚镜像**：Node 22+ 默认 SQLite `BEGIN IMMEDIATE`/WAL/FULL；每条事件同时保留 `0600` JSONL 镜像。`H_DURABLE_STORE=jsonl` 可退回旧持久层。
- **加权公平容量**：全 Bot 共享 App → 引擎 → 会话三级公平调度；长任务不会因同一 App 的 FIFO 接单把其他 Bot 永久挡住，health 暴露匿名等待时长与原因。
- **orphan 人工恢复面**：管理台显示用户名、Bot 标签和脱敏短摘要，可先探测，再二次确认重跑、标完成或取消；完整正文、chatId、scope、uid 仍只留执行面，重跑固定走原 Bot、真实 Runner、公平容量与 Delivery Outbox。
- **SQLite 运维闭环**：`feishu-grok-sqlite-maintenance.timer` 每日执行 `integrity_check`、WAL checkpoint、`PRAGMA optimize`、`VACUUM INTO`、恢复副本演练、备份轮换与容量阈值告警；状态和备份均为 `0600`。
- **历史 compaction/fork**：只压缩 Bridge 注入历史，不改 Runner sticky session；checkpoint 可追溯，分叉可归并。
- **Native Kimi shadow**：只在 Kimi 主引擎按稳定采样影子调用，记录匿名指标，不记录 prompt/回答/API Key，不接飞书发送函数。

## P0/P1 能力

- **进程锁**：同 App 禁止双开（`logs/bridge-<appId>.lock`）
- **持久 dedupe**：`workspace/.msg-dedupe.json`
- **per-session 队列**：同会话串行、跨会话并行
- **session key**：`feishu:dm:{ou}:…` / `feishu:group:{chat}:{ou}:…`（兼容旧 map 迁移）
- **群 @**：校验 bot open_id；前缀 `grok:` / `/grok` 仍可强制
- **公司群聊授权**：`company-qnap-lite` 将 Feishu 消息时间、发送者、结构化会话、60 秒成员 Evidence 和 mentions 传给 Company Agent Core；多人艾特只作为语境，不改变请求 Principal 或权限并集。候选版本 `2026-08-12.1` 尚未部署，镜像和健康读回必须绑定独立仓的完整 `H_LITE_SOURCE_COMMIT`。
- **公司 Bot 连续性**：飞书入站与回复采用 SQLite 状态链 `claimed → inbound_persisted → processing → reply_ready → delivered`；只有 `delivered` 才去重。重启后可恢复未处理入站，或只重投已生成但未送达的回复，不重复调用 Agent Core。管理面提供受内部 Token 保护的 `/v1/admin/drain` 与 `/v1/admin/resume`，发布期间可保持飞书订阅接收并持久化新消息，也可在完整回滚前停止订阅。
- **故障边界**：上述能力覆盖优雅发布、容器正常停止和回复发送失败；宿主断电、`SIGKILL` 或数据库损坏后的跨阶段 WorkCase 恢复不在本候选内，继续留给 Goal 8 lease/fencing 与阶段恢复，禁止用简单 TTL 从头重跑冒充恢复。
- **history window**：`workspace/.chat-history/`

```bash
npm test                # P0/P1 + P2 + P3 unit
npm run test:accept     # P0/P1 acceptance
npm run test:accept:p3  # P3 modules + live /health
npm run test:all
node bridge.mjs --check
curl -sS http://127.0.0.1:18765/health | jq .
```

### P2 能力

- **发送限速**：`SEND_MIN_INTERVAL_MS` + 429 感知退避
- **入站 debounce**：连发合并为一条任务（`INBOUND_DEBOUNCE_MS`）
- **`/stop`**：中止当前会话 grok；**`/new`**：换新 session
- **入队提示**：会话忙时回「已入队 #n」
- **进度卡片**：每分钟 wathet 卡片心跳（可 `/stop`）

### P3 能力（1/2/5 已上线；3/4 延后）

- **P3-1 模块再拆**：`bridge.mjs` 组装；业务在 `lib/`（send / card / grok-runner / media / health …）
- **P3-2 Health**：`GET http://127.0.0.1:18765/health` → `ok/connected/uptime/queues/…`（200 / 503）
  - `memory`：记忆生效仪表（2026-09-06）——召回注入 `recall.{inject,none,skip,error,items}`、网关捕获 `capture.{exchanges,written,skipped,fail}`、镜像 `mirror.pushed`、冲突检测 `conflict.{llmCalls,llmOk,llmFail,salvaged,itemsAccepted,itemsRejected}`。全部匿名、重启归零（`startedAt`），判读口径见 `lib/memory-gauge.mjs` 文件头
  - `memoryMirror`：镜像连续失败告警摘要 `{failing,alerting,maxStreak,oldestFailAgeSec}`（≥3 连败推 owner 橙卡，恢复推绿卡）
- **P3-5 媒体入站**：图片/文件下载到 `workspace/.inbound-media/…`，注入 prompt，附件任务走 full 模式
- **延后**：P3-3 Webhook 备选、P3-4 多账号（见记忆归档）

## 归档 → 记忆召回

`archive-to-memory.mjs` 在 hard/soft 轮转与 GC 时自动跑，写入：

| 位置 | 用途 |
|------|------|
| `~/.grok/sessions-archive/INDEX.md` + `index.jsonl` | 总索引 / 结构化 |
| `~/.grok/sessions-archive/<id>/MEMORY-CARD.md` | 单会话卡片（title/topics/path） |
| `~/.grok/memory/MEMORY.md` → `## Archived Sessions` | experimental-memory 全局召回 |
| `~/.grok/memory/workspace-*/sessions/*-archive-*.md` | 项目 session 日志 |
| `workspace/MEMORY.md` + `FEISHU_TASKLOG.md` | 工作区可见 |

手动回填：

```bash
node archive-to-memory.mjs --dir ~/.grok/sessions-archive/<archived-dir> --reason backfill
```

## 飞书侧

附件故障先看[入站排查与真机验收 Skill](ops/skills/feishu-inbound-attachments/SKILL.md)；本次哪些站点已发布、哪些链路真验过，见 [dev198 发布与回退记录](docs/rollbacks/2026-12-03-dev198-inbound-attachments.md)。

**接收附件。** 支持直接发送图片、文件、音频、视频，也支持在一条富文本里附多份文件。相同资源只下载一次；同名的不同文件分别保留。只有整批下载成功才派发任务，租户收到的是自己沙箱可读的路径。每份附件大小受 `MEDIA_MAX_BYTES` 限制（默认 25 MiB）。音视频可作为文件接收，不代表自动转写。文件夹请改发文件或压缩包；不展开合并转发、不下载表情包，也不把云文档链接当附件自动抓取。私聊引用回复灰度仍仅接收文字指令；带附件时请直接发消息，不要引用旧卡。

1. 打开扫码创建的 Bot，发私聊文本
2. 群聊需 @Bot 或前缀 `grok:` / `/grok`
3. 仅白名单 openId（默认扫码授权者）
4. 可发 **图片 / 文件**（私聊直接发；群需 @Bot），附带说明文字更佳

### 飞书开放接口查证与权限闭环

- 管理台左栏常驻[飞书开发文档](https://open.feishu.cn/document/home/index)入口。
- Bot 对接口、字段、scope 或参数不确定时，先用用户身份运行 `lark-cli schema ... --as user` 查官方 schema；无 typed command 再查开发文档对应板块，并用 `lark-cli api ... --as user --dry-run` 核对。
- Kimi/Grok/国产订阅在工具输出中遇到飞书缺权时，网关解析官方 scope/link，主动发送权限申请卡；授权完成后自动续跑原任务，不要求用户重发。
- lark-cli 用户身份 device-flow 约 600 秒，不能在用户离线时提前生成授权链接。延迟补发必须在用户活跃事件发生后现开新流程，避免“卡片已送达、点击时已过期”。
- “某时间后首次对话再执行”是 `notBefore AND nextInbound`，不是纯 cron。现有 F3 调度器只表达时间触发；一次性运维可在 notBefore 到达后挂只读入站监听，首次单聊命中再开授权流。长期应使用声明式 deferred-action 队列，并保持用户标识只在生产实例内。

### L0 全局 Skill 发布

- `workspace/.grok/skills` 和 `workspace/leader/skills` 都是 owner 私有层，不代表用户平台 L0。
- L0 的唯一真源是控制面 `skills.json`；owner Skill 必须通过服务鉴权的 `POST /internal/skills-publish` 发布，固定写入 `platform` 层。
- 发布会经过危险扫描与共享隐私扫描；邮箱、飞书标识符、内部资源、内网地址、个人路径和本地敏感词命中即拒。L2 个人 Skill 不受共享层隐私规则影响。
- 执行面同步前再次扫描；只有控制面记录、`.skills-manifest.json`、`shared/skills/<name>/SKILL.md` 三方 sha256 一致，才允许声称“已同步用户平台”。

```bash
set -a; source .env; set +a
npm run publish:l0 -- \
  --file control-plane/builtin-skills/lark-schedule-collab/SKILL.md \
  --summary "飞书代约协作日程：查人、冲突检查、创建或更新、回读验收"
```

## 安全

- App Secret 只在进程内存
- 日志不含 token
- 默认 `bypassPermissions` 自动批工具——仅内网信任用户使用

## 方案 L 身份通道（2026-07-21）

- **默认管理**：无前缀直接说事
- **产品 / AI**：`产品：…` / `AI：…` 或「换产品身份」「换AI身份」「换技术/工程/研发身份」；粘滞 30 分钟
- **回管理**：「换管理」/「回到管理」/ `管理：…`
- **口语**：`停` · `新话题` · `帮助`
- cwd：管理 `workspace/leader` · 产品 `workspace` · AI 桥接仓根目录
- 配置：`ROLE_DEFAULT` / `ROLE_STICKY_MS` / `GROK_CWD_*`


## Prompt / Skill 自迭代（Hermes 对齐 · 2026-07-21）

三身份（管理 / 产品 / AI）各有 `PROMPT.md`，bridge 自动注入 `--rules`。

```bash
npm run evolve -- --role all          # mine + propose
node scripts/evolve/apply.mjs --file workspace/evolve/proposals/….md --yes
node scripts/evolve/skill-extract.mjs --role pm
```

- 文档：`workspace/evolve/README.md`
- Skill：`prompt-skill-evolve`
- 飞书：`AI：跑一次自迭代`
- 参考：[hermes-agent](https://github.com/NousResearch/hermes-agent) · [hermes-agent-self-evolution](https://github.com/NousResearch/hermes-agent-self-evolution)
