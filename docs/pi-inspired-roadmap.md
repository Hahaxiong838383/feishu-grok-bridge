# Pi 架构借鉴路线图

本文记录 `earendil-works/pi` 源码对 H 平台的可复用启发、已验证经验与后续实施顺序。
它不是替换 Feishu Bridge 的方案；现有多租户隔离、权限申请卡、授权后自动续跑、后台完成卡、
记忆/Profile 与 `short/full` 平台逻辑继续作为产品契约。

多租户隔离的下一阶段不再只围绕 bwrap，而是身份、策略、凭据、网络、资源、数据和分级执行单元
的组合方案；完整提案、验收门与回滚边界见
`docs/architecture/2026-07-30-multi-tenant-isolation-evolution.md`。

## 已落地基线

- TaskSessionLog v1：每用户私有 append-only 事件日志，记录任务接收、后台移交、送达开始/
  ACK、完成/失败/取消；敏感正文、Token、授权链接与用户标识不进入通用日志或文档。
- per-file mutation queue：同一 canonical file 的 read-modify-write 串行，不同文件保持并发；
  临时文件加同目录 rename，失败不污染后续队列。
- 全 Bot 统一契约：owner 与登记用户共享任务分类、队列、后台移交、送达、权限恢复、日志、
  记忆与错误脱敏；差异仅限凭据、沙箱、隐私和 Runner 协议适配。
- 同会话有限并发：私聊有新任务且真实容量未满时，旧任务转后台并释放会话链，但旧 Runner
  直到真实结束前仍占并发名额。
- Delivery Outbox：结果先 durable enqueue，再发送；飞书 ACK 后才写 terminal event；稳定
  request UUID 支持幂等补发。
- Recovery Planner：聚合 TaskSessionLog、Outbox、follow-up、后台孤儿与 RPC；安全恢复待送达和
  未开跑 follow-up；ACK 已落盘但 terminal event 缺失时只补记终态，不重发消息或外部副作用。
  已 ACK 的计算仍只标 orphan，禁止盲目重放外部副作用。
- RunnerAdapter + durable RPC：三引擎共享 run/resume/cancel/status；请求、ACK、结果、错误和取消
  落盘，具备背压、超时、坏尾恢复与重启 orphan 检测。
- 独立 Runner worker：真实 Runner、凭据同步、sticky map、子进程与取消域迁入独立
  `feishu-grok-runner-worker.service`；Bridge 只保留 WS、任务编排、耐久日志与送达。Unix
  socket 使用 `0700` 目录与 `0600` 文件；心跳、租约进入匿名 health。worker ACK 后掉线
  保留 RPC orphan，不写失败终态，也不自动重放外部副作用。
- SQLite：TaskSessionLog、Outbox、follow-up、RPC 共用事务库，同时保留 `0600` JSONL 回滚镜像；
  `H_DURABLE_STORE=jsonl` 可回退。
- Session compaction/fork：Bridge 历史可生成 checkpoint、分叉和归并，不修改 Runner sticky session。
- Native Kimi shadow：默认关闭，只记录匿名延迟/Token/字符数/相似度，不保存输入输出，不重复送达。
- 统一主动任务入口：定时任务、Base Intake 与受保护真机验收不再绕过公平容量、TaskSessionLog、Outbox 和飞书 ACK。
- 受保护公平验收：dev198 本机 0600 请求/结果文件触发双测试 Bot 多探针，不开放公网，不落 prompt、open_id 或回复正文。

## 经验与踩坑

1. **会话队列不是算力队列**：`sessionQueue` 只保证同会话顺序，必须结合真实运行数、子进程与
   live session 判断是否真的满载。
2. **转后台不是完成**：后台移交只能释放交互链，不能提前释放真实 work lease，也不能提前写
   `task_completed`。
3. **Runner session 不可并发 resume**：sticky session 在用时，新任务必须 mint 新 session，
   否则会出现冲突、假失败或串话。
4. **日志不是恢复机制**：只有事件记录没有 reducer、outbox 与 replay，重启后仍无法自动补发。
5. **送达 ACK 才是用户闭环**：Runner 成功不代表用户收到；必须按
   `Runner success -> durable enqueue -> send -> ack -> task_completed` 排序。
