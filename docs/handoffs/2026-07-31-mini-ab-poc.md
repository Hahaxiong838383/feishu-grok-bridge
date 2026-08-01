# H 平台 Mini 多租户 A/B POC 交接

> 日期：2026-07-31
> 分支：`codex/h-mini-ab-poc`
> 两端当前部署提交：`ba93c25caf014f8824a9de7d1931b306683ff119`
> （P0 验收在 `fe5bd8f` 上完成，见下文；21:39—21:45 CST 两端已升级到 `ba93c25`，
> 增量仅为发卡请求落盘 + 本交接文档，见「后续增量部署」一节）
> 状态：B0 原生 POC、B1 AI 专家真 Bot 灰度和 B3 长任务完成卡均已通过；dev198 已升级到同一提交和行为契约，双站最终审计完成。

## 目标与边界

B 组验证“多租户隔离基础上，每个租户 Bot 与 owner Bot 共用同一用户可见行为契约”。
owner 与租户使用相同的：

- `BOT_BEHAVIOR_CONTRACT_VERSION`
- RuleManifest 与 `ownerParityHash`
- Plan / Action / Verification / Completion Gate
- 权限恢复、写后回读、输出脱敏、审计和 ACK 完成条件

允许差异仅保留在凭据来源、文件系统隔离实现和身份数据。当前阶段使用 fake tools，不连接生产飞书
长连接，不读取生产 `.env`、账号库或 refresh token。

## 部署状态

Mini 路径：`~/local/h-platform-mini-ab`

LaunchAgent：`com.hplatform.mini-ab`

| 服务 | 监听 |
|---|---|
| Router | `127.0.0.1:18110` |
| Policy | `127.0.0.1:18111` |
| Gateway | `127.0.0.1:18112` |
| Audit | `127.0.0.1:18113` |
| Fake Tools | `127.0.0.1:18114` |
| Metrics | `127.0.0.1:18115` |

当前 `H_AB_CANARY_PERCENT=0`。所有服务只绑定 loopback，运行态和签名私钥为 `0700/0600`。

## 验收证据

- 聚焦测试：13/13 通过。
- 原仓全量 `npm test` 通过，既有 Bridge 测试未回归。
- Mini `status.mjs`：六服务 `allHealthy=true`。
- Mini `acceptance.mjs`：owner/租户完成、行为哈希一致、写后回读、幂等、权限卡动作、计划拒绝、
  `blocked_by_rule` 全部通过。
- 杀死 Gateway 子进程后，Supervisor 退出并由 LaunchAgent 重建；六服务恢复健康。
- 重启后 SQLite 审计事件和 fake tool 幂等状态保留。
- 六个服务总 RSS 约 397MB；验收完成后无活跃 Cell。
- dev198 Bridge/Runner Worker 未重启，生产 health 正常，Delivery Outbox pending 为 0。

## 首次部署踩坑

Mini 的 Node `v22.12.0` 默认不能直接加载 `node:sqlite`，必须带 `--experimental-sqlite`。安装脚本现已：

1. 先探测原生 `node:sqlite`；
2. 失败后探测 `--experimental-sqlite`；
3. 将必要参数写入 LaunchAgent；
4. Supervisor 通过 `process.execArgv` 传给全部子服务。

禁止假设“Node 22 必然默认启用 SQLite”；部署必须以运行时探测结果为准。

## B1 真 Bot 灰度（本分支实现）

- A/B 单位是 Bot/App，不是单条消息；同一 App 任意时刻只能有一个执行站点持有长连接。
- owner 固定 `dev198`，不参加跨站点租约；第一只 B 组只迁川哥自己的“AI 专家”测试 Bot。
- 控制面保存 `executionSite`，Bridge 按站点筛选用户 App；用户 App 建 WS 前必须取得短租约，续租
  丢失立即关闭 WS。
- 租约写入复用 per-file mutation queue，两个站点并发 claim 只能一个成功。
- Mini 可先用 `bootstrap-execution-site.mjs --uid <target>` 预取加密凭据和目录；预取保持原
  `executionSite`，因此不会提前启动 WS。
