# Mini B2 · Lima 影子环境已就绪，待提交后正式割接

## 本轮完成

- Mini 的 Lima `h-b2` 从 POC 规格升级为 4 CPU / 8GiB / 100GiB。
- 移除 Lima 的 Host HOME mount；Guest 内无法直接看到 macOS HOME，代码和状态只经
  `limactl copy` 进入 VM 内盘。
- Guest 已安装并钉定：Node `v22.22.1`、Grok `0.2.118`、ai-memory `1.14.0`、
  bubblewrap `0.11.1`、lark-cli `1.0.71`。
- 新增环境转换器，将 macOS 绝对路径转换为 `/opt/h-platform/app` 与
  `/srv/h-platform/*`，同时把 Host loopback 出站地址转换为 `host.lima.internal`。
- 新增 systemd Bridge/Runner 单元，受 `/srv/h-platform/config/mini-b2-enabled`
  标记硬门控；影子阶段 marker 不存在，两个服务保持 inactive，不会抢长连接。
- 新增静止态同步、Host launchd、正式割接和回滚脚本；割接顺序固定为
  “原生空闲检查 → 停原生 → 静止态同步 → 启 VM Runner → 启 VM Bridge → 启 health tunnel”。
- 建立 Mini 站外回滚点：
  `/Users/rayman.chen/local/h-mini-b2-rollback-20260804-192317-pre-shadow`。

## 2026-08-04 真机证据

| 验收项 | 结果 |
|---|---|
| VM 资源 | 4C / 8GiB / 100GiB |
| Host HOME mount | 无 |
| bwrap 越界负例 | 外部文件在沙箱内不存在 |
| Host 出站 | npm/xAI 入口可达 |
| 记忆上游 | `host.lima.internal:11434` 200 |
| ai-memory 独立实例 | port 49500，projects API 200 |
| 记忆写查删 | `writeQueryDelete=true`，页面 10、MEMORY.md 3 |
| 正式 Grok Runner | `createGrokRunner + bwrap + FD secret` 通过，模型 `grok-4.5` |
| VM Bridge / Runner | inactive，marker absent |
| macOS 原生 Bot | 1/1 connected，queue/active/Outbox 全 0 |
| Mini A/B 测试 | 36/36（增加 B2 用例后） |

真实 Grok 探针只输出 `ok/model/replyChars`，不输出 prompt、回复或 access token。

## 当前没有执行的动作

- 没有停止 macOS 原生 Bridge/Runner。
- 没有启动 VM Bridge/Runner。
- 没有切换飞书长连接或控制面租约。
- 没有把未提交工作区作为生产版本对外宣称。

## 下一步

1. CC 选择性提交本轮 `deploy/lima/**`、B2 测试和两份文档，推送
   `origin/codex/h-mini-ab-poc`。
2. 用提交后的同一代码重新跑一次影子安装与 `verify-mini-b2-shadow.sh`，写 deploy meta。
3. 新建 `pre-cutover` 静止态回滚点，确认原生 queue/active/child/Outbox 全 0。
4. 执行 `cutover-mini-b2.sh --confirm-cutover`，失败立即执行 rollback。
5. 川哥在 AI 专家 Bot 发一条短任务，再发一条超过 120 秒的长任务。
6. 服务端同时核对唯一租约、TaskSessionLog、完成卡 messageId、记忆写查与 bwrap 越界负例。

正式割接前禁止清理当前 shadow 源目录和 VM `/srv/h-platform/rollback` 证据。

## 2026-08-04 21:12 首次割接门禁与修复

首次执行正式割接时，脚本已先停原生 Bridge/Runner，但 `launchctl bootout` 返回后任务仍短暂
存在于 launchd domain。随后 `sync-mini-b2-state.sh quiesced` 按设计 fail-closed，拒绝在
非静止态继续同步，VM Bridge/Runner 没有启动、`mini-b2-enabled` 没有创建。

