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
