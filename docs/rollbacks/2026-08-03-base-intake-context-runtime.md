# 2026-08-03 · Base Intake 验收门与上下文运行信息修复

## 修复前基线

- 分支：`codex/h-mini-ab-poc`
- 基线提交：`246786945568648bc4635d7e1ebd75a1afc62722`
- 生产变更：本记录建立时尚未部署、未重启、未修改飞书 Base。
- 不触碰的运行产物：
  - `deploy/dev198/ai-memory-llm-proxy/__pycache__/`
  - `ops/__pycache__/`
  - `output/`
  - `workspace/.acceptance/`

## 问题与根因

### 管理台上下文显示宿主私人路径

`lib/context-report.mjs` 用执行站宿主机的 `HOME` 拼出引擎二进制路径，再把它当成租户上下文上报。实际 bwrap 租户看到的是 `/opt/grok/grok`、`/opt/kimi/kimi` 或 `/opt/bun/bin/omp`，`/home/chuan` 在租户沙箱内物理不可达；Mini native 也不应把管理员私人目录展示为租户路径。

### Base Intake 可把不合格回复作为成功送达

`lib/base-intake-worker.mjs` 只检查真实 Runner 是否返回 `message_id`，没有在成功卡发送前校验验收码、必需事实、敏感标识、绝对路径和外部写入。`bridge.mjs` 虽已采集 lark-cli 调用审计，但只追加事实行，没有提供给 Base Intake 做确定性拒绝。

## 计划修改范围

- `lib/context-report.mjs`
- `bridge.mjs`
- `lib/base-intake-worker.mjs`
- `lib/base-intake-policy.mjs`（新增）
- `lib/control-client.mjs`
- `control-plane/server.mjs`
- `control-plane/lib/html.mjs`
- `lib/bot-behavior-contract.mjs`
- 对应专项测试与行为契约文档

## 回滚方法

提交后由 cc 记录实际提交 SHA。若上线后出现 Bot 掉线、Base Worker 误阻断、上下文报告无法推送或控制面接口异常：

1. 停止继续认领 Base 新任务，保留当前 state、TaskSessionLog、Delivery Outbox 和审计表，不删除证据。
2. 将上面“计划修改范围”中的文件恢复到基线提交：

   ```bash
   git restore --source=246786945568648bc4635d7e1ebd75a1afc62722 -- \
     lib/context-report.mjs bridge.mjs lib/base-intake-worker.mjs \
     lib/control-client.mjs control-plane/server.mjs control-plane/lib/html.mjs \
     lib/bot-behavior-contract.mjs docs/all-bot-behavior-contract.md
   rm -f lib/base-intake-policy.mjs
   ```

3. 同时恢复本次新增或修改的专项测试；不要运行 `git reset --hard`，不要覆盖 owner 工作区和并发未提交内容。
4. 按生产顺序重启控制面、dev198 的 bridge + runner-worker、Mini 的 bridge + runner-worker。
5. 回滚后核对：两站 `/healthz`、所有 App connected、行为契约唯一、队列/Outbox/活跃任务回到 0；Base 未完成记录保持可解释状态。

## 发布后验收边界

- 所有租户的管理台上下文不得再出现 `/home/chuan`、`/Users/<管理员>` 等宿主私人路径。
- bwrap 租户显示租户内真实入口；native 租户显示站点共享 H 引擎与隔离模式，不展示宿主绝对路径。
- Base Intake 缺验收码、缺可信运行事实、输出内部标识/绝对路径、只读任务发生写入或非飞书任务调用 lark-cli 时，只能发送失败卡并回填“被阻塞”，不得发送成功卡。
- 合格结果仍须经过真实 Runner、TaskSessionLog、Delivery Outbox、飞书 `message_id` 和 Base 回读闭环。

## 本地收口结果（2026-08-03）

- 管理台上下文根因已修复：旧实现把执行站宿主机引擎路径当成租户上下文；新实现按租户运行环境登记 `executionSite`、`runtime` 与租户可见入口。
- bwrap 租户只显示 `/opt/grok/grok`、`/opt/kimi/kimi`、`/opt/bun/bin/omp`；Mini native 只显示“站点共享 H 引擎（native）”。
- 控制面入库与前端展示均对 `entry/bin` 做宿主私人路径兜底过滤，旧快照也不会继续显示 `/home/chuan` 或管理员 Mac 路径。
- Base Intake 验收门补齐内部地址识别，覆盖 `10/8`、`127/8`、`192.168/16`、`172.16/12`；不合格结果不能进入成功 Outbox。
- 专项综合测试：`91/91` 通过。
- `bridge.mjs`、Base Intake、上下文报告、控制面服务及页面模板语法检查通过。
- 页面每个 `<script>` 块解析门通过；`git diff --check` 通过。
- 完整 `npm test` 退出码为 0。
- 未执行 commit、push、部署、重启或飞书 Base 写入；上面列出的运行产物保持未跟踪且未触碰。
