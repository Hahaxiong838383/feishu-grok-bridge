# v1.29.0 P0 回滚记录

## 变更范围

- `lib/task-session-log.mjs`
- `bridge.mjs`
- `control-plane/lib/file-mutation-queue.mjs`
- `control-plane/lib/memory-manage-store.mjs`
- `control-plane/lib/version.mjs`
- 对应测试与 `package.json`

## 兼容边界

- TaskSessionLog 是旁路日志，既有 trace、background registry、session queue、Runner 和交付函数保持原逻辑。
- owner 没有 uid，TaskSessionLog 自动 no-op，维持 owner 零影响。
- 新日志文件没有任何旧代码消费者，回滚旧版本无需删除日志。
- per-file queue 只改变同一 ops 文件的并发顺序，不改变 API 返回结构。

## 生产回滚

部署前在 dev198 保存精确备份目录与 `SHA256SUMS.before`；控制面在 aliyun-hk 保存 `/srv/h-control/backups/<timestamp>`。

### 2026-07-28 部署基线

- Git 基线：`HEAD=origin/main=955b6d5dc27ae5bcddfe63b11054c3eb78f3bb95`。
- Bridge 备份：`/home/chuan/.h-rollbacks/feishu-grok-bridge/20260728-143959-p0`。
- Bridge 服务基线：PID `506824`，启动时间 `2026-07-28 11:41:53 CST`，重启计数 `0`。
- 控制面备份：`/srv/h-control/backups/20260728-143959-p0`。
- 控制面服务基线：PID `170198`，启动时间 `2026-07-28 12:58:53 CST`，重启计数 `0`，版本 `v1.28.0`。

变更前 SHA-256：

| 文件 | SHA-256 |
|---|---|
| `bridge.mjs` | `1d85fba29c0a79aca37532db27a5088b198f434b21ab0154aac508e32ab81ee3` |
| `package.json` | `42367dd18aead09d854862342103dbef029d6a7a9adcb5f6659ac7d681a95fa9` |
| `control-plane/lib/memory-manage-store.mjs` | `726fd5d0c13403b448810bb0fd2243f67908f81008222129227a1f4031d95024` |
| `control-plane/lib/version.mjs` | `af386dd66a394cb0e7e5cb4b59c817302666b496d5ce4e48dc8757eca7a38dc0` |

以下文件在部署前不存在，回滚时应删除：

- `lib/task-session-log.mjs`
- `test/task-session-log.test.mjs`
- `control-plane/lib/file-mutation-queue.mjs`
- `control-plane/test/memory-manage-concurrency.test.mjs`
- `docs/rollbacks/2026-07-28-p0-task-session-log.md`

出现以下任一情况立即回滚：

- Bridge 或控制面测试失败；
- 任一 Bot 无法连接；
- memory ops 出现 JSON 解析错误或 pending 数异常；
- 日志出现持续 `task-session-log append fail`；
- `/health` 的错误字段新增异常。

步骤：

1. 恢复备份中的精确文件，并删除 `ABSENT.before` 中记录的新文件；
2. 运行 `node --check` 与全量测试；
3. 重启对应服务；
4. 核对 Bot 数、connected、error、源码哈希；
5. 保留 `task-session-log.v1.jsonl`，旧版本不会读取它。
