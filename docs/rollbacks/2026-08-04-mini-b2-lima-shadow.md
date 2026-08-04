# Mini B2 · Lima 影子环境与割接回滚记录

## 当前边界

- 目标只涉及 Mini 上的“AI 专家”测试 Bot；owner Bot 固定留在 dev198。
- 当前生产仍由 macOS launchd 承载，Lima `h-b2` 仅做影子准备，不持有飞书长连接。
- 同一 App 任意时刻只能一个执行实例持有租约和 WebSocket；未完成唯一租约核对前禁止割接。
- Mini GitHub 下载必须经过 `scripts/mini-github-fetch.sh`，禁止 VM 或 macOS 直连 GitHub。
- Lima 正式形态不挂载 macOS HOME；代码和数据通过 `limactl copy` 进入 VM 内盘。

## 影子施工前基线

- 分支：`codex/h-mini-ab-poc`
- 基线提交：`04b69429741e3cad4e9cd349b880e7ec5bd20ea0`
- 行为契约：`2026-08-04.2`
- Mini 原生健康：1/1 connected，queue/active session 为 0。
- 站外回滚点：`/Users/rayman.chen/local/h-mini-b2-rollback-20260804-192317-pre-shadow`
  - 包含原生 `.env`、deploy meta、users.json、launchd plist、Lima yaml 和施工前 healthz。
  - 目录位于部署根外，权限 700；secret 文件保持 600，不进入 Git。

## 影子阶段回滚

影子阶段没有停原生服务，也没有创建 `mini-b2-enabled` 标记。出现异常时：

1. `limactl shell h-b2 -- systemctl --user stop h-mini-b2-bridge h-mini-b2-runner`
2. 删除 VM 内 `/srv/h-platform/config/mini-b2-enabled`。
3. `limactl stop h-b2`。
4. 核对 `curl http://127.0.0.1:18775/healthz` 仍由 macOS 原生实例返回且 1/1 connected。

影子环境可整体删除，但删除前先保留 `/srv/h-platform/rollback` 与验收报告；禁止触碰
`~/local/h-platform-mini-bot` 原生部署根。

## 正式割接前必须补的回滚点

1. 确认 queue、activeSessions、Runner child、Outbox pending/retrying 全为 0。
2. 停止原生 Bridge、Runner 与该租户 ai-memory 后，再做一次**静止态完整数据备份**。
3. 记录控制面租约的 `site/instanceId/leaseId`，确认只有 Mini 当前原生实例。
4. 静止态同步 `data/users`、workspace、memory、users.json、accounts.json 到 VM 内盘。
5. VM 启动失败时，先停 VM Bridge/Runner 和 health tunnel，再恢复原生 launchd；禁止双开。

## 回滚验收

- `ssh mini-pub` 上原生 healthz 恢复 1/1 connected。
- 控制面只存在一个 Mini 租约，owner 仍为 dev198。
- Runner socket、queue、Outbox 和 orphan 恢复项均无残留。
- Bot 必须主动发送恢复结果并取得飞书 messageId；只看进程在线不算完成。
- 若 VM 已处理过真实消息，先导出 TaskSessionLog/Outbox 做人工对账，禁止直接用旧备份覆盖新状态。

## 影子验收补充（2026-08-04 19:xx CST）

- `h-b2` 已调整为 4C/8GiB，`mounts: []`；原 Host HOME mount 已移除。
- VM Bridge/Runner 保持 inactive，`mini-b2-enabled` 不存在。
- ai-memory 影子实例启动成功，写入/查询/删除探针通过。
- 真实 `createGrokRunner + bwrap + FD secret` 探针通过，钉定模型为 `grok-4.5`。
- macOS 原生 Bot 全程 1/1 connected，queue、active 与 Outbox 均为 0。