自动回滚又暴露第二个顺序问题：原生任务已被 disable，旧安装器却先 `bootstrap`、后
`enable`，macOS 返回 `Bootstrap failed: 5: Input/output error`。现场使用“先 enable、再
bootstrap、最后 kickstart”的顺序恢复了原生 Runner、Bridge 和 ai-memory；恢复后 1/1
connected，queue、active、Runner children 与 Outbox 均为 0，确认没有双实例。

本轮根因修复：

- `cutover-mini-b2.sh`：每个 launchd job 在 bootout 后必须等到 `launchctl print` 确认消失，
  才允许进入 `quiesced` 同步。
- `install-mini-bot.sh`：原生 Runner/Bridge 必须先 enable 再 bootstrap。
- `ai-memory-provision-macos.sh`：ai-memory LaunchAgent 同样先 enable 再 bootstrap。
- `rollback-mini-b2.sh`：恢复时由新提交的影子源提供已修复脚本，原生部署根只提供旧数据与
  `.env`，避免回滚再次调用旧版安装器。
- 三条顺序均增加源码回归断言。

新的站外回滚点：
`/Users/rayman.chen/local/h-mini-b2-rollback-20260804-211127-pre-cutover`，53MB、2087 个状态文件，
含配置、LaunchAgent、用户状态、记忆、工作区、SHA256SUMS、影子验证和真实 Grok Runner 探针。

**禁止再使用提交 `5e1df249` 的旧割接脚本正式切换。** 必须先由 CC 提交上述修复、用新提交
重新部署影子代码，再重跑 shadow/Grok 探针后才能再次割接。

CC 在 `aba43b7e` 影子部署复核时进一步发现：回滚器若漏传 `PROJECT_ROOT`，仍会缺省回到
原生部署根并调用旧脚本。最终要求改为 fail-fast：`PROJECT_ROOT` 必填，缺失或缺恢复脚本时
必须在执行任何 launchctl/systemd 动作前退出。同时修复 `runner-worker-ipc` 的真实重连竞态：
客户端的 `connected=true` 只能在 socket 建立且全部 App 重新注册完成后出现；测试不再依赖
固定 `sleep 350ms`。

收口复验时又暴露两条仅在全量并发负载下出现的测试竞态，均未修改生产语义：
`runner-rpc` 的超时拒绝断言改为在请求发出后立即挂载，并等待 worker 真正开始后再测背压；
Runner worker 的任务级超时覆盖用例把 90ms fixture 的测试预算从 300ms 放宽到 3000ms，
避免全量并发调度延迟把“覆盖生效”误判成失败。最终全量 `npm test` 为 exit 0、
`not ok` 0、非零 `# fail` 0；`runner-rpc` 隔离 30/30、Runner worker 隔离 20/20、
Mini A/B 37/37。

## 2026-08-05 正式割接与真机验收

提交 `3ba27a555478` 的影子环境完成正式割接。macOS 原生 Bridge/Runner 已停用，Lima VM
内 Bridge/Runner 接管 AI 专家测试 Bot；owner Bot 仍只在 dev198。割接后唯一租约、行为契约、
Outbox、TaskSessionLog、ai-memory 和 bwrap 越界负例均通过。

主链路第一次启动暴露两条只在 VM 真跑时出现的问题：`/srv/h-platform` 根目录及 `audit`
父目录由 root 创建，Bridge 无法原子写 skill manifest；原生环境中的记忆 LLM loopback 地址被
原样带进 VM，导致 `127.0.0.1:11434` 指向 Guest 自身。现场修正目录属主与记忆地址后，服务
稳定且记忆请求返回 200。本次已把两项修复固化到 bootstrap 与 env renderer，并增加回归断言。

同时加固割接与重装：`cutover-mini-b2.sh` 现在和 rollback 一样强制显式 `PROJECT_ROOT`，影子
重装的 `rsync --delete` 会保留 `.deploy-meta.json`，避免版本证据被静默删除。

用户从飞书发送的长任务在 120 秒后转后台，最终于 255 秒完成；会话底部出现新的完成卡，
TaskSessionLog 完整记录 accepted、background_yielded、delivery_started、delivery_acked 和
task_completed，飞书返回独立完成消息 ID。Mini B2 的正式割接与 B3 长任务链路据此验收通过。
