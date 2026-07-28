# Pi 路线 durable 能力回滚记录

## 变更基线

- Git 基线：`HEAD=origin/main=045ad96bffe204c4cf1ceb483e23aef0a07c2854`。
- 执行面回滚点：dev198 `/home/chuan/.h-rollbacks/feishu-grok-bridge/20260728-next234-predeploy-v1`。
- 控制面回滚点：aliyun-hk `/srv/h-control/backups/20260728-next234-predeploy-v1`。
- 两个回滚点均含代码、配置/服务基线和恢复说明；私有文件保持 `0600`，目录保持 `0700`。
- 本轮已部署生产：控制面 `v1.30.0`，Bridge 全 Bot 行为契约 `2026-07-28.5`。

## 发布验收记录

- 本地与 dev198 全量测试均为 `226/226`，控制面专项为 `47/47`；语法、diff、AppleDouble 与三方源码哈希检查通过。
- Bridge 与独立 Runner worker 均为 `active/running`、`NRestarts=0`；6 个 Bot 全部 connected、契约版本唯一、错误数为 0。
- health 显示公平策略 `weighted-fair-v1`、SQLite `integrity=ok`、备份与恢复演练时间存在、orphan/Outbox/RPC/队列均收敛到 0。
- 真实 orphan 验收依次通过：匿名上报、probe 不触发 Runner、无确认重跑被拒、确认后由原 owner Bot 的真实 Grok Runner 执行、Delivery Outbox enqueue/send/ACK、新完成卡主动送达、恢复项消失。
- 验收中修复两处收敛缺陷：重复扫描不得重置 orphan 的 `detectedAt/probe`；owner 未启用 TaskSessionLog 时不得永久生成 terminal 补记。
- 多 App 权重顺序本轮只完成模块测试与生产 health 接线，未向其他真实用户 Bot 注入任务；不得把它描述为生产真机并发已验收。

## 变更范围

- Delivery Outbox、Recovery Planner、RunnerAdapter。
- durable follow-up、Runner RPC、SQLite event store。
- chat-history compaction/fork、Native Kimi shadow。
- Bridge 接线、飞书请求 UUID、TaskSessionLog SQLite 双写和相关测试。
- 加权公平容量、orphan 管理台人工恢复、SQLite 每日运维与匿名状态上报。

## 快速降级开关

1. Native Kimi shadow 默认关闭；确认 `H_KIMI_NATIVE_SHADOW=0` 或删除变量。
2. SQLite 异常但 JSONL 正常时，设 `H_DURABLE_STORE=jsonl` 并重启，保留现有 SQLite 文件供取证。
3. Outbox、follow-up 与 RPC 没有独立关闭开关；若其主链异常，必须回滚本次 Git 提交，不能绕过 durable enqueue 假装完成。
4. 独立 Runner worker 没有同进程兼容开关。worker/IPC 异常时先保留 socket、journal 与
   `.runner-rpc` 取证，再 `git revert` 独立 worker 提交，同时恢复旧 Bridge unit；禁止临时
   在 Bridge 内复制一套 Runner 分叉。
5. orphan 控制面异常时设 `H_ORPHAN_RECOVERY=0` 并重启 Bridge；这只关闭管理操作轮询，不绕过 Outbox，也不删除恢复记录。
6. SQLite timer 异常时先 `systemctl --user disable --now feishu-grok-sqlite-maintenance.timer`；保留最后一份备份、状态文件和 journal，Bridge 主链继续使用 SQLite/JSONL 双通道。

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
- `workspace/.state/backups/` 与 `maintenance-status.v1.json` 同属私有运行态；备份和状态必须保持 `0600`，恢复演练只操作临时副本。
- 回滚旧代码时先保留这些目录做取证，不要直接删除；旧版本不会主动消费新模块数据。
- 若回滚发生在“Runner 已完成但 Outbox 尚未 ACK”窗口，必须先导出 pending 清单并人工确认是否补发，避免结果永久滞留。

## 回滚触发条件

- 同一 `deliveryId/requestUuid` 出现重复卡或 ACK 后仍持续重试。
- 任务在 Runner 失败前被记为 completed，或飞书未 ACK 就出现终态。
- 重启后 pending delivery/follow-up 不可见，或已 applied 任务被自动盲重跑。
- SQLite 出现 integrity 错误、持续 busy/locked、JSONL 镜像停止增长或权限不是 `0600`。
- Runner RPC 背压失效、Bridge 被单个 Runner 卡死，或全 Bot 机制版本不一致。
- 管理台出现正文/chatId/uid，探测动作触发执行，未确认重跑，或重跑绕过原 Bot/真实 Runner/Outbox。
- SQLite timer 没有生成可通过 `integrity_check` 的备份、恢复副本事件数不一致，或容量越线却没有 WARN。
