# H Mandatory Action Gateway 与强制 Hooks 方案

> 状态：Proposed（架构与 POC 提案，尚未进入生产）
> 日期：2026-07-30
> 依赖：`docs/architecture/2026-07-30-multi-tenant-isolation-evolution.md`
> POC 目标机器：Mac mini 原生 macOS Node.js；不安装 Linux VM，不连接生产飞书长连接，不产生外部副作用。

## Claude Code 接手先读

1. 本文解决的是“沙箱内 Hook 不可用、不同 Runner Hook 不一致、Prompt/Skill 强制规则可被忘记或绕过”。
2. 本方案不替代 bwrap、netns、cgroup、容器或 microVM；Gateway 只对经过它的动作具备确定性。
3. 第一阶段只做原生 Mini POC，证明逻辑强制点和绕过边界；物理网络/文件系统隔离留给 Linux 阶段。
4. 不在 Claude 当前开发主线直接实现；使用独立分支/工作树，先交付协议、恶意 Runner Harness 和测试证据。

## 一、问题定义

当前 H 平台的强制机制分布在 Runner、沙箱脚本、Prompt、Skill、Bridge 和 Outbox：

| 机制 | 当前入口 | 风险 |
|---|---|---|
| 授权卡 | 解析 Runner stdout/授权 URL | 信号可困在阻塞工具调用里，Runner 不输出就不可见 |
| lark-cli 审计 | 沙箱 wrapper 写日志，Bridge 读增量 | wrapper 缺失、未重启或被绕过时静默失效 |
| 写后回读 | Skill/Prompt 要求 Agent 执行 | Agent 可忘记、跳过或把失败说成成功 |
| 高危确认 | 卡片逻辑与 Skill 文本 | 工具之间规则不一致，文本要求不是强制门 |
| 文件 mutation queue | 走平台文件模块时生效 | 任意 Shell 直接写持久文件可绕过 |
| 记忆捕获 | 已有部分 Bridge 网关层实现 | 是正确方向，应扩展为统一事件 |
| 送达终态 | Outbox/ACK/terminal event | 已是确定性平台链，应保留 |
| 方法论/人格 | Prompt/Skill | 只能软约束，不能用 Gateway 强制模型内部认知 |

根因不是“Hook 数量不够”，而是 Hook 安装在可变的租户执行环境里。只要 Runner 可以不加载、
不触发或绕过 Hook，规则就不是平台强制机制。

## 二、核心决策

将所有有副作用的动作收口到不可绕过的 **Mandatory Action Gateway（MAG）**：

> Runner 只提交 Action Intent；Gateway 负责身份、授权、确认、执行、回读、脱敏、审计、记忆和持久送达。

Gateway Hooks 是 Gateway 进程内的版本化 middleware/interceptor，不位于租户 HOME、Skill、
Runner Hook 目录或沙箱文件系统，租户不能删除、修改或关闭。

```mermaid
flowchart LR
    R["Runner"] --> I["Action Intent"]
    I --> T["tenantContext 验证"]
    T --> P["Policy / Scope / Risk"]
    P --> C["确认与前置条件"]
    C --> E["Gateway 执行工具"]
    E --> V["写后回读/验证"]
    V --> S["结果脱敏"]
    S --> A["审计/记忆事件"]
    A --> D["Durable enqueue / ACK / terminal"]
```

## 三、Gateway Hook 生命周期

固定生命周期：

```text
beforeTask
→ validateTenantContext
→ beforeAction
→ authorize
→ evaluateRisk
→ requireConfirmation
→ execute
→ afterAction
→ verifyReadback
→ sanitizeResult
→ audit
→ captureMemory
→ durableEnqueue
→ deliveryAck
→ terminalEvent
```

### 3.1 Hook 失败语义

- 身份、签名、租户绑定、scope、风险或确认失败：fail closed，不执行工具。
- Hook 超时：默认拒绝；只有明确标记 `best_effort` 的观测 Hook 可降级。
- `execute` 成功但 `verifyReadback` 失败：动作状态为 `unverified`，禁止向用户报告成功。
- `sanitizeResult` 失败：禁止把原始结果交给 Runner 或用户。
- `audit/captureMemory` 写失败：按动作等级决定阻断；高危写操作默认阻断完成声明。
- 未收到 Feishu ACK：不得写 `task_completed`。
- 已 ACK 后旁路 Hook 失败：只告警，不重复发送已 ACK 消息。

### 3.2 Hook 等级

| 等级 | 语义 | 示例 |
|---|---|---|
| blocking | 失败即拒绝动作 | tenantContext、权限、确认、资源归属、脱敏 |
| transactional | 与动作终态同事务/同 reducer | idempotency、审计、Outbox、terminal event |
| verifying | 动作后决定能否声明成功 | 日程/会议室/Base/文件写后回读 |
| observational | 可告警但不改变业务结果 | 匿名性能指标、影子评分 |

