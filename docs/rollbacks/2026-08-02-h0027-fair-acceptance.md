# H-0027 当前版本公平调度复验与回滚记录

## 范围

- 时间：2026-08-02 20:29–20:48 CST。
- 目标：用当前生产行为契约重新验证多 App 公平容量调度，并关闭 H-0027 本阶段验收。
- 站点：仅 dev198 单站。
- Bot：仅川哥自己的“产品专家”和“测试 Bot”；未触达同事 Bot。
- 代码：本轮没有修改或部署运行代码，没有重启 Bridge、Runner Worker 或控制面。

## 实施前回滚点

- 目录：`~/local/h-platform-rollbacks/20260802-202932-nextstep-pre`。
- `SHA256SUMS` 文件 SHA256：
  `511af98ce987ddab6ccf27b1091ca3c2c20d41df9853fc3132fe32a298eb65c8`。
- 内容：需求表结构与记录、本地路线文档、三仓 Git 状态、dev198/Mini/控制面运行基线和
  主动验收入口状态。
- 权限：目录 `0700`，文件 `0600`；位于部署目录和 Git 仓库之外。

## 当前版本真机验收

- 请求：`fair-current-1785674069`。
- 行为契约：`2026-08-02.5`。
- 全局容量：3。
- 任务：两个 Bot 各 4 个，共 8 个真实长任务；任务在 bwrap 沙箱内真实等待并执行。
- 系统形成 5 个容量等待者；获批顺序持续在两个 Bot 间交替。
- 等待时间范围：0–108247ms，后五个任务均发生真实容量等待。
- 结果：8/8 成功，8/8 均取得唯一飞书消息 ID并主动送达。
- TaskSessionLog：每个任务均具备
  `task_accepted → delivery_started → delivery_acked → task_completed`，无重复终态。
- 日志：本次请求没有 timeout、failed 或 give-up；完成入口记录 `completed probes=8`。

## 无回归证据

- 验收前后 `runnerRpc.running=2`、`runnerRpc.orphaned=2`，增量均为 0；它们是既有历史统计，
  不是本轮新增残留。
- 验收前后 `orphanRecovery.total=2`、`orphanRecovery.rpc=2`，增量均为 0。
- 结束后 11/11 App connected，所有 App `lastError=null`，行为契约唯一值为
  `2026-08-02.5`。
- `activeSessions`、`liveGrokSessions`、公平调度 active/waiting、Outbox pending/retrying、
  Runner inflight/active/children/leases 均为 0。

## Base 写入与恢复

- H-0027 只增量更新“状态、验收结论、实际结果、测试与验收证据、Commit/PR”。
- 写后回读为“验收通过 / 通过”，并已退出人工维护的开放需求视图；开放记录 32 → 31。
- 没有删除、重建、重命名或改动任何视图。
- 若需要恢复，先重新读取最新 Base、字段、视图和 H-0027，再根据实施前快照进行字段级恢复；
  禁止整表覆盖。已发送的飞书验收消息不删除，以新消息说明恢复结论。

## 边界

- 本次证明的是 dev198 单站、两个自有 Bot、共享容量 3 下的公平调度与主动送达。
- 不把结果外推为 dev198/Mini 跨站全局公平；跨站一致 lease 和事务仍属于后续路线。
- 不保存 prompt、open_id、App ID、飞书消息 ID正文或凭据到 Git 文档。
