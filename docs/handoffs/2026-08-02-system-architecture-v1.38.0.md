# H 平台“系统架构”Tab v1.38.0 · cc 收口交接

> 时间：2026-08-02 18:28 CST  
> 仓库：`/Users/rayman.chen/mycc/2-Projects/feishu-grok-bridge`  
> 分支：`codex/h-mini-ab-poc`  
> 基线：`91193110b85c70367d7d069648d3031bd6b38d2b`  
> 状态：本地实现和自检完成；**尚未提交、推送或部署**。Git 收口权归 cc。

## 1. 本轮目标

管理台新增“系统架构”Tab，用真实代码名称、人话说明和匿名运行态展示 H 平台完整白盒机制，
同时把多租户管理作为核心链路展示。涉及原 Grok Build 的产品文案统一写“H 引擎”；不提及
网络出口实现，不泄露用户/App 标识、凭据、内部地址或私有路径。

## 2. 已实现功能

- 28 个真实架构节点、38 条链路、18 类通讯协议。
- 画板缩放、拖拽、适配、复位、节点详情和链路筛选。
- `GET /admin/api/architecture` 快照接口。
- `GET /admin/api/architecture/events` SSE 被动更新；服务端 5 秒检测变化。
- 页面可见时 30 秒轮询兜底，隐藏时 120 秒；SSE 断开显示降级状态。
- 多租户管理 8 阶段：开通生命周期、身份归属、BYOS 与凭据、统一行为契约、唯一租约、
  公平并发/容量、工作区/执行隔离、TaskSessionLog/Outbox/恢复主动送达。
- dev198/Mini `behaviorContractVersion` 不一致、缺报或过期时显示告警。
- 版本从 `v1.37.1` 升为待发布的 `v1.38.0`。

## 3. 必须选择性提交的 10 个文件

1. `control-plane/lib/architecture-registry.mjs`
2. `control-plane/lib/architecture-snapshot.mjs`
3. `control-plane/lib/html.mjs`
4. `control-plane/lib/version.mjs`
5. `control-plane/server.mjs`
6. `control-plane/test/architecture-snapshot.test.mjs`
7. `control-plane/test/pages.test.mjs`
8. `control-plane/test/runtime-endpoints.test.mjs`
9. `package.json`
10. `docs/rollbacks/2026-08-02-system-architecture-p0-p1.md`

本交接文档也应一并提交：

11. `docs/handoffs/2026-08-02-system-architecture-v1.38.0.md`

## 4. 严禁夹带或触碰

- `deploy/dev198/ai-memory-llm-proxy/__pycache__/`
- `workspace/.acceptance/`
- 任意 `.env`、token、飞书凭据、用户数据、网络节点参数。

提交前先看完整 `git status --short --branch`，只对上面 11 个文件逐项 `git add -- <path>`，
禁止 `git add .`、`git add -A`、清理工作区或 `git reset --hard`。

## 5. Codex 已完成的本地验收

- 架构/页面专项：52/52。
- Runtime：15/15。
- 完整 `npm test`：exit 0。
- 静态渲染：28 节点、38 连线、18 协议、8 个多租户阶段。
- 页面脚本语法门：通过。
- `git diff --check`：通过。
- 脱敏检查：不展示用户/App 标识、凭据、内部地址、私有路径、网络出口实现或
  “Grok Build”产品名。

以上是交接前证据，cc 提交前必须在自己的现场重新运行，不能直接引用为最终验收。

## 6. 回滚证据

- 主归档：`/Users/rayman.chen/local/h-platform-rollbacks/20260802-170811-system-architecture-p0-p1-pre.tar.gz`
- SHA256：`b996185229001b9ef97d8d49fe64943378cd9180a2c1857eda85cd4c7d68e2c9`
- 版本备份：`/Users/rayman.chen/local/h-platform-rollbacks/20260802-system-architecture-version-pre.mjs`
- SHA256：`69a4387749f5d14bbf52e300513e611f1d8f77a7096b0695f44f52ad04b3734b`

发布前还要在 aliyun-hk 对 `/srv/h-control/app` 做一份新的站外备份，并记录哈希、属主、
线上版本和服务启动时间。详细文件级回滚见
`docs/rollbacks/2026-08-02-system-architecture-p0-p1.md`。

## 7. 当前线上事实

交接时 aliyun-hk：