- `H_USER_SANDBOX_MODE=native` 只用于川哥自有测试 Bot，验证行为、路由、Runner、权限卡、长任务
  和送达链；不作为物理多租户隔离证据。
- Mini 真 Bot 使用独立目录 `~/local/h-platform-mini-bot`、独立 SQLite/Outbox/Runner socket/健康
  端口和两个 LaunchAgent；不读取 Mini 上其他项目运行态。

## 切换顺序

1. 控制面先部署 placement API，现有用户缺省仍为 `dev198`。
2. dev198 部署站点筛选和租约代码，配置 `H_EXECUTION_SITE=dev198`；确认 owner 与全部现有 Bot
   仍在线。
3. Mini 安装 Grok、依赖和独立 `0600 .env`，只预取目标测试 Bot，不启动 Bridge。
4. 确认目标 Bot 没有 active/waiting/Runner/Outbox 后，把其 `executionSite` 原子改为 `mini`。
5. dev198 热加载停掉该 App并释放租约；Mini 启动后独占租约并建立 WS。
6. 真实验收必须由“AI 专家”Bot主动给川哥发送短问、权限卡、长任务、并发和完成卡结果。
7. 观察期内失败则先把 placement 改回 `dev198`；Mini 失租自动断开，再停止 Mini LaunchAgent。

## 2026-07-31 AI 专家真 Bot 验收

- 迁移对象仅 `AI 专家`（`cli_a9768bea2cbc5bcb` / `u-aca292be3f`）；owner 未迁移。
- dev198 实况：owner + 8 个用户 Bot，`9/9` 长连接在线；AI 专家被站点过滤，不在 dev198 启动。
- Mini 实况：只有 AI 专家一个 App 在线，控制面唯一租约为 `site=mini`、`instanceId=mini-primary`。
- Mini 直连 `api.x.ai:443` 超时；本机 Xray `127.0.0.1:10808` 可通。已为 `domain:x.ai` 增加
  专用 `H-xAI-DMIT` 出口，并给 Mini Bridge/Runner 的 `.env` 注入 socks5h proxy；Xray 日志确认
  `api.x.ai` 实际走该 detour。
- 真实 Grok 短探针 2/2 完成，均由 AI 专家主动发给川哥并取得飞书 message_id。
- 三路并发验收完成：短任务、飞书 user 权限通讯录查询、`sleep 125` 长任务全部成功；等待均为
  `0-1ms`，证明同一 Bot 可并发执行。
- 长任务 TaskSessionLog：`durationMs=134742`、`background=true`、`delivery_acked` 后才写
  `task_completed`；完成消息 `om_x100b69f49c695484b36eb5c068aa14d`。
- 通讯录完成消息：`om_x100b69f482b1f4a4b243b5dad157ee0`；短任务完成消息：
  `om_x100b69f484758c80b393e1f81ed8ab6`。Mini Delivery Outbox pending 为 `0`。
- 修复 LaunchAgent 重装竞态：`bootout` 后等待 job 真正卸载，并对 `bootstrap` 做有限重试；否则
  launchd 偶发返回 `Bootstrap failed: 5: Input/output error`，会造成两个服务均未重新挂载。
- 修复租约健康读数只停在首次 claim 的问题；每次 renew 现在同步更新
  `placementLeaseExpiresAt`，避免把健康页的旧过期时间误判为租约已失效。
- `test/app-registry.test.mjs` 的 ctx 键集合已加入 `executionSite`，聚焦用例 30 项通过。

### B3 长任务最终验收（2026-07-31 20:54—21:06 CST）

- 真实飞书入站：`acceptedAt=2026-07-31T12:54:47.567Z`。
- 满 120 秒后转后台：`backgroundYieldedAt=2026-07-31T12:56:47.584Z`，
  `elapsedMs=120006`。
- 后台任务完成：`completedAt=2026-07-31T12:57:14.522Z`，总耗时 `durationMs=146010`。
- `scripts/verify-b3-long-task.mjs` 十项检查全部通过：真实入站、120 秒阈值、后台完成、
  新完成消息、飞书 ACK、Outbox ACK、messageId 一致、无待补发、事件顺序正确、单一终态。
