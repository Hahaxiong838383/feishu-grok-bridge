# Pi 路线 durable 能力回滚记录

## 变更基线

- Git 基线：`HEAD=origin/main=0d1a919`。
- 本次只完成代码、文档与本地测试；尚未部署生产。
- 生产部署前必须另建精确备份，记录用户级服务 PID/启动时间、关键文件 SHA-256、`/health` 和 Bot 在线基线。

## 变更范围

- Delivery Outbox、Recovery Planner、RunnerAdapter。
- durable follow-up、Runner RPC、SQLite event store。
- chat-history compaction/fork、Native Kimi shadow。
- Bridge 接线、飞书请求 UUID、TaskSessionLog SQLite 双写和相关测试。

## 快速降级开关

1. Native Kimi shadow 默认关闭；确认 `H_KIMI_NATIVE_SHADOW=0` 或删除变量。
2. SQLite 异常但 JSONL 正常时，设 `H_DURABLE_STORE=jsonl` 并重启，保留现有 SQLite 文件供取证。
3. Outbox、follow-up 与 RPC 没有独立关闭开关；若其主链异常，必须回滚本次 Git 提交，不能绕过 durable enqueue 假装完成。

## Git 回滚

优先对本次发布提交执行 `git revert <commit>`，不要 `reset --hard` 生产仓。回滚后：

1. 运行 `node --check bridge.mjs`。
2. 运行 `npm test`。
3. 重启用户级 `feishu-grok-bridge` 服务。
4. 验证全部 Bot connected、错误为 0、队列和真实 work 可回到 0。
5. 发一个短任务和一个 >120 秒长任务，确认旧交付链恢复正常。

## 数据处理

- `workspace/.state/h-state.v1.sqlite`、`.delivery-outbox/`、`.follow-ups/`、`.runner-rpc/` 均为运行态私有数据，不入 Git。
- 回滚旧代码时先保留这些目录做取证，不要直接删除；旧版本不会主动消费新模块数据。
- 若回滚发生在“Runner 已完成但 Outbox 尚未 ACK”窗口，必须先导出 pending 清单并人工确认是否补发，避免结果永久滞留。

## 回滚触发条件

- 同一 `deliveryId/requestUuid` 出现重复卡或 ACK 后仍持续重试。
- 任务在 Runner 失败前被记为 completed，或飞书未 ACK 就出现终态。
- 重启后 pending delivery/follow-up 不可见，或已 applied 任务被自动盲重跑。
- SQLite 出现 integrity 错误、持续 busy/locked、JSONL 镜像停止增长或权限不是 `0600`。
- Runner RPC 背压失效、Bridge 被单个 Runner 卡死，或全 Bot 机制版本不一致。
