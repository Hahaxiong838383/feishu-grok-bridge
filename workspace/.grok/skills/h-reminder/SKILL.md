---
name: h-reminder
version: 1.0.0
description: "H 平台可靠提醒：创建、查看和取消一次性提醒。用户说提醒我、到点告诉我、稍后通知我时使用。"
metadata:
  requires:
    env: ["H_SCHEDULE_SOCKET", "H_SCHEDULE_CLI"]
---

# H 平台可靠提醒

用户要求未来某个时间提醒时，必须使用平台持久化提醒工具。**禁止**使用 `sleep`、`nohup`、`&`、`at`、`crontab`、后台脚本或常驻 shell 模拟定时任务。

## 收件人边界

- 提醒本人时，`recipient` 使用 `self`。
- 跨用户提醒只允许使用平台已配置并取得同意的收件人名称；不得猜 UID、open_id 或 union_id。
- 工具返回“尚未授权”时，明确说明未创建成功，不得改用 shell 或私自发送。
- 飞书要求发送 Bot 对收件人处于可用范围；若返回飞书 `230013`，提示管理员发布应用并把收件人加入可用范围。
- 工具或环境变量不可用时，必须说明没有创建成功，禁止回复“已设置”。

## 创建

时间必须转换成包含时区的 ISO 8601，默认时区 `Asia/Shanghai`。禁止心算时间；必要时用 Node 校验。

```bash
node "$H_SCHEDULE_CLI" create \
  --name "合同提醒" \
  --run-at "2026-08-06T20:00:00+08:00" \
  --timezone "Asia/Shanghai" \
  --recipient self \
  --content "提醒我检查合同进度"
```

已授权的跨用户示例：

```bash
node "$H_SCHEDULE_CLI" create \
  --name "验收提醒" \
  --run-at "2026-08-05T20:00:00+08:00" \
  --timezone "Asia/Shanghai" \
  --recipient "川哥" \
  --content "提醒川哥检查验收结果"
```

内容较长时先写临时文件，再使用 `--content-file`。

创建成功后，回复必须包含工具返回的：提醒编号、执行时间、时区、解析后的收件人和 `pending` 状态。没有提醒编号就不算创建成功。

## 查看

```bash
node "$H_SCHEDULE_CLI" list
```

## 取消

先查看取得真实提醒编号，再取消，禁止猜编号。

```bash
node "$H_SCHEDULE_CLI" cancel --id "once-..."
```

取消成功后回报 `cancelled`；不存在或已执行的提醒不得假报取消成功。
