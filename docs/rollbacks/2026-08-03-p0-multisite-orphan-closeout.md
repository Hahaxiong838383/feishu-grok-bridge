# P0 多站点恢复收口回滚记录

## 收口范围

本轮只处理两项 P0：

1. 恢复摘要不得展示 OAuth callback URL、`code`、`state`、Token 或授权参数；真实重放胶囊仍保留在执行面私有存储，不进入控制台公开摘要。
2. dev198 与 Mini 的恢复报告按执行站点分别保存、聚合展示、定向领取和定向回执，禁止两个站点互相覆盖或误领恢复动作。

控制面版本从 `v1.39.0` 升到 `v1.39.1`。本轮不修改用户凭据、订阅、飞书授权、App 归属、租约、TaskSessionLog、Delivery Outbox 或业务记忆。

## 变更前基线

- 分支：`codex/h-mini-ab-poc`。
- Git 基线：`5d88dd1653e0e64dd3f51a3a9a809bd25fe596ef`。
- 行为契约：`2026-08-03.9`。
- dev198：11/11 Bot connected，队列、Outbox、活跃任务为 0。
- Mini：1/1 Bot connected；部署前必须再次读取实时 healthz，不得复用本记录中的历史快照。
- 建立时间：`2026-08-03 23:15:56 +0800`。

## 回滚锚点

所有目录均在部署根和 Git manifest 范围之外，权限为 `0700`；未复制 `.env`、Token、VLESS 参数或用户凭据。

| 位置 | 回滚目录 | 内容 |
|---|---|---|
| Air | `/Users/rayman.chen/mycc/2-Projects/feishu-grok-bridge/.ops-backups/air-p0-closeout-20260803-231556` | Git 状态、基线 SHA、改动补丁和复核前补丁 |
| dev198 | `/home/chuan/.h-rollbacks/feishu-grok-bridge/20260803-231556-pre-p0-closeout` | Bridge、Runner、相关 `lib`、部署元数据、健康快照、SQLite 在线备份 |
| Mini | `/Users/rayman.chen/local/h-platform-rollbacks/20260803-231556-pre-p0-closeout` | Bridge、Runner、相关 `lib`、部署元数据和健康快照 |
| 控制面 | `/srv/h-control/backups/20260803-231556-pre-p0-closeout` | 控制面运行代码、旧恢复状态、匿名摘要和服务状态 |

dev198 的 `h-state.v1.sqlite` 使用在线 backup API 生成，建立时 `integrity_check=ok`。数据库备份只用于数据层损坏，不随普通代码回滚覆盖生产状态。

## 发布顺序

1. 发布并双重启 dev198 Bridge + Runner Worker。
2. 发布并双重启 Mini Bridge + Runner Worker。
3. 两个执行站点都确认上报 `executionSite` 后，最后发布控制面 `v1.39.1`。

旧控制面会忽略新增的 `site` 字段，因此执行面先发版向后兼容。禁止先升级控制面再让旧 Bridge 拉取恢复操作，避免 `legacy` 过渡状态长期存在。

每次重启前必须重新确认：

- `activeSessions=0`、`queueDepthTotal=0`；
- app 级 `activeTasks`、waiting、children、leases 无在途异常；
- Delivery Outbox pending 为 0；
- 最近 10 分钟没有已开始但未完成的飞书授权流。

任一指标非零时停止部署，展开任务明细后再决定；不得只看总数。

## 代码回滚

优先让 cc 对独立收口提交执行 `git revert <commit>`，禁止在 dev198、Mini 或包含 owner 活文件的工作区使用 `git reset --hard`。

### dev198 执行面

```bash
ssh dev198 '
set -eu
root="$HOME/feishu-grok-bridge"
backup="$HOME/.h-rollbacks/feishu-grok-bridge/20260803-231556-pre-p0-closeout"
(cd "$backup" && sha256sum -c sha256.txt)
for file in bridge.mjs runner-worker.mjs \
  lib/control-client.mjs lib/runner-rpc.mjs lib/orphan-recovery-coordinator.mjs \
  lib/deploy-meta.mjs scripts/write-deploy-meta.mjs; do
  cp -p "$backup/$file" "$root/$file"
done
cp -p "$backup/deploy-meta.json" "$root/.deploy-meta.json"
systemctl --user restart feishu-grok-runner-worker
systemctl --user restart feishu-grok-bridge
'
```

