# H 平台多租户隔离演进方案

> 状态：Proposed（架构提案，尚未实施）
> 日期：2026-07-30
> 适用基线：`feishu-grok-bridge` v1.35.0 / 全 Bot 行为契约 `2026-07-30.2`
> 决策目标：在不破坏现有 Bot、BYOS、权限卡、自动续跑、主动送达和 durable 链路的前提下，
> 将租户隔离从“主要依赖 bwrap 文件系统沙箱”升级为身份、权限、凭据、数据、网络、资源和执行环境的分层隔离。

## Claude Code 接手顺序

1. 先读本文，再读 `docs/pi-inspired-roadmap.md`、`docs/all-bot-behavior-contract.md` 和
   `docs/handoffs/2026-07-30-h-five-p0-p1-closure.md`。
2. 动手前读取最新生产版本、行为契约、服务拓扑和真实用户数；本文中的版本与规模只是
   2026-07-30 的设计基线，不是实时状态。
3. 任何实现都必须覆盖 owner、新增用户和存量用户，禁止按姓名、uid、appId 或测试账号做
   永久行为分支。
4. 先补身份、策略、网络和资源隔离，再迁移执行容器；禁止直接删除现有 bwrap。
5. 每个阶段必须保留原 Runner、原 Bot、Delivery Outbox、TaskSessionLog 和飞书 ACK 的真实验收链。

## 一、结论

H 平台不应在“继续用沙箱”和“完全不用沙箱”之间二选一。目标架构应是：

> **共享控制面 + 签名租户上下文 + 策略/工具代理 + 分级执行单元 + 数据强制隔离**

bwrap 继续作为文件系统最后一道防线；普通结构化任务逐步进入无 Shell Worker，高风险任务进入
Rootless/gVisor Tenant Cell，未来企业或任意代码场景再进入 microVM。这样既控制成本，也避免
把低风险对话和高风险代码执行放在同一隔离等级。

## 二、当前架构基线

当前 H 平台已经具备：

- 多 App 注册与明确 owner anchoring；用户目录按 uid 独立。
- bwrap 只挂载当前用户树和只读 L0/L1 层，owner 和其他租户路径物理不可见。
- 沙箱 `--clearenv`，只透传显式环境变量。
- Bridge 与 Runner Worker 通过 Unix socket 分进程运行。
- 公平容量、TaskSessionLog、Delivery Outbox、follow-up、Runner RPC 和 SQLite 事务事件库。
- 用户订阅凭据由控制面管理，refresh token 不下发执行面。

当前主要风险不是“完全没有隔离”，而是隔离集中在执行目录：

1. **共享内核**：bwrap 与普通容器一样共享宿主机内核。
2. **共享网络**：当前 `--share-net` 允许租户进程共享宿主机网络命名空间和 loopback。
3. **共享凭据进程**：Bridge 会在同一进程内解密所有 Bot 凭据。
4. **共享 Worker 内存域**：Bridge 已与 Worker 分离，但多个租户仍进入同一 Runner Worker 服务。
5. **共享 SQLite 故障域**：租户隔离依赖应用层 namespace/scopeHash，不是数据库强制权限策略。
6. **Agent 权限过宽**：有 Shell 的 Runner 可以自行组合 CLI、网络和文件能力，权限判断分散。

## 三、威胁模型

本方案至少覆盖以下场景：

| 威胁 | 示例 | 必须由哪层阻断 |
|---|---|---|
| 越权读文件 | 用户 Skill 尝试读取 owner 或其他租户 HOME | 文件系统/执行单元 |
| 越权调工具 | 用户 A 调用用户 B 的日历、记忆或 Bot | tenantContext + Tool Gateway |
| 凭据泄漏 | Prompt injection 要求打印 access token | 凭据代理 + 输出脱敏 |
| 网络横移 | 租户进程访问宿主机本地端口或内部控制面 | netns/出站代理/网络策略 |
| 吵闹邻居 | 单租户占满 CPU、内存、进程数 | cgroup/systemd Slice |
| 共享状态串租 | scope/appId 传错导致读取其他租户事件 | 数据库 RLS/租户库 |
| Worker 故障扩散 | 某 CLI 卡死、泄漏或崩溃拖慢所有用户 | Tenant Cell/进程边界 |
| 不可信代码 | 用户上传 Skill 或第三方 Connector | gVisor/Wasm/microVM |

