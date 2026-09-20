# H 控制面 v1.68.0 · 提醒名额分池 + 全平台跨用户提醒授权 + 回执对账

## 事故（为什么改）

2026-09-18 20:00 张雨琦让她的 Bot「星期日早上 9 点提醒陈川寄充电器」。Bot 20:02 调了
`h-schedule create`，控制面回 400「每人最多 5 个启用中的定时任务」（她有 3 条晨报 + 2 条待触发
提醒，名额满）；Bot 回复既无 `once-` 编号也没说失败，用户以为设好了；周日 9 点没有任何东西可执行。
另外控制面上从未部署过 `reminder-recipient-grants.json`，跨用户收件人即使名额够也会被拒。

## 变更范围

- 控制面 `schedule-contract.mjs`：名额分池 `DAILY_SCHEDULE_CAP=20`、`ONCE_SCHEDULE_CAP=20`，
  `countActiveSchedules()` 单一计数器；`server.mjs` 两个入口（`/internal/schedule-action`、
  `/api/schedule-save`）共用；文案带「本次没有创建」+ 释放名额动作。
- 控制面 `reminder-grants.mjs`：`senderUid: "*"` 通配（全平台租户共用一条授权）；收件人名去前导 `@`。
- 数据文件（不进 Git）`/srv/h-control/data/reminder-recipient-grants.json`：全平台 → `rayman.chen`，
  别名 川哥/陈川/Rayman/陈川Rayman/rayman.chen。
- 执行面 `schedule-action-gateway.mjs`：网关账本 `ledgerSince()`；`reminder-receipt.mjs`：有提醒意图
  却无成功 create 回执 → 结果末尾附「⚠️ 平台记录」（判据是网关观测，不是 Bot 措辞）；`bridge.mjs` 接线。
- `scripts/h-schedule.mjs`：create 失败多印一行「未创建任何提醒…原样告诉用户」。
- L0 skill `h-reminder` v1.2.0：创建失败处理段 + 名额说明 + 收件人填法。

## 发布门禁

- 当前生产 `v1.67.0`，发布溯源 in_sync；发布源码已推 `origin/main`，声明 `v1.68.0`。
- 本地 `node --test control-plane/test/*.test.mjs` 全绿；远端暂存 `node --test test/*.test.mjs` 全绿后才 restart。

## 回滚

1. `systemctl stop h-control && rsync -a /srv/h-control/app.bak-<TS>/ /srv/h-control/app/ && systemctl start h-control`
2. 授权文件不必删（老代码不认 `*` 只会忽略）；名额回到 5/5 合计。
3. dev198：`git checkout <前一提交> && ops/deploy-sites.sh dev198`（回执对账与账本随之下线，无数据迁移）。

## 验收标准

- `/healthz` 为 `v1.68.0`；`h-control` active，NRestarts 不增。
- `/internal/schedule-action` create：`recipient=川哥`（任意租户）→ `recipient=user:rayman.chen`、`receiveIdType=union_id`。
- dev198 `once schedule fire/delivered` 真跑一条到川哥；结果卡片对账行只在无回执时出现。
