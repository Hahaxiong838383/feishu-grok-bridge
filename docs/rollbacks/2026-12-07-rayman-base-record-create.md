# Rayman 席位新增飞书多维表格记录

2026-12-07，北京时间。dev198 的 Rayman 席位在本人私聊已授权的多维表格上使用官方 `lark-cli 1.0.71`。通过 `tenant_lark_cli` 调用 `base +record-upsert`，带 `record-id` 更新原行，省略时新增。金额和选项均由飞书回读核验。授权卡上的底表写入开关同时控制新增和更新。

订单号等稳定行标识可放入 H 的 `options.create-key`，作用范围为同一席位、助手、私聊、Base 和表。重复提交相同字段只回读原行。未提供业务键时，同一条私聊消息的相同字段也可防重。写入结果不确定时保留登记并提示核对。入账前仍需查重已有历史订单。

## 验收与恢复

- 本地执行 `node --test test/tenant-lark-*.test.mjs test/antigravity-*.test.mjs`，21 项通过。dev198 以非特权身份执行席位控制台与运行时 Python 测试，20 项通过。
- 已核对真实原私聊的只读工具分发。新增验证使用独立测试 Base、本人飞书身份及实际授权。发布后新增 3 行，再次提交同一批 3 行，仍只有 3 个不同的记录 ID，字段独立回读匹配。带 ID 更新通过。
- 在测试表中分别向已有单选和一个新单选写入金额 3348.25，均得到一条记录，选项和金额回读匹配。该测试覆盖允许追加选项的表。测试 Base 删除后飞书返回已删除。销售业务表、真实订单及锚点均未参与验收。
- 在途 0，已静默 952 秒。仅重载共享执行器，网关 PID 前后一致，15/15 Bot 在线。席位授权版本和勾选项前后一致。保留原引擎、模型以及 Mini。维护分支 `codex/h-portal-tenant-release` 与 PR #4 继续保留。
- 实际运行提交 `a196a7cdaca676b31f41f95471f30f94672d6205`，已从 dev198 运行进程所在目录重算部署清单，388 个文件，SHA-256 `eaed98d004a64c874f138602990adb946eadf9f05f0dae5b36a69675ff307ed6`。归档来源为该提交，维护分支可找回。
- 回滚点 `/var/backups/h-agy-base-create-a196a7cdaca6`。在 dev198 已授权的维护环境使用 `python3 -IB /var/backups/h-agy-base-create-a196a7cdaca6/release.py restore`。脚本 SHA-256 为 `f540be08a488e632f93999737c7929a115ddb8048e9a482aef0837a52e38aa27`，回滚目标为 `09363195fd4ee63467653515ad2620e85e351862`。回滚恢复席位模块、选择器和执行器，再核验网关、15 个 Bot 和原授权。防重登记保留，回滚不删除业务记录。

## 实机席位模块 SHA-256

| 源码路径 | 实机文件摘要 |
| --- | --- |
| `ops/antigravity/seat-console/approval_scopes.py` | `0f2fddec3842f2315a80ae174710ee71ed92c1281a923a9e8704e62fc535c177` |
| `ops/antigravity/seat-console/console.py` | `ae0cab06e05e1f317f51b45d9a8ea27a4814696e4dc04ca02f8efd7c9313685e` |
| `ops/antigravity/seat-console/scope_card.py` | `632e4ca88ef54813a52a38b5bc4a9fe0c12762e1c06945c2ead74ddcfba96eff` |
| `ops/antigravity/seat-runtime/file_mcp.py` | `dd3d5902e17bb2c9ab5e37f0aac0f2fff8585bd466f5d8abde8ba5fcecbe798a` |
| `ops/antigravity/seat-runtime/h-agy-rayman-scoped-hooks.json` | `1bd47a0debe6a999a1871af27fc0503e276abf01b7274c32787df6d2f92a975b` |
