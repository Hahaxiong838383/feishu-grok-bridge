# 2026-08-04 上下文报告按引擎判定回滚记录

- 分支：`codex/h-mini-ab-poc`
- 基线：`bfe24ac7c2fea09ddb71f1fb7968066d3b8e1961`
- 范围：上下文装配报告、控制面白名单、管理台/用户页展示与对应测试
- 当前状态：本地实现与测试完成；未提交、未推送、未部署。

## 目标与边界

本轮只修复“不同引擎共用全部 marker 清单”造成的假缺失：

- Grok 只检查 `.grok/AGENTS.md` 中当前 harness 真正要求的块；
- Kimi/OMP 只检查 `workspace/AGENTS.md` 中当前 harness 真正要求的块；
- SOUL、全局约定、工作区约定、积累规则额外展示真实注入通道；
- 真正必备块缺失仍显示故障，不把所有缺失无条件隐藏。

本轮不改 Bridge 任务执行、Runner、租约、队列、Delivery Outbox、订阅凭据、
用户配置正文或记忆正文。

## 涉及文件

- `lib/context-report.mjs`
- `control-plane/server.mjs`
- `control-plane/lib/html.mjs`
- `test/context-report-engine.test.mjs`
- `control-plane/test/pages.test.mjs`

## 回滚方法

cc 形成独立提交后，优先执行：

```bash
git revert <本次独立提交 SHA>
```

若尚未提交，可只恢复本轮文件，禁止使用 `git reset --hard`：

```bash
git restore --source=bfe24ac7c2fea09ddb71f1fb7968066d3b8e1961 -- \
  lib/context-report.mjs \
  control-plane/server.mjs \
  control-plane/lib/html.mjs \
  test/context-report-engine.test.mjs \
  control-plane/test/pages.test.mjs
rm -f docs/rollbacks/2026-08-04-context-report-engine-blocks.md
```

## 部署与回滚顺序

本轮同时改执行面报告生成和控制面展示：

1. 部署前分别备份控制面和两个执行站点的本轮文件；
2. 先部署并重启控制面；
3. 再部署 dev198 与 Mini；共享执行面文件变化时 Bridge + Runner Worker 双重启；
4. 让各引擎至少完成一轮任务，触发新报告上报；
5. 回读管理台用户上下文，确认报告采集时间已刷新后再验收。

回滚时反向执行：恢复两个执行站点并双重启，再恢复控制面并重启。回滚不删除
已保存的上下文快照；新字段被旧页面忽略即可。

## 验收门

1. Grok 报告不出现 `h-soul/h-global/h-mem/h-rules/h-feishu-docs` 假缺失；
2. Grok 缺少 `h-mem-scope` 等真必备块时仍明确报警；
3. Kimi/OMP 不因缺少 `ai-memory/h-identity/h-mem-scope` 的 Grok marker 报故障；
4. 管理台展示四源配置的存在、字符数和真实注入通道；
5. 用户页在 Grok/Kimi/OMP 下都能找到正确的托管文件，不再只认 Grok 全局 AGENTS；
6. 页面所有 `<script>` 块语法通过，完整 `npm test` 与 `git diff --check` 通过；
7. 页面与 API 不包含用户配置正文、对话正文、凭据或宿主私人绝对路径。

## 本地证据

- 上下文、页面、记忆健康专项：69/69；页面所有 `<script>` 块语法门通过；
- 完整 `npm test`：exit 0；
- `node --check`：`lib/context-report.mjs`、`control-plane/server.mjs`、
  `control-plane/lib/html.mjs` 全部通过；
- `git diff --check`：通过。

## 回滚触发条件

- 管理台或用户后台脚本失效、页面打不开；
- 任一引擎真实缺块不再报警，或仍出现跨引擎假缺失；
- 上下文报告无法推送或控制面拒收；
- 页面/API 出现配置正文、对话正文、凭据或私人路径；
- 部署后 Bot、记忆、租约、队列或主动送达出现回归。
