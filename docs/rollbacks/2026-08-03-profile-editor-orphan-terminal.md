# 2026-08-03 人格编辑边界与纯计算恢复终态回滚记录

## 变更前基线

- 分支：`codex/h-mini-ab-poc`
- 基线提交：`f329560106a47968ed2286d30be43b3a51688d93`
- dev198 只读健康检查：`ok=true`、`connected=true`、11 个 App、`lastError=null`
- 本轮开始前未部署、未重启任何服务。
- 既有未跟踪运行产物不属于本轮：`deploy/dev198/ai-memory-llm-proxy/__pycache__/`、`ops/__pycache__/`、`output/`、`workspace/.acceptance/`。

## 根因与修复边界

### 刘子贤 `SOUL.md` 保存后看似回退

- 生产写入真实成功：`2026-08-03 11:49:59 +08:00`，Bridge 日志为
  `memory op ok u-40a24632d0 profile soul`。
- 生产文件 SHA256：`90e492df96ff10754ea5509deb99f78fa76315a495e2415db0f4dc5ce3179bed`。
- 根因不是数据丢失，而是 `profileContentForUi()` 把平台维护的 `h-profile-index`
  放进可编辑框。用户修改后服务端会按设计重建该索引，视觉上像内容被恢复。
- 修复后：编辑框只显示用户正文；真实文件仍保留平台索引供 H 引擎读取；页面另设只读关系说明。

### Mini 纯 compute orphan 取消后重新出现

- 纯 compute 恢复项没有 `replayRecord` 或 `rpcRecord`，原 taskId 只存在 coordinator
  的 `identity`。
- Bridge 原来只从 `replayRecord.taskId` / `rpcRecord.taskId` 取原任务标识，取消时未写
  `task_cancelled`，Recovery Planner 下一轮又识别为 orphan。
- 修复后 `resolve()` 使用 `replayRecord.taskId || rpcRecord.taskId || identity`，确保终态落盘。

## 本轮允许提交的文件

- `bridge.mjs`
- `control-plane/lib/html.mjs`
- `control-plane/lib/version.mjs`
- `control-plane/test/memory-editor.test.mjs`
- `lib/profile-topology.mjs`
- `lib/bot-behavior-contract.mjs`
- `test/memory-management.test.mjs`
- `test/orphan-recovery-coordinator.test.mjs`
- `test/all-bot-mechanism-contract.test.mjs`
- 本回滚记录

## 验收基线

- orphan 专项：9/9。
- 人格、记忆、并发保存专项：16/16。
- `ops/memory-pane-gate.mjs`：全部通过。
- `git diff --check`、相关 `node --check`：通过。
- 完整 `npm test`：exit 0。

## 部署与回滚

1. 提交前只暂存上述文件，严禁 `git add .`。
2. 控制面部署前在部署根外保存当前 `server/lib/test` 与版本文件；dev198/Mini 分别保存
   当前 Bridge 文件和 deploy meta，回滚目录权限 `0700`、文件 `0600`。
3. 执行面先部署 dev198 与 Mini，再部署控制面；共享 Bridge 变更按既有规程重启
   Runner Worker 后再重启 Bridge。
4. 若出现配置页脚本失效、Bot 掉线、行为契约不唯一或恢复项异常增加，立即恢复站外备份，
   按 Runner Worker → Bridge 顺序重启，并回读两站 healthz。
5. 回滚后不得删除用户 `SOUL.md` 或回写旧正文；该用户真实内容在本轮前已成功保存。

## 上线后必须完成的真机验收

1. 管理台重新取消 Mini AI 专家的纯 compute orphan，连续两轮恢复报告均不再出现该项。
2. dev198 与 Mini healthz 的全部 App 均报告行为契约 `2026-08-03.10`，且只出现一个版本。
3. 王宣凯的两条恢复项不自动重跑、不取消，保留人工决策。
4. 由刘子贤的 Bot 主动通知修复完成；不得要求刘子贤再主动发消息测试。
5. 川哥只需打开用户后台：确认编辑框不显示平台索引，修改用户正文、保存、刷新后不回退；
   四份配置关系仍可在只读说明中查看。
