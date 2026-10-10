# 产品专家 unknown model id 排查与启动期恢复交接

## 当前状态与边界

- 分支为 `main`，排查基线与 dev198 生产同为 `2035a53007d678828a534813a12f47d766ac60c3`，不再使用早期 Mini PoC 分支。
- 产品专家实际运行在 dev198，用户显式选择 `grok-4.7`；本轮没有修改用户模型、切换线路、轮换凭据、清空会话或重启服务。
- 线上错误已经自行恢复；本地防复发改动尚未提交、推送或部署，不能把线上恢复当成新代码已上线。
- Mini 仍按既有搁置决策保留原版本。本轮不升级、不回迁、不割接 Mini。

## 根因证据（2026-10-09，北京时间）

1. 09:30:46 产品专家任务以 `grok-4.7` 起跑；Runner 自动解析到更新后的 Grok CLI `1.0.50`，没有继续使用旧 `1.0.40` 二进制。
2. 09:30:51 Grok 开始拉取模型目录，日志为 `had_real_catalog=false / model_count=2`；09:30:56 记录 `model catalog refresh failed`，随后记录 retry scheduled。此时 `has_auth=true / is_expired=false`，不是本地凭据过期。09:31:05 新进程已经读到完整的 4 项目录。
3. 09:31:04 CLI 校验显式模型时报 `Couldn't set model 'grok-4.7': ... unknown model id`。平台通用 resume 失败路径立即使用同一会话尝试 `-s`，随后撞会话占用；原始目录错误被保留并在 09:31:09 送达失败卡。
4. 09:31:25 下一条用户任务重新启动，CLI 先加载旧默认，随后日志明确 `model changed = grok-4.7`；09:32:34 任务正常完成。`task_begin.model`、`task_end.model` 均为 `grok-4.7`。
5. 只读回查的真实 `models_cache.json` 已包含 `grok-4.7`，且该模型走订阅 `cli-chat-proxy` 路径。

能够确认的是模型目录初始化失败导致启动校验误报，不能从此推断“4.7 下架”、订阅欠费、长期凭据失效或具体网络链路故障。因此没有降级模型或要求用户重绑。

## 本地修复

### 启动前目录证据

Runner 只读取当前租户（owner 则为当前 HOME）的模型目录，记录本次显式模型是否曾存在。缺少该证据时，不把任意无效模型自动当作临时目录故障。

### 启动期有界恢复

- 仅接受 `exit=1`、零 stdout、stderr 开头精确匹配当前显式模型的 CLI 参数校验错误。
- 必须有该模型的缓存存在性证据；已追探到明确上游鉴权/额度失败时不进入恢复。
- 等待 3 秒后最多重新启动一次，保持原始 `-m`、prompt、`-r/-s` 和会话 ID 不变。
- 恢复等待计入原剩余预算；预算耗尽或用户停止时不再启动。
- 持续失败返回 `MODEL_CATALOG_UNAVAILABLE`，展示中文故障说明，不让用户执行宿主 CLI 命令。
- 模型选择失败不再进入通用 `-s` 派生重放，不 mint、不归档、不重置会话。
- 普通成功任务不额外启动。已经有正文输出或业务报错仅提及同款字符串，不满足启动期恢复条件。

### 版本

- 本地待发布控制面版本：`v1.69.1`。
- 本地待发布行为契约：`2026-10-09.1`。
- 新增的行为测试已加入 `npm test` 的 `test:uncovered-batch`，禁止依赖一个不入全量的“专项绿”。

## 测试与负向验证

新增测试真调用 `createGrokRunner.runGrok`，存根只有外部 CLI 进程；断言启动次数、模型参数、resume/new-session 参数、会话映射、中文错误分类和用户停止。

覆盖临时恢复、持续失败、恢复时派生的旧会话锁、无目录证据、已有正文、非启动报错、明确 401、等待期间停止、剩余预算不足和正常成功，共 11 条新增行为测试。

