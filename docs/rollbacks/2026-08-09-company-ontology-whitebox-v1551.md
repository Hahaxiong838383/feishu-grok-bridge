# 2026-08-09 · Company Ontology 白盒 v1.55.1 发布与回滚

## 发布目标

- 当前生产基线：H 控制面 `v1.55.0`。
- 目标版本：`v1.55.1`。
- 变更性质：总体架构白盒布局与连线路由修复，不修改业务数据、员工 Bot、权限、队列或模型调用。
- 发布授权：川哥于当前对话明确授权发布 `v1.55.1`；执行时仍必须传入非空审批引用。

## 实际发布结果

- 发布源码提交：`02e3ab4dc031bf93385a44758a82fe1785e339cb`。
- 生产切换完成时间：`2026-08-09 23:06:38 CST`。
- 自动回滚目录：`/srv/h-control/backups/20260809-230616-goal6-v1550`。
- 发布后状态：`h-control` active，`NRestarts=0`，`.env` 为 `h-control:h-control / 0600`。
- 公网 `/healthz` 返回 `v1.55.1`；未认证管理页面继续返回 `302`。
- 发布后稳定窗口内错误日志行数为 `0`。
- 认证 Chrome 验收于 `2026-08-09 23:07:34 CST` 完成，`59/59` 检查通过。
- 几何指标：节点重叠 `0`、端口错误 `0`、穿卡连线 `0`、焦点偏差 `0`、控制台错误 `0`、失败请求 `0`、横向溢出 `0`。

## 变更范围

1. 将总体架构布局与 34 条连线提取为可测试的单一数据源。
2. Company Brain 核心区改用明确卡片端口和正交走线。
3. 拆分证据、领域、行动、验证和基础设施走线通道，避免穿卡、错接和共轨遮挡。
4. 保持卡片优先点击、右键拖动、触摸板平移、缩放、焦点居中和 2.5D 模式行为不变。
5. 新增箭头边界、非端点卡片碰撞、卡片安全间距和走线共轨回归测试。
6. 生产浏览器验收增加连线端口与防穿卡检查。

## 发布门禁

发布脚本必须同时满足：

- 源码提交已推送至 `origin/main`。
- 本地完整控制面测试通过。
- 远端当前版本严格为 `v1.55.0`，服务 active，`.env` 为 `h-control:h-control / 0600`。
- 公网健康检查为 `v1.55.0`，未认证管理页面返回 `302`。
- 远端暂存目录完整测试通过后才允许覆盖生产文件。
- 执行时设置 `H_CONTROL_RESTART_APPROVED=YES` 和非空 `H_CONTROL_APPROVAL_REFERENCE`。

## 发布命令

只读预检：

```bash
H_ADMIN_PASSWORD_RTF='<Git 外密码文件>' \
H_CONTROL_SOURCE_COMMIT='<已评审且已推送的 v1.55.1 提交>' \
  ops/deploy-company-ontology-control-plane.sh check
```

受控切换：

```bash
H_ADMIN_PASSWORD_RTF='<Git 外密码文件>' \
H_CONTROL_SOURCE_COMMIT='<已评审且已推送的 v1.55.1 提交>' \
H_CONTROL_RESTART_APPROVED=YES \
H_CONTROL_APPROVAL_REFERENCE='<当前对话审批引用>' \
  ops/deploy-company-ontology-control-plane.sh apply
```

浏览器验收：

```bash
H_ADMIN_PASSWORD_RTF='<Git 外密码文件>' \
  ops/accept-company-ontology-whitebox.sh
```

## 自动回滚

发布脚本会在覆盖生产文件前备份全部目标文件与 `/srv/h-control/.env`。覆盖后任一测试、版本、健康、管理员登录或 `NRestarts=0` 检查失败，将恢复备份文件和环境文件并重启旧版。

## 手工回滚

若发布完成后业务验收发现问题：

1. 使用发布输出的 `/srv/h-control/backups/<run-id>` 作为唯一回滚目录。
2. 按 `SHA256SUMS.before` 核对备份完整性。
3. 恢复 `app/` 中的目标文件和 `h-control.env`。
4. 保持 `.env` 为 `h-control:h-control / 0600`。
5. 执行 `systemctl reset-failed h-control` 后重启。
6. 验证本机和公网 `/healthz` 均恢复 `v1.55.0`，管理员认证正常，`NRestarts=0`。

## 禁止范围

- 不修改公司 QNAP。
- 不迁移或切换员工私人 Bot。
- 不修改 ERP、社媒或飞书业务数据。
- 不开放任何真实写回。
- 不升级 Mini Runtime 或 H 引擎模型。
