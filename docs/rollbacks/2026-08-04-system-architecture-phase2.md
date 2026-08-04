# 2026-08-04 · 系统架构 Tab 二阶段回滚记录

## 变更前基线

- 分支：`codex/h-mini-ab-poc`
- 基线提交：`6fb65da01b5809e41e9c0cbe0218a2c5ac56567d`
- 控制面现有架构契约：`schemaVersion=4`
- 本记录建立时尚未部署、未重启、未修改 Bot 执行链或飞书 Base。
- 已确认存在但不得提交、删除或清理的运行产物：
  - `deploy/dev198/ai-memory-llm-proxy/__pycache__/`
  - `ops/__pycache__/`
  - `output/`
  - `workspace/.acceptance/`

## 本次目标

在不改变现有 38 条正交避障连线、节点上下游高亮、缩放拖拽、SSE 与 30/120 秒轮询兜底的前提下，为“系统架构”Tab 增加：

1. 注册表、代码文件、关键路由和实时服务的漂移检查；
2. 仅在架构 revision 变化时保存的脱敏历史；
3. 当前版本与上一个版本的可读 Diff；
4. 首次出现、恢复和冷却去重的持久化告警审计；
5. 管理台可见的漂移、告警、历史与变化说明。

## 允许修改范围

- `control-plane/lib/architecture-registry.mjs`
- `control-plane/lib/architecture-snapshot.mjs`
- `control-plane/lib/architecture-drift.mjs`（新增）
- `control-plane/lib/architecture-history-store.mjs`（新增）
- `control-plane/lib/html.mjs`
- `control-plane/server.mjs`
- `control-plane/test/architecture-*.test.mjs`
- `control-plane/test/pages.test.mjs`
- `package.json`（仅当新测试无法被现有套件覆盖时）
- 本回滚记录、路线图、交接与共享记忆文件

禁止触碰：Bridge、Runner Worker、租约、队列、Delivery Outbox、租户工作区、用户记忆正文、订阅凭据和 owner 活文件。

## 数据与安全边界

- 历史文件只保存脱敏架构摘要，不保存用户姓名、uid、App ID、open_id、消息、Prompt、凭据、内网地址或宿主私人绝对路径。
- 持久化目录由控制面 `DATA_DIR` 派生；文件权限必须为 `0600`，写入必须使用同目录原子 rename。
- 历史有限保留；revision 未变化不得重复写入。
- 页面和日志不得出现代理实现、Token、用户/App 标识、内网地址或管理员私人路径。
- 漂移检查失败必须“可见但不致命”：不得因为架构检查器自身异常阻断管理台、Bot、租约或执行链。

## 回滚方法

优先由 cc 对本次独立收口提交执行 `git revert <commit>`。禁止在生产站点或包含 owner 活文件的工作区执行 `git reset --hard`。

若尚未形成独立提交，可将允许修改范围中的既有文件恢复到基线，并删除本次新增模块与测试：

```bash
git restore --source=6fb65da01b5809e41e9c0cbe0218a2c5ac56567d -- \
  control-plane/lib/architecture-registry.mjs \
  control-plane/lib/architecture-snapshot.mjs \
  control-plane/lib/html.mjs \
  control-plane/server.mjs \
  control-plane/test/architecture-snapshot.test.mjs \
  control-plane/test/architecture-routing.test.mjs \
  control-plane/test/pages.test.mjs \
  package.json
rm -f \
  control-plane/lib/architecture-drift.mjs \
  control-plane/lib/architecture-history-store.mjs \
  control-plane/test/architecture-drift.test.mjs \
  control-plane/test/architecture-history-store.test.mjs
```

回滚代码时默认保留控制面数据目录中的架构历史和告警审计；旧代码不会读取它们。只有确认数据文件损坏且管理员明确批准时，才在停止控制面后另存当前文件并移除，禁止自动覆盖或清空审计。

## 发布顺序

本阶段只部署控制面：

1. 部署前再次确认 dev198 与 Mini 的活跃任务、队列、Outbox 和租约没有异常；
2. 备份 `/srv/h-control/app` 本次涉及文件与控制面架构状态文件；
3. 先做远端语法检查和专项测试，再重启 `h-control`；
4. 回读 `/healthz`、`/admin/api/architecture` 和 SSE；
5. 不重启 Bridge 或 Runner Worker，除非最终 diff 实际修改了共享执行面文件（本计划禁止）。

## 验收门

1. 注册表重复 ID、悬空依赖、未登记协议、空代码路径均能被专项测试命中。
2. 已登记代码缺失、关键实际文件未登记、关键路由缺失与服务状态不一致均能形成脱敏漂移项。
3. revision 不变时历史条数不增长；变化后只新增一条，写后文件为 `0600`。
4. Diff 能区分组件新增/删除/状态变化、协议变化、代码路径变化和漂移变化。
5. 同一告警重启后不重复轰炸；首次出现、恢复和冷却后的再次出现均有审计记录。
6. 管理台架构画板原有连线、关联高亮、缩放拖拽、SSE 和轮询行为不回归。
7. 页面所有 `<script>` 块语法通过，`git diff --check` 通过，完整 `npm test` 退出码为 0。
8. 反向扫描不出现代理实现、Token、用户/App 标识、内网地址和管理员私人绝对路径。

## 回滚触发条件

- 管理台或“系统架构”Tab 无法打开；
- SSE 持续重连、控制面 CPU/磁盘写入异常增长；
- revision 未变化仍持续写历史或重复告警；
- 页面、历史、日志或 API 暴露租户标识、凭据、内网地址或私人路径；
- 画板连线、高亮、拖拽缩放回归；
- 部署导致 Bot、租约、队列、Outbox、记忆或主动完成卡出现异常。
