# 平台默认模型 grok-4.6 → grok-4.7（h-control v1.69.0）

> 写于 2026-09-22 10:53 CST。川哥拍板「切，其他租户默认到 4.7」。照 v1.67.0（021aaa6，4.5→4.6）与
> 2026-08-13 drop-in 那套改。

## 切前体检（名单逐条过，不看计数）

- xAI 9-21 发布 grok-4.7，ID `grok-4.7`，500k，API 价同 4.6。
- 订阅池刷新过的 6 个租户（u-01481f4a32 / u-573f068baa / u-818bd25470 / u-9a037b10f7 / u-e40e252afa /
  u-f7870bc4b3）+ owner 自己的号 + Mac 本机都已出现 grok-4.7；owner 与 Mac `-m grok-4.7` 真调通；
  川哥产品专家 Bot 09:38 / 10:03 两条真实任务跑在 4.7。
- 切换影响面：17 个 xai 租户里 **用默认的 13 个** 会变；显式选 4.6 的 u-001422f6e5 与两个端点模式
  租户（u-c7b6746691 / u-e267151147，端点模型 4.6）不变；rayman.chen 已显式 4.7；kimi 租户无关；
  u-aca292be3f App 未运行。
- 池校验兜底：models_cache 还没刷出 4.7 的（u-3c5fcbcbe0 / u-40a24632d0 / u-a565c27a4f / u-e58e198624 /
  u-f76edb2a0d）启动时钉定跳过（日志 `grok model pin skipped … 不在池内`）、保持 4.6；下一任务刷新池后
  再下一任务钉 4.7。u-93577af39a 无池缓存 → 直接钉 4.7。

## 变更范围

- dev198 两份 unit drop-in `model-default.conf`（bridge / worker）：`H_GROK_MODEL_DEFAULT=grok-4.7`，
  原文件备份 `model-default.conf.bak-<MMDDHHMM>`；已 daemon-reload，重启后生效。（不进 Git）
- `lib/sandbox.mjs` DEFAULT_GROK_MODEL 兜底 → grok-4.7。
- 控制面 `server.mjs` 两处 / `lib/html.mjs` 两处兜底标签 → grok-4.7；`version.mjs` v1.69.0。
- 测试：providers.test.mjs 兜底断言 → 4.7；grok-model-pin.test.mjs 池加 grok-4.7。

## 发布门禁

- 全量 `npm test` 过。
- dev198：`WORKER_RESTART_NOW=1 ops/deploy-sites.sh dev198`。
- 控制面：按 skill「控制面部署手法」rsync + 远端 `H_CONTROL_SUBTREE_TEST=1 node --test test/*.test.mjs` 过
  → `systemctl restart h-control` → `ops/attest-current-h-control-release.sh attest` 补签。

## 验收锚点

1. dev198 重启后 journal：默认租户出现 `grok model pinned uid=<u> model=grok-4.7`；池未刷新者出现
   `grok model pin skipped`；无 `pin fail`。
2. config.toml 钉定 census：4.7 的人数 = 上面「会变」名单里池已刷新者 + 93577af39a。
3. 第一条默认租户真实任务：task_begin.model == task_end.model == unified.jsonl 末条 model changed == grok-4.7。
4. 控制面 v1.69.0：本机 healthz/版本、attest in_sync；后台「平台默认（grok-4.7）」标签。

## 回滚

drop-in 改回 grok-4.6 → daemon-reload → `ops/safe-restart.sh` + `ops/worker-restart.sh`；代码 `git revert`
+ 部署；控制面回 `app.bak-<TS>`。已钉成 4.7 的 config.toml 会在下一次启动/任务被池校验重钉回默认。

## 验收结果（2026-09-22 11:11 CST）

- dev198 10:54:39/10:54:46 重启，进程 environ `H_GROK_MODEL_DEFAULT=grok-4.7`，18/18 连回，零错误信号。
- 启动重钉与名单预测逐条一致：7 个 `grok model pinned … grok-4.7`（01481f4a32 / 573f068baa / 818bd25470 /
  93577af39a / 9a037b10f7 / e40e252afa / f7870bc4b3），5 个 `pin skipped … 不在池内` 保持 4.6，显式 4.6 与端点
  模式共 3 个不变，u-aca292be3f 未运行。
- 第一条真实样本：u-f7870bc4b3 10:54:58 任务 task_begin=task_end=grok 日志末条 model changed=grok-4.7，ok，162s。
- 「跳过→刷池」路径真机走通：u-40a24632d0 11:00:47、u-a565c27a4f 11:03:47 两个定时任务任务前 `pin skipped`、
  跑在 4.6（三处一致），任务后 models_cache 11:02 / 11:04 已刷出 grok-4.7，下一任务（17:10 / 明日 11:03）钉 4.7。
- 控制面 v1.69.0：10:55:00 重启，本机与公网 healthz 版本一致，远端测试 339/339，attest
  `20260922-105559-h-control-v1.69.0` release_state=in_sync，备份 `app.bak-20260922-105426-pre-v1.69.0`。