- `h-control` active。
- 版本仍为 `v1.37.1`。
- `/srv/h-control/app/lib/architecture-registry.mjs` 不存在。
- 线上 HTML 没有 `data-tab="architecture"`。

所以当前浏览器没有“系统架构”Tab 是因为尚未部署，不是缓存。

## 8. cc 收口顺序

1. 核对分支、基线、远端和工作区，发现并发新改动先停手，不覆盖。
2. 复跑专项、Runtime、完整测试、页面脚本语法门、`git diff --check` 和脱敏扫描。
3. 只暂存第 3 节的 11 个文件，检查 staged diff 无夹带。
4. 独立提交并推送 `origin/codex/h-mini-ab-poc`，不合并 `main`。
5. 部署前备份 aliyun-hk `/srv/h-control/app` 到部署根之外。
6. 只同步控制面代码：
   - `control-plane/server.mjs` → `/srv/h-control/app/server.mjs`
   - `control-plane/lib/` → `/srv/h-control/app/lib/`
   - `control-plane/test/` → `/srv/h-control/app/test/`
7. 保留远端 `/srv/h-control/.env`、`/srv/h-control/data` 和 `node_modules`，修复属主
   `h-control:h-control`。
8. 在远端运行控制面测试，成功后重启 `h-control`。
9. **不重启** dev198/Mini Bridge 或 Runner Worker。
10. 做公网真实验收和原页面回归；失败按回滚文档恢复控制面并重启。

## 9. 上线验收门

- 公网显示 `v1.38.0`。
- 左侧出现“系统架构”，点击后画板可缩放、拖拽、适配、复位和查看节点详情。
- `/admin/api/architecture` 返回有效快照。
- SSE 能连接；断开时页面显示轮询兜底且数据继续刷新。
- 28 节点、38 链路、18 协议和多租户 8 阶段可见。
- 多租户指标使用匿名聚合；`behaviorContractVersion` 漂移能报警。
- 总览、恢复、站点性能、用户、Skills、部门页面和主要按钮无回归。
- 页面不出现用户/App 标识、凭据、内部地址、私有路径、网络出口实现或“Grok Build”。
- 最终报告必须同时给出 Git commit、远端分支、生产版本、服务状态、API/SSE、页面截图/浏览器
  证据和回滚点，不能只报测试通过。

## 10. 共享记忆与 Skill 的独立 Git 收口

本轮除 Bridge 仓外还更新了两个独立 Git 边界，cc 必须分别检查、选择性提交和推送，不能在
Bridge 提交里寻找它们：

### `.mycc-global` 共享记忆仓

仓库：`/Users/rayman.chen/.mycc-global`

只提交：

- `0-System/RECENT_EVENTS.md`
- `0-System/memory-items.md`
- `0-System/task-log.md`

注意：从该仓根看到的相对路径是 `RECENT_EVENTS.md`、`memory-items.md`、`task-log.md`；
`mycc/0-System` 是指向这里的符号链接。当前另有 `recall-log.jsonl`、`status.md` 并发改动，
本轮禁止夹带或覆盖。并且这三个共享记忆文件本身也已有其他并发未提交 hunk，**禁止整文件
`git add`**；必须用 `git add -p` 或临时 index 只暂存下列锚点对应的新增段落：

- `RECENT_EVENTS.md`：标题 `2026-08-02 18:28 CST · 管理台“系统架构”Tab 本地完成，待 cc 发布`。
- `memory-items.md`：从“本地实现、Git 提交、远端推送、生产部署、用户可见是五个独立状态”
  开始的 5 条 H 平台记忆。
- `task-log.md`：时间为 `2026-08-02 18:28`、任务类型为 `H平台/系统架构` 的一行。

暂存后用 `git diff --cached --check` 和 `git diff --cached` 逐行确认，其他 hunk 继续留在工作区。

### `mycc` 主仓

仓库：`/Users/rayman.chen/mycc`

只提交：

- `.claude/skills/h-platform-ops/SKILL.md`

当前另有以下并发改动，本轮禁止夹带：

- `.claude/skills/evomap-assets/ranked-top3.json`
- `.claude/skills/evomap-assets/trending-top3.json`
- `.claude/skills/scheduler/history.md`

### Codex 辅助记忆

已按 Codex 记忆扩展规则写入：

- `/Users/rayman.chen/.codex/memories/extensions/ad_hoc/notes/20260802-1828-h-system-architecture-v138.md`

这是记忆摄取输入，不要求塞入上述任一仓库提交，也禁止为提交方便搬动文件。