负向注入分别关闭恢复、stdout 闸门、错误前缀闸门、缓存证据闸门、明确鉴权证据闸门、停止闸门、预算闸门、阻止通用会话重放的闸门和根因保留，共 9 处。每处对应的具体测试均变红、退出码为 1，并逐文件 SHA256 还原一致。负向注入只在本地进行，不故意破坏生产目录或上游凭据。

本轮真机主动验证使用既有 proactive acceptance 入口。它要求至少两项 probe，因此两项均固定到同一个产品专家 Bot、同一位绑定用户、同一 `grok-4.7`；不向其他租户发送消息。只验通道与 ACK 时 `expectText` 为空，不把正文措辞当送达判据。

### 最终本地结果

- 相关专项 `46/46`，其中新增行为测试 `11/11`。
- 最后一次完整 `npm test` 退出码 0，`1525 pass / 0 fail`；19 个 TAP 子套件 skipped 均为 0。
- 全量已实际跑到新恢复/根因保留用例；其中 `test:uncovered-batch` 为 `518/518`、Mini A/B 为 `65/65`。
- 5 个相关 MJS 文件逐文件语法检查通过，`git diff --check` 通过。
- 9 项负向注入证据在本机临时日志；最终 Runner SHA256 与负向注入还原基线相同。

### 真机验收结果（09:54:52 收口）

- 请求 `product-model-20261009-1791510812184`，状态 `completed`，两项 probe 均 `ok=true` 且取得不同的真实飞书 message ID。
- 两条任务 `task_begin.model == task_end.model == grok-4.7`；分别约 9.6 秒、79.3 秒完成。
- 同一产品专家租户的 TaskSessionLog 中有 2 条 `delivery_acked` 与 2 条后续 `task_completed`，飞书 message ID 与验收结果一致。
- 完成后 dev198 `18/18` App connected、产品专家 `lastError=null`、Outbox pending/retrying 均为 0。
- Bridge PID `3754860`、Runner PID `3755282` 与排查前相同，本轮没有部署或重启。
- 这是现役旧代码上对“当前模型/通道已恢复”的真实验收，不是新恢复分支已上线的证明。

## CC 一次性收口

精确提交以下文件，不提交其他修改：

```text
lib/grok-runner.mjs
lib/task-failure.mjs
lib/bot-behavior-contract.mjs
control-plane/lib/version.mjs
package.json
test/grok-model-catalog-recovery.test.mjs
docs/handoffs/2026-10-09-grok-model-catalog-recovery.md
```

1. 先核对实时分支、工作区归属、远端与生产版本，不能按历史 PoC 分支部署。
2. 重跑新增专项、`npm run test:uncovered-batch`、`npm run test:mini-ab`、`npm test`、逐文件语法检查和 `git diff --check`；分别保存退出码与 skipped 数。
3. 一次提交并推送 `main`，建议标题 `fix(grok): recover transient model catalog startup failures`。
4. 共享库部署必须走 `WORKER_RESTART_NOW=1 ops/deploy-sites.sh dev198`。必须由在途与静默闸门放行，禁止裸重启、`FORCE_RESTART` 或覆盖活动进程源码后冒充生效。
5. 控制面版本文件若随本轮上线，按既有子树部署和 release attest 流程更新版本；不要从本地文件推出公网已更新。
6. 发布后重新做产品专家真实任务验收，核对请求的模型、实际 model changed、任务终态与飞书 message ID；所有 dev198 App 行为契约应一致。
7. 不为上线本轮小修复重建 Mini VM，不改 owner 的归属、用户工作区、记忆或凭据。

## 回滚

- 发布前保留站外代码备份和实际部署版本记录。
- 回退本次 Runner、失败分类和契约到上一提交，仍走安全部署闸门并双重启；控制面版本同步回退。
- 没有新持久数据格式，不需要删除模型缓存、会话、记忆、Outbox 或用户资料。
- 回滚后确认产品专家仍显式使用 `grok-4.7`；回退的是恢复逻辑，不是模型选择。

## 未完成项

- 本地恢复分支未部署。
- 没有在生产故意制造模型目录断网；自动恢复的负例是本地故障注入，不是生产实故障验收。
- CC 提交 SHA 与新恢复分支的发布后真机验证仍待收口，不使用当前旧代码验收替代。