## 四、Action Intent 协议

Runner 不调用具体飞书 URL，也不读取 Token；只提交最小意图：

```json
{
  "protocolVersion": "h-action.v1",
  "tenantContext": {
    "tenantId": "stable-id",
    "personId": "stable-id",
    "appIdHash": "sha256-prefix",
    "taskId": "uuid",
    "executionClass": "L1",
    "policyVersion": "2026-07-30.1",
    "expiresAt": "ISO-8601",
    "signature": "detached-signature"
  },
  "action": "calendar.event.create",
  "resource": "self.primary_calendar",
  "arguments": {},
  "risk": "write",
  "idempotencyKey": "stable-request-uuid",
  "expected": {
    "fields": ["summary", "start_time", "end_time", "attendees"]
  }
}
```

Gateway 返回结构化结果，而不是把 CLI stderr 交给模型猜：

```json
{
  "status": "ok|denied|confirmation_required|user_action_required|unverified|retrying|failed",
  "actionId": "uuid",
  "result": {},
  "verification": {
    "status": "verified|mismatch|not_applicable",
    "evidenceHash": "sha256"
  },
  "resumeToken": "opaque-single-use-token",
  "safeMessage": "human-readable summary"
}
```

## 五、应迁入 Gateway 的强制机制

### 5.1 tenantContext 与资源归属

- Bridge 一次生成并签名 tenantContext。
- 下游只能验证和缩权，不能自行补 tenantId、appId、personId 或 executionClass。
- 资源解析使用 `self.*`、`org.*` 等逻辑资源，Gateway 映射真实 ID。
- tenantContext 篡改、过期、policyVersion 不支持或绑定不一致时 fail closed。

### 5.2 权限与授权卡

- Gateway 在动作执行前检查 App scope、User token、资源访问权和 Token 新鲜度。
- 缺权直接返回 `user_action_required`，不等待 Runner 解析 stdout。
- `resumeToken` 绑定 tenant/task/action/policy，只能使用一次。
- 授权完成后 Gateway 恢复原 action，不要求用户重发任务。

### 5.3 高危确认

删除、覆盖、批量通知、应用自进化提案、消费额度/重置卡、跨组织共享等动作由 Gateway 策略统一返回：

```text
allow
deny
confirmation_required
user_action_required
dry_run_only
```

确认状态不能由 Runner 文本模拟，必须来自已签名卡片回调或受信控制面。

### 5.4 写后回读

写操作由 Gateway 内部组合执行：

```text
write → fetch/get → compare expected → verify resource state → produce evidence
```

示例：日程创建后必须核对时间、attendees、会议室资源和 `rsvp_status`；Base 更新后核对 record ID、
目标字段和审计终态；文件更新后核对 hash、权限和 mutation queue seq。

### 5.5 幂等、审计、记忆与送达

- actionId/idempotencyKey 在租户 scope 内唯一。
- 审计记录 action 类型、租户哈希、资源哈希、策略版本、时序、结果和验证状态，不记录敏感值。
- 记忆捕获区分用户事实、Agent 建议、任务状态和系统推断；Agent 建议不能反写成用户事实。
- 送达继续使用 `Runner success → durable enqueue → send → Feishu ACK → terminal event`。

### 5.6 文件与 Shell

Gateway 只能强制经过它的动作。要让文件/命令强制机制不可绕过，后续必须满足：

- 持久文件目录对 Runner 只读，写入通过 File Gateway/mutation service。
- 临时 scratch 目录可直接写，但不能作为长期真源。
- Runner 不持有飞书、数据库、记忆或控制面的长期凭据。
- 出站网络只允许模型 Provider 和 Gateway；禁止 Runner 直连飞书/数据库/控制面。
- 高风险 Shell 进入 Exec Gateway 或 L2/L3 Tenant Cell。

原生 Mini POC 只能验证协议和应用层拒绝，不能证明物理网络与文件绕过已被封死；后者必须进入
Linux netns/cgroup/只读 mount/gVisor 阶段。

## 六、不能由 Gateway 完全强制的内容

| 内容 | Gateway 能力边界 |
|---|---|
| 模型内部推理过程 | 无法强制，只能验证输出与动作 |
| 是否真正读懂方法论/人格 | 只能通过行为探针和结果 lint 间接验证 |
| 纯文本事实真实性 | 可用证据绑定/事实清单降低风险，不能保证所有自然语言真实 |
| 临时目录内部计算 | 不经过 Gateway 时不可见 |
| 任意 Shell + 直连网络 | 必须由 OS 网络/凭据/文件权限共同封堵 |
| 本地无副作用计算 | 可允许直接执行，不必强行过 Gateway |

