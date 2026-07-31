# Mini 真 Bot A/B 回滚记录

## 固定边界

- owner 永远留在 dev198，不修改 owner App 归属，不复制 owner 凭据到 Mini。
- 只迁川哥自己的测试 Bot；第一只为“AI 专家”。
- 不删除 Mini 的用户目录、SQLite、Outbox、会话或日志，回滚后保留取证。
- 同一 App 不允许两台机器同时持有飞书长连接；控制面短租约是切换闸门。

## 正向切换

1. 预取目标用户到 Mini，但保留其 `executionSite=dev198`。
2. 验证 dev198 目标 Bot 无运行中/排队中任务，Outbox 无待送达终态。
3. CAS 更新目标用户 `dev198 -> mini`。
4. 等 dev198 热加载停止目标 App、Mini claim 成功并建立 WS。
5. 只在 Mini 健康和租约唯一后开始真实任务验收。

## 回滚顺序

1. CAS 更新目标用户 `mini -> dev198`。
2. Mini 下一次续租收到 assignment changed 后必须关闭 WS；最多等待一个租约 TTL。
3. dev198 同步到新归属，claim 成功并恢复 WS。
4. 验证对应 Bot主动发出恢复结果，且控制面只存在 dev198 单租约。
5. 在 Mini 执行 `deploy/launchd/uninstall-mini-bot.sh`，保留全部运行证据。

## 回滚验收

- owner Bot 全程在线，且没有跨站点租约。
- 目标测试 Bot仅 dev198 一个长连接。
- Mini 健康端点在零 App 时不得误报成功。
- 未完成任务依据 TaskSessionLog/Outbox 处理，不靠聊天文案推断成功。
- 不删除或覆盖 dev198 用户 Profile、Skills、记忆和运行态文件。

## 代码级回退

如 placement 机制本身异常，可关闭 `H_APP_PLACEMENT_ENFORCE` 并恢复到部署前 Bridge 版本；必须先
确认目标 App 只在 dev198 启动，再停止 Mini。不得在两端同时关闭租约保护后继续运行同一 App。

### dev198 `fe5bd8f` 升级回退点

- 部署前提交：`08074df08dae3363877290ce194e82883166448e`。
- 部署后提交：`fe5bd8f07d2fe585b3358a8e8ef51872cd4a838f`。
- 部署根外回滚点：
  `/home/chuan/.h-rollbacks/feishu-grok-bridge/20260731-211327-pre-fe5bd8f`。
- `code-before.tar.sha256` 已通过；`existing-files.txt` 和 `new-files.txt` 将旧文件恢复与新增文件
  删除边界分开，避免触碰本次 26 文件以外的 owner 工作区、Skills、记忆和运行态内容。

回退时必须先确认 work active/waiting、Runner active/children 和 Outbox pending/retrying 全为 0，
再停止 Bridge + Runner Worker。只恢复回滚点记录的文件并将分支 ref 原子退回旧提交；禁止
`git reset --hard`。恢复后双重启动服务，再验 10/10 connected、控制面租约唯一、owner 仍在
dev198、AI 专家仍在 Mini。若只有消息发送异常，先保留 `fe5bd8f` 取证，不要直接回退 placement。

## Mini xAI 出口回退

- Xray 配置备份：`~/xray/config.json.bak.h-xai-20260731-104049`。
- Mini Bot 环境备份：`~/local/h-platform-mini-bot/.env.bak.proxy-20260731-104252`。
- 回退时先停止 Mini Bridge/Runner，恢复上述两个备份，校验 Xray 配置并重启 Xray，再用
  `deploy/launchd/install-mini-bot.sh` 恢复服务。
- 回退后必须重新检查 `api.x.ai` 代理出口、控制面唯一租约和 AI 专家主动消息 ACK；不得只看进程在线。
