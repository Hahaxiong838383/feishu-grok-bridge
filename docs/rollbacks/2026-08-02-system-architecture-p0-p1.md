# 系统架构 Tab P0/P1 回滚记录

## 变更前基线

- 分支：`codex/h-mini-ab-poc`。
- Git 基线：`91193110b85c70367d7d069648d3031bd6b38d2b`。
- 建立时间：`2026-08-02 17:08:11 +0800`。
- 当前架构 Tab 原型尚未提交；为避免后续 P0/P1 改造覆盖已有原型，已对 7 个既有文件建立独立归档。新增的 Architecture Registry 在回滚时单独删除。
- 归档：`~/local/h-platform-rollbacks/20260802-170811-system-architecture-p0-p1-pre.tar.gz`。
- SHA256：`b996185229001b9ef97d8d49fe64943378cd9180a2c1857eda85cd4c7d68e2c9`。
- 归档权限：`0600`；归档位于部署目录和 Git 仓库之外，不进入部署 manifest。
- 版本文件补充备份：`~/local/h-platform-rollbacks/20260802-system-architecture-version-pre.mjs`。
- 版本文件补充备份 SHA256：`69a4387749f5d14bbf52e300513e611f1d8f77a7096b0695f44f52ad04b3734b`。

## 归档范围

- `control-plane/lib/html.mjs`
- `control-plane/server.mjs`
- `control-plane/test/pages.test.mjs`
- `control-plane/test/runtime-endpoints.test.mjs`
- `control-plane/lib/architecture-snapshot.mjs`
- `control-plane/test/architecture-snapshot.test.mjs`
- `package.json`

架构实现完成后按功能发布规则把 `control-plane/lib/version.mjs` 从 `v1.37.1`
升级为 `v1.38.0`；该文件使用上面的补充备份独立回滚。

以下文件为本轮新增，归档中不存在；执行文件级回滚时必须删除：

- `control-plane/lib/architecture-registry.mjs`

以下既有运行产物不属于本轮代码变更，未纳入归档、不得删除或覆盖：

- `deploy/dev198/ai-memory-llm-proxy/__pycache__/`
- `workspace/.acceptance/`

## 文件级回滚

先停止继续编辑，不使用 `git reset --hard`，再从仓库根目录执行：

```bash
archive="$HOME/local/h-platform-rollbacks/20260802-170811-system-architecture-p0-p1-pre.tar.gz"
test "$(shasum -a 256 "$archive" | awk '{print $1}')" = \
  "b996185229001b9ef97d8d49fe64943378cd9180a2c1857eda85cd4c7d68e2c9"
tar -xzf "$archive" -C .
rm -f control-plane/lib/architecture-registry.mjs
version_backup="$HOME/local/h-platform-rollbacks/20260802-system-architecture-version-pre.mjs"
test "$(shasum -a 256 "$version_backup" | awk '{print $1}')" = \
  "69a4387749f5d14bbf52e300513e611f1d8f77a7096b0695f44f52ad04b3734b"
cp "$version_backup" control-plane/lib/version.mjs
```

恢复后必须运行：

```bash
node --check control-plane/server.mjs
node --test control-plane/test/architecture-snapshot.test.mjs \
  control-plane/test/pages.test.mjs \
  control-plane/test/runtime-endpoints.test.mjs
npm test
```

## 发布后回滚

若后续由 cc 收口成独立提交，优先对该提交执行 `git revert <commit>`，禁止在 dev198、Mini
或包含 owner 活文件的工作区执行 `git reset --hard`。回滚后只重启控制面；本轮不修改 Bridge、
Runner Worker、用户数据、TaskSessionLog、Delivery Outbox 或租约。

## 回滚触发条件

- 管理台其他 Tab、按钮或脚本出现失效。
- 多租户管理核心未展示 Person / Bot / BYOS 订阅、统一行为契约、唯一租约、公平调度与隔离送达的真实代码链路。
- 多站点上报的 `behaviorContractVersion` 不一致，却仍显示全租户行为正常。
- 架构画板无法缩放、平移、复位或点击节点。
- 架构页泄露用户、App、凭据、内部地址或私有路径。
- 未上报、仅有代码接线的节点显示为正常。
- SSE 断开后没有轮询兜底，或刷新导致页面持续抖动。
- 页面产品文案未统一使用“H 引擎”，或出现不应公开的网络出口实现。
- 专项测试、页面脚本语法门或全量 `npm test` 任一失败。