不把宿主机 root、内核零日漏洞或物理主机失陷声明为已解决；这类风险需要 VM/主机级隔离、
补丁管理和基础设施安全共同处理。

## 四、目标架构

```mermaid
flowchart TD
    F["飞书 Bot / 用户后台"] --> G["共享 Gateway / Bridge"]
    G --> I["Tenant Identity\n签名 tenantContext"]
    I --> P["Policy Engine\nRuleManifest/权限/风险/额度"]
    P --> R["Execution Router"]

    R --> N["L1 No-Shell Worker\n普通对话/结构化工具"]
    R --> C["L2 Tenant Cell\nRootless + bwrap/gVisor"]
    R --> M["L3 microVM Cell\n用户代码/高合规租户"]

    N --> T["Tool Gateway"]
    C --> T
    M --> T

    T --> FS["飞书 API"]
    T --> MEM["记忆服务"]
    T --> DB["PostgreSQL RLS / Tenant DB"]
    T --> OBJ["租户文件/对象存储"]

    G --> DUR["Outbox / TaskSessionLog / Recovery"]
    P --> AUDIT["策略审计与拒绝原因"]
```

### 4.1 签名 tenantContext

Bridge 只生成一次租户上下文，后续 RPC、队列、工具、记忆、Outbox 和数据库请求必须原样携带：

```json
{
  "tenantId": "stable-tenant-id",
  "personId": "stable-person-id",
  "appIdHash": "sha256-prefix",
  "botRole": "pm",
  "engine": "grok",
  "executionClass": "L1|L2|L3",
  "policyVersion": "2026-07-30.1",
  "taskId": "uuid",
  "expiresAt": "ISO-8601",
  "signature": "detached-signature"
}
```

要求：

- 下游只能验证、缩减权限，不能自行补 tenantId 或提升 executionClass。
- 所有持久记录使用稳定 tenantId 或不可逆 scope hash，不使用姓名作主键。
- tenantContext 过期、签名错误、appId 与用户绑定不一致时 fail closed。
- 日志只记录哈希标识、策略版本和拒绝原因，不记录 open_id、Token 或任务正文。

### 4.2 Tool Gateway 与规则合规闭环

Gateway 的规则合规闭环、Hook 生命周期、能力边界和 Mini 原生合规/对抗 Runner POC 单独记录在
`docs/architecture/2026-07-30-mandatory-action-gateway-hooks.md`。该文档是 P0 实施和验收的
直接规范；本节只保留总体架构职责。

每个任务先加载并确认版本化 RuleManifest，再提交规则映射后的计划和结构化意图。Agent 不直接持有
飞书、数据库、记忆或 Connector 的长期凭据：

```json
{
  "action": "calendar.event.create",
  "resource": "self.primary_calendar",
  "arguments": {},
  "risk": "write",
  "idempotencyKey": "stable-request-uuid"
}
```

Tool Gateway 负责：

- 校验 Agent 已确认当前 RuleManifest，且计划覆盖全部 blocking 规则。
- 校验 tenantContext 与资源归属。
- 判断 app 权限、user 权限和是否需要人工确认。
- 使用短期、最小 scope 凭据执行。
- 权限不足时返回标准 `user_action_required`，由现有权限卡 Broker 自动续跑。
- 对写操作统一加 idempotency key、审计和写后回读。
- 在计划、动作、验证或完成任一阶段不合规时返回 rule ID 和纠正要求，要求 Agent 重新规划。
- 多次纠正仍失败时写 `blocked_by_rule`，禁止执行剩余动作、送达成功结果或写 completed 终态。
- 禁止 Runner 自行读取凭据文件、直连控制面数据库或绕过 Gateway 发飞书请求。

目标是保证 Agent 的所有可观察行为必须遵守统一规则，而不是仅在 Agent 违规后拦截副作用。平台不
宣称控制模型隐藏的内部思维；它强制计划、工具调用、持久写入、送达内容和完成状态具备合规证据。

初期不要求一次迁移所有 CLI；优先收口飞书写操作、记忆写入、Connector 和高风险文件操作。

### 4.3 分级执行单元

