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
4. 独立 Runner worker 没有同进程兼容开关。worker/IPC 异常时先保留 socket、journal 与
   `.runner-rpc` 取证，再 `git revert` 独立 worker 提交，同时恢复旧 Bridge unit；禁止临时
   在 Bridge 内复制一套 Runner 分叉。

## 独立 Runner worker 回滚

1. 停止并禁用用户级 `feishu-grok-runner-worker.service`。
2. 恢复发布前保存的 `feishu-grok-bridge.service`，或部署仓库上一提交里的 unit。
3. `git revert <独立 worker 提交>`，运行语法检查和全量测试后重启 Bridge。
4. 保留 `workspace/.runner-worker/`、`.runner-rpc/` 与服务 journal 做取证；确认没有存活
   Runner 子进程后才清理 stale socket。
5. 验收全部 Bot 在线、短任务成功、停止按钮有效、长任务后台完成卡与权限卡自动续跑。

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
