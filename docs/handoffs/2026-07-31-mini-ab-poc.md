# H 平台 Mini 多租户 A/B POC 交接

> 日期：2026-07-31
> 分支：`codex/h-mini-ab-poc`
> Mini 部署提交：`9b511be`
> 状态：B0 原生 POC 已运行；未接生产流量。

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

## 下一阶段 B1

1. 定义脱敏 Shadow Intent 协议，不含正文、用户标识和凭据。
2. 在 dev198 增加默认关闭的 shadow sink，仅镜像结构化意图，A 组仍是唯一执行和送达方。
3. Mini 记录 A/B PolicyDecision、规则纠正、Gateway 延迟和差异原因。
4. 影子运行至少 48 小时；不合规逃逸、跨租户和伪成功必须为 0。
5. B1 通过后再建立专用测试 Bot，禁止同一 App 在 dev198 与 Mini 双连接。
6. Linux netns/cgroup/gVisor 另立 B2 阶段；Mini 原生 POC 不能替代物理隔离证明。