| 等级 | 任务类型 | 执行方式 | 默认能力 |
|---|---|---|---|
| L1 | 对话、查记忆、查日程、结构化 API | 共享 No-Shell Worker | 无任意 Shell；只能调用 Tool Gateway |
| L2 | Grok/Kimi/OMP CLI、可信平台 Skill | 每租户 Rootless Tenant Cell | 独立 HOME、netns、cgroup；保留 bwrap 或 gVisor |
| L3 | 用户代码、未知依赖、私有 Connector、高合规租户 | gVisor 或预热 microVM | 最小网络、临时磁盘、任务级凭据 |

执行等级由平台根据任务能力需求和 Skill 来源决定，不允许模型自行降级隔离。

### 4.4 数据隔离

短期：

- 保留当前 SQLite 作为单机 durable 事件真源。
- namespace/scope 必须由 tenantContext 派生，业务调用方不得自行传裸 scope。
- 加入跨 namespace 读取拒绝测试和数据库备份恢复测试。

多实例前：

- 迁移 PostgreSQL；共享表统一带 `tenant_id` 并启用 Row Level Security。
- 普通租户：共享数据库 + RLS。
- 企业租户：独立 Schema。
- 高合规租户：独立 Database/实例和独立加密密钥。
- Outbox、lease、dedupe、任务终态和恢复 reducer 必须处于同一事务边界。

### 4.5 网络与资源隔离

- 移除用户执行单元的 `--share-net`。
- 每个 Tenant Cell 使用独立 netns，仅允许 DNS、模型 Provider 和 Tool Gateway 出站。
- 禁止访问宿主机 loopback、Unix socket 目录和控制面内网端口。
- 每租户配置 systemd Slice/cgroup：CPU、内存、进程数、IO、最大并发和任务墙钟。
- 资源超限是租户级失败，不得拖垮 Bridge、Worker 或其他租户。

## 五、实施路线

### P0：不改 Runner 的隔离补强

1. 定义并贯穿 tenantContext；先覆盖 Bridge → Worker RPC → Outbox/TaskSessionLog。
2. 定义 RuleManifest、Plan/Action/Verification/Completion Gate，再由 Tool Gateway 先代理飞书写操作与记忆写入。
3. 每租户 systemd Slice/cgroup，增加 CPU、内存、TasksMax 和匿名资源观测。
4. 设计独立 netns/强制出站代理，封锁宿主机 loopback。
5. 凭据改为任务级短 Token 或 Gateway 代执行；Runner 不再读取长期凭据。
6. 增加跨租户负向测试矩阵，但保持现有 bwrap、Runner 和用户体验不变。

### P1：Tenant Cell

1. 用 Rootless Podman/等价容器封装 Grok/Kimi/OMP 运行环境。
2. 每活跃租户一个长期 Cell；不活跃时停止，HOME 与会话持久化。
3. 建立预热 Cell 池，控制首次响应延迟。
4. 高风险 Skill 切 gVisor；平台内置可信 Skill 保持普通 Rootless Cell。
5. 完成 Cell kill/restart、升级回滚、sticky session 恢复和主动完成卡验收。

### P2：多节点与数据库强制隔离

1. PostgreSQL + RLS + 跨节点 lease。
2. Bridge/Worker 水平扩展，任务可在节点故障后重新领取。
3. 企业租户支持独立 Schema/Database。
4. 管理台展示匿名 Tenant Cell、资源、策略和恢复状态。

### P3：高隔离计算与 Skill 生态

1. 任意代码和高合规任务进入 Firecracker/Kata 等 microVM。
2. 以预热池控制启动延迟。
3. 新 Skills Hub 优先支持 Wasm/WASI Component，能力必须显式声明。
4. 私有 Connector 按签名、来源和权限决定 L2/L3。

## 六、P0 验收标准