- 用户截图确认会话顺序正确：旧处理卡更新为“结果见下方新消息”指引；后台移交卡保留；
  会话底部新增唯一结果完成卡。不是只更新旧卡，也没有重复结果卡。
- 完成卡操作按钮保持水平排列。B3 正式通过。

### 双站与控制面最终审计（2026-07-31 21:13—21:20 CST）

- Mini：`fe5bd8f`、行为契约 `2026-07-31.4`、AI 专家 1/1 connected、Outbox 0、
  active/waiting/live 均为 0、`lastError=null`。
- dev198 已从 `08074df` fast-forward 到 `fe5bd8f`，Bridge + Runner Worker 双重重启；约 60 秒内
  恢复 owner + 9 个用户 Bot 共 10/10 connected。行为契约为 `2026-07-31.4`，Outbox 0，
  active/waiting/live/Runner children 均为 0，App 错误 0。
- 控制面：10 个 active 用户 App 全部存在有效短租约；9 个租约为 `dev198-primary`、1 个为
  `mini-primary`；每条 assignment 与 lease site 一致，不存在双站租约。
- 两端均运行 `fe5bd8f`；dev198 因保留既有 88 项合法运行态/运维脏文件，部署元数据如实标记
  `+dirty`，但本次 26 个目标文件脏项为 0。Mini 保持 `dirty=false`。
- 双站 App ID 交集为 0；owner 只在 dev198，Mini 只有 AI 专家一个用户 App；全 11 个在线 Bot
  的行为契约唯一值为 `2026-07-31.4`。
- 控制面 10 个 active 用户 App 全部有有效且匹配 assignment 的唯一租约：9 个
  `dev198-primary`、1 个 `mini-primary`。
- 重启后由 dev198 产品专家 Bot 并发执行两条真实主动验收；两条均 `waitedMs=0`、取得飞书
  messageId，request `dev198-fe5bd8f-ms8yyp5z` 状态为 `completed`。这证明真实 Runner、并发、
  Delivery Outbox 和飞书 ACK 链路可用，不只是健康页变绿。
- 升级后的 Bridge/Runner systemd 服务均为 active，自动重启次数 0；本次窗口的 fatal、
  uncaught、SyntaxError、EADDRINUSE 和 `app_secret` 日志标记均为 0。
- 本地全量 `npm test` 与 `npm run test:mini-ab`（24/24）重新通过。
- 21:22 CST 再次在 Mini 运行 `poc/mini-ab/status.mjs`：Router、Policy、Gateway、Audit、
  Fake Tools、Metrics 六服务 `allHealthy=true`，无活跃 Cell；随后运行 `acceptance.mjs`，
  owner/租户完成与行为一致、写后回读、重复动作幂等、权限卡、坏计划拒绝和多次违规阻塞
  十项检查全部通过。
- dev198 部署根外回滚点：
  `/home/chuan/.h-rollbacks/feishu-grok-bridge/20260731-211327-pre-fe5bd8f`，归档校验通过。

### 后续增量部署 `fe5bd8f` → `ba93c25`（2026-07-31 21:39—21:45 CST，cc 执行）

上文 P0 全部验收在 `fe5bd8f` 上完成，结论不受本次影响。之后两端升级到 `ba93c25`，
增量只有两条 commit：

| commit | 内容 |
|---|---|
| `cc3c531` | 发卡请求落盘 `domains/scopes/mode`（`lib/lark-auth-broker.mjs` +17 行，测试 +73 行） |
| `ba93c25` | 本交接文档与回退文档（无运行时影响） |

**动因**：18:0x 排查某租户 calendar 授权死循环时，平台侧完全答不出「这张卡到底申请了
什么权限」—— bridge 日志只有 `lark-audit calls=N writes=N`，控制面 `auth-status` 也没有
飞书 scope 字段，根因只能停在两个候选之间无法定案。日志记在 `broker.start()` 唯一入口，
三个调用点（异常分类 / proactive / 任务路径）自动全覆盖；`mode=recommend` 表示清洗结果
为空、退回飞书推荐集合，正是「scope 丢了」的直接判据。只记白名单字段，
`flow.url` / `deviceCode` 绝不进日志，测试钉死。

