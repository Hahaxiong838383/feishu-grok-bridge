# 公司 Ontology UAT 生产漂移修复回滚说明（H v1.56.2）

## 变更范围

- 将生产控制面的实际文件与已评审、已推送的 UAT 修复提交重新对齐。
- 总体架构连线使用统一底层光晕与上层彩色线路，避免交叉点被遮挡。
- 运行看板补齐 Schema、Registry、Agent Core、Domain、ERP、Operations / Device、Market、ActionIntent、Delivery Outbox 与写回关闭状态。
- Agent Core 展示版本跟随 QNAP 热修版 `2026-08-10.2`。
- 不改变员工私人 Bot、飞书事件 Consumer、QNAP 服务、ERP / 社媒写回门禁和真 3D 开关。

## 发布前置

- 生产基线必须是 H `v1.56.1`，服务 active，环境文件属主 `h-control:h-control`、权限 `0600`。
- 发布提交必须已推送到 `origin/main`，且发布文件与评审提交一致。
- 本地发布脚本测试、控制面全量测试和发布前远端暂存测试全部通过。

## 自动回滚

`ops/deploy-company-ontology-control-plane.sh apply` 在覆盖文件前备份目标文件和 `/srv/h-control/.env`。任何重启、健康检查、管理员登录或公网读回失败都会：

1. 恢复备份文件；
2. 恢复环境文件属主与权限；
3. 重启 `h-control`；
4. 清理临时管理员密码文件；
5. 输出备份目录，不输出密码或 Cookie。

## 人工回滚判据

出现以下任一情况立即回滚到本次备份的 `v1.56.1`：

- `/healthz` 非 200 或版本不符；
- 管理员登录失败；
- 架构页卡片不可点击、焦点偏离、连线穿卡或光晕分层失败；
- 运行看板缺少 Goal 6 实时真值；
- 浏览器出现控制台错误、失败请求或横向溢出。
