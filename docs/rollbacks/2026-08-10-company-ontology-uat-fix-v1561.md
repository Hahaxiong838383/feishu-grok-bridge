# 公司 Ontology UAT 修复回滚说明（H v1.56.1）

## 变更范围

- 总体架构连线改为光晕统一底层、彩色线路统一上层，避免交叉点被宽光晕遮挡。
- 运行看板增加 Goal 6 验收真值：Schema、Registry、Agent Core、Domain、ERP、Operations / Device、Market、ActionIntent、Delivery Outbox 与写回关闭状态。
- 不改变管理员认证、员工私人 Bot、飞书事件 Consumer、ERP / 社媒写回门禁和真 3D 开关。

## 发布前置

- 生产基线必须是 H `v1.56.0`，服务 active，环境文件属主 `h-control:h-control`、权限 `0600`。
- 发布提交必须已推送到 `origin/main`，且工作树与评审提交一致。
- 本地控制面专项、控制面全量测试和真实浏览器验收脚本全部通过。

## 自动回滚

`ops/deploy-company-ontology-control-plane.sh apply` 在覆盖文件前备份目标文件和 `/srv/h-control/.env`。任何暂存测试、重启、健康检查、登录或公网读回失败都会：

1. 恢复备份文件；
2. 恢复环境文件属主与权限；
3. 重启 `h-control`；
4. 清理临时管理员密码文件；
5. 输出备份目录，不输出密码或 Cookie。

## 人工回滚判据

出现以下任一情况立即回滚到 `v1.56.0`：

- `/healthz` 非 200 或版本不符；
- 管理员登录失败；
- 架构页卡片不可点击、焦点偏离、连线穿卡或交叉处大面积断线；
- 运行看板缺少 Goal 6 验收真值；
- 浏览器出现控制台错误、失败请求或横向溢出。