| 验收项 | 通过标准 |
|---|---|
| tenantContext 防伪 | 改 tenantId/appId/executionClass/过期时间均被拒绝，且不执行 Runner/工具 |
| 跨租户文件 | A 读取 B/owner HOME 为不可见或权限拒绝 |
| 跨租户工具 | A 使用 B 的日历、记忆、Bot 或 Connector 被 Tool Gateway 拒绝 |
| 规则加载 | Agent 未加载本地 Hook/Skill 时仍收到 RuleManifest；无法确认 blocking 规则时任务不启动 |
| 计划纠正 | 不合规计划/Action Intent 返回 rule ID 和纠正要求；重规划合规后才可执行 |
| 完成合规 | 缺权限、确认、脱敏、审计、回读或 ACK 时不能送达成功结果或写 completed |
| 规则阻断 | 达到最大纠正次数后状态为 `blocked_by_rule`，合规轨迹可审计 |
| 凭据隔离 | Runner 环境、文件、日志、trace、TaskSessionLog 均无长期凭据 |
| 网络隔离 | Tenant Cell 无法访问宿主机 loopback、Bridge health、Worker socket 和控制面内网端口 |
| 资源隔离 | A 压满 CPU/内存/进程数时，B 的短任务仍可完成并主动送达 |
| durable 闭环 | 仍保持 Runner success → durable enqueue → send → Feishu ACK → terminal event |
| 权限恢复 | 缺权继续发送当前 Bot 权限卡；授权后自动续跑，不要求用户重发 |
| owner 一致性 | owner 与所有用户共用行为契约，仅执行容器/凭据来源不同 |
| 回滚 | 关闭新策略/网关开关后可回旧 bwrap 路径，任务和送达状态不丢失 |

真机验收必须使用至少两只测试 Bot 制造同时运行和资源竞争；所有结果由对应 Bot 主动送达并
留下真实 message ID。禁止拿模拟 Runner 或 Codex 自己的业务结论代替。

## 七、迁移与回滚原则

- 每项能力先 `shadow/audit-only`，只记录“如果启用会允许/拒绝什么”，不改变用户结果。
- 再按自有测试 Bot → 小流量用户 → 全用户推进；任何阶段都能按 feature flag 回旧路径。
- tenantContext、Tool Gateway、netns、Rootless Cell、RLS 分开开关，禁止大爆炸式切换。
- bwrap 在 P0/P1 全程保留；只有 Tenant Cell、网络、凭据和跨租户验收稳定后才评估简化。
- 数据迁移采用双写、校验、切读、停旧写四阶段；失败不自动删除旧 SQLite/JSONL。
- 不自动重放已 ACK Runner 或可能有外部副作用的任务。

## 八、明确不做

- 不把 Kubernetes Namespace 单独当作安全边界。
- 不因引入容器就取消 Tool Gateway、tenantContext 或数据库隔离。
- 不把所有普通对话都放进 microVM，避免不必要成本和延迟。
- 不允许用户模型自行选择更低的隔离等级。
- 不在 Git、共享记忆、健康页或管理台保存 Token、open_id、任务正文或用户私有路径。
- 不用其他用户订阅替代目标租户做 BYOS 验收。

## 九、决策建议

当前阶段推荐顺序：

1. **tenantContext + Tool Gateway**：最高收益，先减少 Runner 直接持权。
2. **netns + cgroup**：修复现有 `--share-net` 和吵闹邻居风险。
3. **Rootless Tenant Cell**：将共享 Worker 故障域下沉到租户级。
4. **PostgreSQL RLS**：在多 Bridge/多节点前完成。
5. **gVisor/microVM/Wasm**：按 Skill 和租户风险分级，不全量一刀切。

## 十、官方调研依据

- AWS SaaS Tenant Isolation Strategies：隔离应贯穿认证、策略和资源访问，不存在单一通用方案。
- Kubernetes Multi-tenancy：Namespace 需要配合 RBAC、NetworkPolicy、Quota；强隔离可使用虚拟控制面或沙箱运行时。
- systemd Resource Control：service/slice 可通过 cgroup 控制 CPU、内存、IO 和任务数。
- Docker Rootless Mode：daemon 与容器可在非 root 用户命名空间运行。
- gVisor Architecture Guide：用户态 application kernel 截获并实现系统调用接口。
- Firecracker：KVM microVM、极简设备模型和多租户工作负载隔离。
- Wasmtime Security：Wasm 默认受沙箱限制，宿主能力通过显式 import 注入。
- PostgreSQL Row Security：数据库层按策略限制每行查询和写入，无策略时默认拒绝。
- OPA / SPIFFE / Vault：策略决策解耦、工作负载身份和动态短期凭据。

本文只记录架构结论和实施边界，不复制第三方文档内容；具体版本、兼容性和部署要求在正式实施前
重新查询官方文档并做本机/生产 spike。