6. **单进程队列不是分布式锁**：Promise queue 只能保护单进程，多实例前必须升级 SQLite 事务
   或跨进程锁。
7. **owner 零影响不能产生双轨**：保护 owner 的凭据和隐私边界，不等于保留一套旧的用户可见
   机制。
8. **真实时间顺序不可由单测替代**：并发验收必须用一慢一快任务确认后发任务先启动/先送达，
   且两张最终卡都可见。
9. **远程非交互 PATH 会影响子进程**：测试前显式加入 Node 路径；父命令使用绝对路径并不保证
   `/usr/bin/env node` 子进程可启动。
10. **第三方实验能力不能直接进生产**：Pi Durable Harness 的关键队列仍含进程内状态，必须
    先抽象和补齐恢复语义，再逐步借鉴。

## 已完成路线项

| 原优先级 | 已完成 | 已获得价值 | 当前边界 |
|---|---|---|---|
| P1 | Delivery Outbox v1 | 完成结果不再依赖单次网络发送；支持 ACK 审计、重启补发和幂等请求 | 已通过进程断点 chaos、生产重启补发与飞书稳定 UUID 真机验收；真实 429 注入仍不主动污染生产 |
| P1 | Task reducer + Recovery Planner | 从“有日志”升级为“知道该补发、等待授权或标孤儿” | 计算恢复仍保守，不自动重放已 ACK Runner |
| P1 | RunnerAdapter contract | Grok/Kimi/OMP 生命周期差异收敛到适配层 | 已迁入独立 worker，Bridge 仅保留远端代理 |
| P2 | Durable steer/follow-up | 新任务、继续和改方向可去重并在开跑前崩溃后恢复 | 已 applied 的项只标 orphan |
| P2 | Durable Runner RPC | 有 request ID、ACK、结果、错误、取消、超时、背压和 orphan 检测 | ACK 后 worker 掉线保留 orphan，不自动重放 |
| P1 | 独立 Runner worker | Runner 卡死、泄漏、重启和升级不再拖死 Bridge | 本地进程 kill/restart、心跳、租约、回调、远端 child 取消与自动重注册已覆盖；生产验收见发布证据 |
| P2 | SQLite 事务存储 | 单机多进程写入有事务真源，JSONL 保留回滚通道 | 不代表跨主机数据库 |
| P1 | 加权公平容量 | App、引擎、会话按归一化服务量选下一个等待者；容量释放显式唤醒 | 单机全局容量；权重来自环境变量，管理台只见匿名聚合 |
| P1 | orphan 人工恢复面 | 已 applied / RPC ACK 的任务可探测、确认重跑、标完成或取消 | 重跑必须二次确认；原 Bot + 真实 Runner + 新 session + Outbox；管理台只接触用户名、Bot 标签和脱敏短摘要，不接触完整正文/chatId/scope/uid |
| P1 | SQLite 运维闭环 | 每日完整性检查、在线压缩备份、恢复演练、轮换与容量告警 | `0600` 状态进入 health 与管理台；多主机仍需外部事务层 |
| P3 | Session compaction/fork | 降低 Bridge 历史体积，支持并行探索与可追溯归并 | 摘要当前为确定性提取，不是 AI 语义摘要 |
| P3 | Native Kimi shadow | 可无用户影响收集替换决策指标 | 默认关闭，尚无灰度看板和阈值闸门 |

## 后续 TODO 与预期价值

| 优先级 | TODO | 预期收益 / 价值 | 完成判据 |
|---|---|---|---|
| P0 | 多 App 公平顺序主动验收 | **已完成**：当前生产版本双测试 Bot 8 个真实长任务在全局容量 3 下形成 5 个等待者，持续交替获批并全部主动送达 | 8/8 具备 `task_accepted → delivery_started → delivery_acked → task_completed`；均取得唯一飞书消息 ID；验收前后 orphan 指标增量为 0 |
| P0 | Outbox/Recovery chaos 验收 | 已完成：证明崩溃、429、断网、坏尾、磁盘异常下不会丢结果或重复副作用 | 进程断点、退避、稳定 UUID、terminal gap 补记、RPC orphan 与生产两次重启均通过 |
| P1 | 独立 Runner worker 进程 | 已完成：隔离 Runner 卡死、内存泄漏和升级风险；Bridge 可持续收消息与发状态 | Bridge/worker 独立 systemd 单元；心跳、租约、远端 child 取消、worker kill/restart 与自动重注册通过 |
| P2 | 跨主机事务层 | 为多 Bridge/多 worker 水平扩展提供一致 lease 与去重 | PostgreSQL/等价事务库；租约续期、主备切换、跨节点幂等测试通过 |
| P2 | AI 语义 compaction + 管理台 fork/merge | 更低 token 成本、更好的长期上下文与可视化探索 | 摘要可追溯到原 turn；人工可审阅/编辑；fork 归并不污染父会话 |
| P2 | Native Kimi 影子看板与灰度闸门 | 用真实成功率、延迟、工具兼容和成本决定是否替换 Runner | 指标匿名聚合；阈值自动停影子；小流量灰度可一键回退 |