回滚后检查 `127.0.0.1:18765/healthz`、11 个 App 长连接、行为契约、队列和 Outbox。

### Mini 执行面

Mini 只能通过既有运维连接访问；GitHub 访问仍必须走 Mini 本机 Xray 规则，本回滚不需要访问 GitHub。

```bash
ssh mini-pub '
set -eu
root="$HOME/local/h-platform-mini-bot"
backup="$HOME/local/h-platform-rollbacks/20260803-231556-pre-p0-closeout"
(cd "$backup" && shasum -a 256 -c sha256.txt)
for file in bridge.mjs runner-worker.mjs \
  lib/control-client.mjs lib/runner-rpc.mjs lib/orphan-recovery-coordinator.mjs \
  lib/deploy-meta.mjs scripts/write-deploy-meta.mjs; do
  cp -p "$backup/$file" "$root/$file"
done
cp -p "$backup/deploy-meta.json" "$root/.deploy-meta.json"
launchctl kickstart -k "gui/$(id -u)/com.hplatform.mini-bot.runner"
launchctl kickstart -k "gui/$(id -u)/com.hplatform.mini-bot.bridge"
'
```

回滚后检查 `127.0.0.1:18775/healthz`、1/1 Bot connected、唯一租约、队列和 Outbox。

### 控制面

控制面部署结构是 `/srv/h-control/app/{server.mjs,lib/**}`，不是仓库中的 `control-plane/**` 路径。

```bash
ssh aliyun-hk '
set -eu
root=/srv/h-control/app
backup=/srv/h-control/backups/20260803-231556-pre-p0-closeout
(cd "$backup" && sha256sum -c sha256.txt)
systemctl stop h-control
cp -p "$backup/code/server.mjs" "$root/server.mjs"
for file in architecture-registry.mjs html.mjs orphan-recovery-store.mjs version.mjs; do
  cp -p "$backup/code/lib/$file" "$root/lib/$file"
done
systemctl start h-control
'
```

普通代码回滚不恢复旧 `orphan-recovery-state.v1.json`。旧控制面读取到新格式时会先显示空报告，随后由执行面下一轮上报重新生成；这样避免覆盖部署后新增的人工决策和审计记录。

只有确认控制面恢复状态文件本身损坏，且管理员明确批准数据回滚时，才在停止 `h-control` 后恢复旧状态文件；恢复前先另存当前文件。旧状态可能重新暴露本轮已修复的问题，因此不得自动执行。

## 回滚组合边界

- 控制面异常：优先只回滚控制面，保留执行面的摘要脱敏。
- 某执行站点异常：只回滚该站点，另一站点和控制面不动。
- 禁止无差别全量回滚。全量回滚会同时恢复“摘要可能泄露 URL”和“多站点报告覆盖”两个已知 P0，只能作为管理台关闭、管理员知情情况下的最后止血手段。
- 不自动重跑任何有写副作用的 orphan；必须按 `orphanId + site` 精确白名单处理。
- 集合数量或恢复 ID 发生变化时立即停止操作并重新读取报告。

## 发布后验收

1. 全量 `npm test` 为 0 fail。
2. dev198 11/11、Mini 1/1 connected，两个站点部署 commit 一致。
3. 控制面显示 `v1.39.1`。
4. 连续至少 3 次采样，`sites` 同时存在 `dev198`、`mini`，总数不再在两站各自数量之间抖动。
5. 恢复摘要不包含 callback URL、OAuth `code/state`、Token 或密钥。
6. dev198 只能领取 dev198 操作，Mini 只能领取 Mini 操作；错误站点回执 `applied=0`。
7. 同一 `orphanId` 跨站出现时 fail closed，不生成任何待执行操作。
8. Outbox、队列、活跃任务均为 0，管理台其他 Tab 与架构画板无回归。

## 回滚触发条件

- 任一站点拿到其他站点的恢复操作。
- 恢复报告继续在两个站点数量之间交替覆盖。
- 管理台摘要出现完整 URL、OAuth 参数、Token 或凭据。
- 控制面状态文件无法读取、持续写失败或人工决策丢失。
- Bridge、Runner、控制面任一专项测试或全量测试失败。
- 发布造成 Bot 掉线、租约冲突、队列增长、Outbox 堆积或在途任务新增 orphan。