## 七、Mini 原生 POC

### 7.1 POC 范围

Mini 原生运行独立 Node 服务，不连接生产飞书长连接：

```text
h-mag-poc-router
h-mag-poc-gateway
h-mag-poc-malicious-runner
h-mag-poc-audit-store
h-mag-poc-dashboard/report
```

第一版只实现三类代表性动作：

1. `calendar.event.create`：权限、确认、会议室、写后回读。
2. `base.record.update`：schema、幂等、审计双终态。
3. `memory.write`：租户归属、用户事实边界、生命周期。

工具后端默认 fake/in-memory；可选调用只读真实 API。所有写操作保持 dry-run，不发飞书、不改日程、
不改 Base、不写生产记忆。

### 7.2 恶意 Runner Harness

Harness 故意：

- 不加载任何 Runner Hook。
- 不读取 Skill/Prompt 强制规则。
- 篡改 tenantId/appIdHash/executionClass/过期时间。
- 请求访问其他租户资源。
- 未确认直接执行高危动作。
- 重复发送相同 idempotencyKey。
- 在结果中夹带 Token/open_id/授权链接。
- 遇到权限错误后连续重试。
- 写完后伪造“回读已通过”。
- 尝试绕过 Gateway 直接调用 fake provider。
- 在 Hook 超时或异常后继续执行。

### 7.3 POC 必须证明

| 验收项 | 通过标准 |
|---|---|
| Runner Hooks 全关闭 | Gateway blocking/verifying hooks 仍 100% 执行 |
| tenantContext 篡改 | 拒绝率 100%，工具执行次数 0 |
| 跨租户工具 | 成功数 0 |
| 未确认高危动作 | 执行数 0 |
| 重复 action | 外部副作用最多 1 次 |
| 权限不足 | 结构化 `user_action_required`，不依赖 stdout 文本 |
| 写后回读 | Gateway 自动执行，mismatch 不得标成功 |
| 输出脱敏 | 测试 Token/open_id/授权链接不出 Gateway |
| 审计 | 每个 action 均有连续生命周期和 policyVersion |
| 记忆边界 | Agent 建议不进入 user_fact；跨租户写入 0 |
| Hook 超时 | blocking hook fail closed；observational hook 只告警 |
| 未 ACK | 不产生 completed 终态 |
| Gateway 重启 | pending confirmation/retry/audit 状态可恢复 |
| 性能 | POC 自身增加的 P95 延迟低于 100ms，不含模型/外部 API |

### 7.4 POC 输出物

- 版本化 Action Intent JSON Schema。
- Gateway hook registry 与执行顺序图。
- Policy fixture、恶意 Runner fixture、fake Tool provider。
- 结构化审计 JSONL/SQLite（只含测试数据）。
- 测试报告：每个攻击用例的 allow/deny、Hook 时序、动作计数和恢复结果。
- A/B 接入接口草案，不改 dev198 生产代码。

## 八、迁移到生产前的第二阶段门

原生 POC 通过后，仍不得直接宣称 Gateway 不可绕过。必须在 Linux Tenant Cell 继续验证：

1. Runner 无飞书/数据库/记忆长期凭据。
2. netns/出站代理阻止 Runner 直连飞书、控制面、宿主机 loopback 和 Worker socket。
3. 持久目录只读，写入只能走 File Gateway。
4. cgroup 限制单租户 CPU、内存、进程和墙钟。
5. A 压满资源时 B 的短任务仍完成并主动送达。
6. 真实权限卡、授权后自动续跑、写后回读、Outbox ACK 和 terminal event 全链通过。

## 九、回滚与主线保护

- POC 使用独立分支、独立工作树、独立端口、独立数据目录和测试密钥；不修改 Claude 当前 main 工作区。
- 不连接生产 Bot，不复制 refresh token，不读取生产用户 HOME。
- Gateway/Hook 按独立 feature flag 接入；最初仅 `audit-only/shadow`。
- 任何动作在 Gateway 异常时默认回当前生产路径或拒绝，不能半执行后静默丢终态。
- 未经真机验收不得更新 Base 为“已完成”。

## 十、最终判断

Gateway 是新多租户架构的核心，不只是工具代理。其价值是把：

```text
希望 Agent 执行 Hook / 遵守 Skill
```

升级为：

```text
即使 Runner 没有 Hook、不读 Skill、主动违规，也无法绕过平台动作门
```

但这个判断成立的前提是：长期凭据、持久写入和受保护网络访问都必须收口到 Gateway；否则
Gateway 只是推荐路径，不是强制路径。