**部署前安全核对**：`fe5bd8f..ba93c25` 改动 4 个文件，与 dev198 的 13 项本地修改
**零交集**（`comm` 比对）；dev198 的 `lib/lark-auth-broker.mjs` md5 `e9c422a1` 与
`fe5bd8f` 版一致，证明部署前代码未被本地改动，可安全快进。

**dev198**：`git merge --ff-only` 到 `ba93c25`，Bridge + Runner Worker 双重启。
owner 的 13 个 tracked 活文件部署前后均为 13 项、一项未动。恢复后 10/10 connected、
`lastError=0`、有效租约 9、Outbox 0、行为契约 `2026-07-31.4`。
⚠️ `.deploy-meta.json` 是未跟踪文件，**git 快进不会更新它** —— 快进后一度出现
「代码已是 `ba93c25`、元数据仍写 `fe5bd8f`」的脱节，已重写元数据并单独重启 Bridge
（Runner 不读元数据）修正。dev198 仍如实标 `dirty=true`：13 项 tracked 修改虽全在
`workspace/`（owner 活文件，设计上就会变），但确实在 git 里，按「分不清就留 +dirty」
不报干净。

**Mini**：非 Git 部署，走公网 `mini-pub`（FRP）。逐文件对撞定位差异恰为上述 4 个文件，
严格**先拷文件再 `launchctl kickstart -k`**（KeepAlive=true 会在 kill 后 4 秒用旧代码
抢跑），顺序 Runner → 等 socket（2s）→ Bridge。部署后对撞 **378 一致 / 0 不一致 /
0 缺失**，`fileCount=519` 闭合（378 tracked + 141 额外），`dirty=false`。
回滚点 `~/local/h-mini-rollback-20260731-214448-pre-ba93c25`，**放在部署根之外**——
放在根下会被 manifest 扫进去，令 `fileCount` 漂移并逐次累积。

**终态**：dev198 `ba93c25caf01+dirty` 10/10、Mini `ba93c25caf01` 1/1，双站 App 交集 0，
两端 Outbox 0、`lastError=0`、行为契约统一 `2026-07-31.4`。控制面未做任何改动。

发卡日志目前 grep 计数为 0 属正常 —— 需等下次真实触发缺权才会产生记录。

## 当前已知边界

- Mini 仍为 macOS `native` POC，只验证路由、行为、权限、并发、长任务与主动送达，不提供 Linux
  bwrap/gVisor 的物理隔离证据。
- Mini 暂时设置 `H_USER_MEMORY=0`；Grok 原生记忆仍可用，但独立 ai-memory 服务尚未原生化，
  因此不能宣称 owner 的完整记忆侧 parity 已完成。
- `help` Skill 已改为可移植的 L0 patch，不再携带个人绝对路径；同步仍必须保持路径与凭据脱敏。
- Mini 访问 GitHub 的下载/查询必须经本机 Xray loopback；统一使用
  `scripts/mini-github-fetch.sh`，默认 `socks5h://127.0.0.1:10808`。代理不可用时 fail closed，
  禁止直连、禁止静默回退。离线部署只接受已校验的 release 包。
- Mini 的 Git 操作统一使用 `scripts/mini-github-git.sh`；首次部署或代理规则变更后执行
  `scripts/configure-mini-github-proxy.sh`，将 GitHub 官方域名的 Git 全局配置锁到本机 Xray。
  禁止命令行覆盖 `http.proxy`，禁止临时清空代理后直连 GitHub。

## 原 B1 Shadow 建议

1. 定义脱敏 Shadow Intent 协议，不含正文、用户标识和凭据。
2. 在 dev198 增加默认关闭的 shadow sink，仅镜像结构化意图，A 组仍是唯一执行和送达方。
3. Mini 记录 A/B PolicyDecision、规则纠正、Gateway 延迟和差异原因。
4. 影子运行至少 48 小时；不合规逃逸、跨租户和伪成功必须为 0。
5. Shadow 可继续作为后续差异分析，但不替代真实测试 Bot 的端到端送达验收。
6. Linux netns/cgroup/gVisor 另立 B2 阶段；Mini 原生 POC 不能替代物理隔离证明。