## 多租户隔离新增路线（2026-07-30）

| 优先级 | TODO | 预期收益 / 价值 | 完成判据 |
|---|---|---|---|
| P0 | 签名 tenantContext 全链贯穿 | 防止 appId/uid/scope 由各模块自行拼装造成串租 | Bridge→Worker RPC→Tool/Memory→Outbox/TaskSessionLog 全部验证签名、过期和绑定关系；篡改 fail closed |
| P0 | Mandatory Action Gateway + RuleManifest 合规闭环 + 短期凭据 | Agent 的计划、动作、验证、送达和完成状态必须遵守统一规则；未满足规则就重新规划或进入 `blocked_by_rule`，不能形成伪成功 | B0 已完成：Mini 原生六服务、签名 Token、owner/租户一致性、fake tools、SQLite 审计、故障恢复和 13 项对抗测试通过；当前 `canaryPercent=0`，待 B1 脱敏影子流量、真实 Bot 与 Linux Tenant Cell |
| P0 | netns + systemd Slice/cgroup | 封锁宿主机 loopback并消除吵闹邻居 | 两租户资源竞争时互不拖垮；Tenant Cell 无法访问 Bridge/Worker/控制面本地端口 |
| P1 | Rootless Tenant Cell + gVisor 风险档 | 将共享 Worker 的运行环境和故障域下沉到租户级 | Cell 可独立启停、升级、回滚；HOME/session 保持；高风险 Skill 进入 gVisor；主动完成卡链不变 |
| P2 | PostgreSQL RLS / Tenant DB | 多 Bridge/多节点前建立数据库强制隔离和跨节点事务 | tenant_id+RLS 负向测试、跨节点 lease、Outbox/dedupe/终态同事务；企业租户可独立 Schema/DB |
| P3 | microVM + Wasm Skill | 支撑用户代码、私有 Connector 和高合规租户 | 预热 microVM 延迟可接受；Wasm capability 显式声明；不同执行档可按策略路由并一键回退 |

## 推荐顺序

川哥于 2026-08-03 拍板的当前施工顺序：

1. 系统架构 Tab 二阶段：代码/路由/服务未登记漂移门、架构历史 Diff 和异常主动告警。
2. H-0069：用户后台新建记忆入口。
3. H-0050：Owner 自进化能力全租户化，继续保留人在回路确认边界。
4. Mini B2：Linux 物理隔离和 dev198 A/B 对等验收。
5. 签名 tenantContext 与 Mandatory Action Gateway 真实工具链接线。
6. 跨主机事务层。
7. AI 语义 compaction/fork UI。
8. Native Kimi 影子看板与灰度闸门；Kimi 无可用订阅时继续挂起，不借用其他用户订阅。

并行评估项：租户 HTTP 型 ai-memory hooks 基建。顺序为 hooks 配置下发 → observations
修复 → 全租户真机验证 → `SCOPE_BLOCK` 退役；评估阶段不改变生产默认路径。

多 App 公平验收已经证明单站容量竞争下双方都能获批、完成并主动送达。下一阶段先让架构真值
可持续自校验，再完成物理隔离与强制动作门，随后补跨主机事务和长期上下文能力。

## 明确不采用

- 不直接部署 experimental `pi-server`。
- 不用 Pi project trust 替代现有 bwrap 多租户隔离。
- 不直接替换飞书 Bridge、权限卡、后台完成卡、记忆/Profile 或任务分类逻辑。
- 不直接复用第三方公共 OAuth client identity 作为长期生产身份。
